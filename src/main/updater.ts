import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { ProgressInfo, UpdateDownloadedEvent, UpdateInfo } from 'electron-updater'
import type { UpdateState } from '../shared/types'

const FIRST_CHECK_DELAY_MS = 20_000
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

type Listener = (state: UpdateState) => void

/** Première ligne technique de l'erreur (code, statut HTTP, message), courte, pour comprendre un échec sans ouvrir les journaux. */
function technicalDetail(error: Error): string {
  const code = (error as NodeJS.ErrnoException).code
  const firstLine = error.message.split('\n')[0].replace(/\s+/g, ' ').trim()
  const text = [code, firstLine].filter(Boolean).join(' — ')
  return text.length > 200 ? `${text.slice(0, 200)}…` : text
}

function friendlyError(error: Error): string {
  const text = `${(error as NodeJS.ErrnoException).code ?? ''} ${error.message}`
  const detail = technicalDetail(error)
  const suffix = detail ? ` (${detail})` : ''
  if (/ENOTFOUND|ENETUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|net::/i.test(text)) {
    return `Impossible de joindre le serveur de mises à jour. Vérifiez votre connexion.${suffix}`
  }
  if (/404|Cannot find latest|No published versions/i.test(text)) {
    return `Aucune version publiée n’a été trouvée.${suffix}`
  }
  if (/403|429|rate limit/i.test(text)) {
    return `GitHub refuse temporairement la requête (trop de demandes). Réessayez dans une heure.${suffix}`
  }
  return `La recherche de mise à jour a échoué.${suffix}`
}

/** Notes GitHub (Markdown/HTML ou liste par version) ramenées à du texte brut court pour l'interface. */
function normalizeNotes(notes: UpdateInfo['releaseNotes']): string | null {
  const raw = Array.isArray(notes) ? notes.map((item) => item.note ?? '').join('\n\n') : notes ?? ''
  const text = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) return null
  return text.length > 1500 ? `${text.slice(0, 1500).replace(/\s+\S*$/, '')}…` : text
}

/**
 * Mises à jour automatiques (installeur NSIS + GitHub Releases).
 * Vérifie au démarrage puis toutes les 4 h, télécharge en arrière-plan et installe
 * à la fermeture de l'application (ou immédiatement sur demande de l'utilisateur).
 * Inactif tant que l'application n'est pas installée (mode développement).
 */
export class UpdateService {
  private state: UpdateState
  private readonly listeners = new Set<Listener>()
  private started = false
  /** Vérifications automatiques (démarrage puis toutes les 4 h). La recherche manuelle reste toujours possible. */
  private autoCheck = true
  private lastProgressAt = 0
  /** Développement uniquement : RELAY_PREVIEW_UPDATE=download simule une mise à jour pour travailler l'interface. */
  private readonly preview = !app.isPackaged && process.env.RELAY_PREVIEW_UPDATE === 'download'

  constructor() {
    this.state = {
      status: app.isPackaged || this.preview ? 'idle' : 'disabled',
      currentVersion: app.getVersion(),
      version: null,
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      releaseNotes: null,
      error: null,
      checkedAt: null,
    }
    if (!app.isPackaged) return

    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowPrerelease = false
    autoUpdater.allowDowngrade = false

    autoUpdater.on('checking-for-update', () => {
      if (this.state.status !== 'downloaded') this.set({ status: 'checking', error: null })
    })
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      const total = (info.files ?? []).reduce((sum, file) => sum + (file.size ?? 0), 0)
      this.set({
        status: 'downloading',
        version: info.version,
        percent: 0,
        transferred: 0,
        total,
        bytesPerSecond: 0,
        releaseNotes: normalizeNotes(info.releaseNotes),
        error: null,
      })
    })
    autoUpdater.on('update-not-available', () => {
      this.set({ status: 'up-to-date', version: null, percent: 0, checkedAt: new Date().toISOString() })
    })
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      // Au plus ~5 mises à jour par seconde : inutile de redessiner l'interface à chaque paquet réseau.
      const now = Date.now()
      const done = progress.percent >= 99.99
      if (!done && now - this.lastProgressAt < 200) return
      this.lastProgressAt = now
      this.set({
        status: done ? 'verifying' : 'downloading',
        percent: Math.min(100, Math.round(progress.percent)),
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      })
    })
    autoUpdater.on('update-downloaded', (event: UpdateDownloadedEvent) => {
      this.set({
        status: 'downloaded',
        version: event.version,
        percent: 100,
        bytesPerSecond: 0,
        error: null,
        checkedAt: new Date().toISOString(),
      })
    })
    autoUpdater.on('error', (error: Error) => {
      console.error('Relay — erreur de mise à jour :', error)
      // Une mise à jour déjà téléchargée reste installable malgré une erreur réseau ultérieure.
      if (this.state.status === 'downloaded') return
      this.set({ status: 'error', error: friendlyError(error) })
    })
  }

  getState(): UpdateState {
    return this.state
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Première vérification peu après le démarrage, puis une toutes les 4 h. */
  start(): void {
    if (this.started || this.state.status === 'disabled') return
    this.started = true
    if (this.preview) {
      setTimeout(() => void this.check(), 2_000).unref()
      return
    }
    setTimeout(() => void this.scheduledCheck(), FIRST_CHECK_DELAY_MS).unref()
    setInterval(() => void this.scheduledCheck(), CHECK_INTERVAL_MS).unref()
  }

  /** Applique les préférences de l'utilisateur (vérification automatique, pré-versions). */
  configure(options: { autoCheck: boolean; allowPrerelease: boolean }): void {
    this.autoCheck = options.autoCheck
    if (this.state.status !== 'disabled') autoUpdater.allowPrerelease = options.allowPrerelease
  }

  private async scheduledCheck(): Promise<void> {
    if (this.autoCheck) await this.check()
  }

  async check(): Promise<UpdateState> {
    const busy = ['checking', 'downloading', 'verifying', 'downloaded'].includes(this.state.status)
    if (this.state.status === 'disabled' || busy) return this.state
    if (this.preview) {
      this.runPreview()
      return this.state
    }
    try {
      await autoUpdater.checkForUpdates()
    } catch {
      // L'événement « error » a déjà mis l'état à jour.
    }
    return this.state
  }

  install(): void {
    if (this.state.status !== 'downloaded') throw new Error('Aucune mise à jour prête à être installée.')
    if (this.preview) {
      console.log('Relay — prévisualisation : redémarrage non effectué.')
      return
    }
    // setImmediate laisse partir la réponse IPC avant la fermeture des fenêtres.
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
  }

  /** Simule recherche, téléchargement (≈ 12 s), vérification puis « prête ». */
  private runPreview(): void {
    const total = 118 * 1024 * 1024
    this.set({ status: 'checking', error: null, percent: 0, transferred: 0, bytesPerSecond: 0 })
    setTimeout(() => {
      this.set({
        status: 'downloading',
        version: '9.9.9',
        total,
        releaseNotes: 'Nouvelle interface de mise à jour.\nCorrections de stabilité.',
      })
      let transferred = 0
      const timer = setInterval(() => {
        transferred = Math.min(total, transferred + 4.5 * 1024 * 1024)
        if (transferred >= total) {
          clearInterval(timer)
          this.set({ status: 'verifying', percent: 100, transferred, bytesPerSecond: 0 })
          setTimeout(() => this.set({ status: 'downloaded', checkedAt: new Date().toISOString() }), 1200)
          return
        }
        this.set({ percent: Math.round((transferred / total) * 100), transferred, bytesPerSecond: 9 * 1024 * 1024 })
      }, 400)
    }, 1000)
  }

  private set(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener(this.state)
  }
}
