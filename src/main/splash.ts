import path from 'node:path'
import { app, BrowserWindow } from 'electron'

/** Durée minimale d'affichage : assez pour que l'animation soit lisible, jamais d'attente artificielle au-delà. */
const MIN_VISIBLE_MS = 1400
const FADE_OUT_MS = 260

/** public/splash.html en développement, dist/splash.html (copié par Vite) dans l'application installée. */
function splashPath(): string {
  return path.join(__dirname, '..', '..', app.isPackaged ? 'dist' : 'public', 'splash.html')
}

/**
 * Écran de démarrage : petite fenêtre HTML/CSS statique, sans React ni préchargement,
 * donc visible bien avant la fenêtre principale. Elle n'accède à rien (sandbox, aucune navigation).
 */
export class Splash {
  private readonly window: BrowserWindow
  private shownAt = 0
  private dismissing: Promise<void> | null = null

  constructor(reducedMotion: boolean) {
    this.window = new BrowserWindow({
      width: 420,
      height: 420,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      center: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
    })
    const { webContents } = this.window
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    webContents.on('will-navigate', (event) => event.preventDefault())
    if (reducedMotion) {
      webContents.once('dom-ready', () => {
        void webContents.executeJavaScript("document.documentElement.dataset.motion = 'reduced'").catch(() => undefined)
      })
    }
    this.window.once('ready-to-show', () => {
      if (this.window.isDestroyed()) return
      this.shownAt = Date.now()
      this.window.showInactive()
    })
    // Splash indisponible : on s'en passe, le démarrage continue normalement.
    void this.window.loadFile(splashPath()).catch((error: unknown) => {
      console.error('Relay — splash indisponible :', error)
      this.destroy()
    })
  }

  /** Résolu quand le splash a été visible assez longtemps (tout de suite s'il n'a jamais été affiché). */
  minimumElapsed(): Promise<void> {
    if (this.window.isDestroyed() || this.shownAt === 0) return Promise.resolve()
    const remaining = MIN_VISIBLE_MS - (Date.now() - this.shownAt)
    return remaining > 0 ? new Promise((resolve) => setTimeout(resolve, remaining)) : Promise.resolve()
  }

  /** Fondu de sortie puis fermeture. Sans effet si le splash n'a jamais été affiché ou est déjà fermé. */
  dismiss(): Promise<void> {
    this.dismissing ??= (async () => {
      if (this.window.isDestroyed()) return
      if (this.shownAt === 0) {
        this.destroy()
        return
      }
      await this.window.webContents.executeJavaScript("document.body.classList.add('leaving')").catch(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, FADE_OUT_MS))
      this.destroy()
    })()
    return this.dismissing
  }

  destroy(): void {
    if (!this.window.isDestroyed()) this.window.destroy()
  }
}
