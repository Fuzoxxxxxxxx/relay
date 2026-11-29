import type { PlatformId, RunningGame } from '../shared/types'
import type { OpenPlaySession, PlaySessionSource, PlaySessionUpdate } from './database'
import type { ProcessInfo, ProcessSource } from './processSnapshot'

/** Jeu installé suivi par le monitor (sous-ensemble de GameRecord). */
export interface MonitoredGame {
  id: string
  title?: string
  platform: PlatformId
  externalId: string
  installPath: string | null
  launchPath: string | null
}

/** Persistance des sessions : branchée sur database.ts dans main.ts, simulée dans les tests. */
export interface SessionStore {
  listOpenSessions: () => Promise<OpenPlaySession[]>
  startSession: (gameId: string, startedAt: string, source: PlaySessionSource) => Promise<number>
  saveSessions: (updates: PlaySessionUpdate[]) => Promise<void>
  recordLaunch: (gameId: string, at: string) => Promise<void>
}

export interface GameProcessMonitorOptions {
  listProcesses: ProcessSource
  loadGames: () => Promise<MonitoredGame[]>
  store: SessionStore
  /** Horloge injectable (tests). */
  now?: () => number
  /** Dossier Windows : les processus qui y vivent ne sont jamais rattachés à un jeu comme « enfants ». */
  systemRoot?: string
  log?: (message: string, error?: unknown) => void
  /** Journal de diagnostic (jeux surveillés, lancements non détectés, sessions). */
  trace?: (message: string) => void
  /** Noms des .exe présents dans un dossier d'installation : sert à reconnaître un processus dont Windows masque le chemin. */
  listExecutableNames?: (installRoot: string) => Promise<string[]>
}

type Listener = (running: RunningGame[]) => void

const FAST_POLL_MS = 5_000
const IDLE_POLL_MS = 15_000
const FAILURE_POLL_MS = 60_000
const AFTER_LAUNCH_POLL_MS = 1_500
/** Relevés consécutifs nécessaires pour confirmer un jeu (filtre les processus éclairs). */
const CONFIRM_POLLS = 2
/** Un processus déjà vivant depuis ce délai est confirmé dès le premier relevé. */
const CONFIRM_ALIVE_MS = 8_000
/** Délai sans processus avant de clore une session (absorbe launcher → jeu, relances, correctifs). */
const END_GRACE_MS = 15_000
const HEARTBEAT_MS = 60_000
/** Durée de validité d'un lancement demandé par Relay tant que le jeu n'est pas détecté. */
const PENDING_TTL_MS = 90_000
/** Fenêtre pendant laquelle un second clic sur « Jouer » est considéré comme un doublon. */
const DOUBLE_CLICK_MS = 8_000
const FAILURE_LIMIT = 3
/** Un dossier d'installation local doit avoir au moins 3 niveaux sous le lecteur pour servir de préfixe. */
const MIN_ROOT_SEGMENTS = 3
/** Steam, Epic et Riot installent chaque jeu dans son propre dossier : D:\Jeu suffit comme préfixe. */
const MIN_PLATFORM_ROOT_SEGMENTS = 2

/** Exécutables qui vivent dans le dossier d'un jeu mais ne sont pas le jeu. */
const IGNORED_NAMES: RegExp[] = [
  /^unitycrashhandler(32|64)?\.exe$/,
  /^crashreportclient\.exe$/,
  /^crashpad_handler\.exe$/,
  /^(unins\d*|uninstall\w*|setup)\.exe$/,
  /^(vcredist|vc_redist|dxsetup|dotnet|ndp)[\w.-]*\.exe$/,
  /^(easyanticheat|beservice)[\w.-]*\.exe$/,
  /^conhost\.exe$/,
]

/** Riot : le client (lobby) reste ouvert des heures, seul le processus de jeu compte. */
const RIOT_GAME_PROCESSES: Record<string, RegExp> = {
  league_of_legends: /^league of legends\.exe$/,
  valorant: /^valorant-win64-shipping\.exe$/,
  pft: /^2xko(-win64-shipping)?\.exe$/,
}

const SYSTEM_PATH_FRAGMENTS = ['\\windowsapps\\', '\\microsoft\\edgewebview\\', '\\microsoft\\edge\\']

/** Minecraft Launcher (Microsoft Store) : il lance aussi Minecraft Bedrock, dont le processus n'est pas dans son dossier. */
const MINECRAFT_LAUNCHER_FAMILY = /^microsoft\.4297127d64ec6_/i
const MINECRAFT_BEDROCK_PROCESS = /^minecraft\.windows\.exe$/i

function gameProcessNameFor(game: MonitoredGame): RegExp | null {
  if (game.platform === 'riot') return RIOT_GAME_PROCESSES[game.externalId] ?? null
  if (game.platform === 'xbox' && MINECRAFT_LAUNCHER_FAMILY.test(game.externalId)) return MINECRAFT_BEDROCK_PROCESS
  return null
}

interface Matcher {
  id: string
  title: string
  platform: PlatformId
  /** Dossier d'installation normalisé, antislash final. */
  root: string | null
  /** Exécutable de lancement normalisé (jeux locaux). */
  executable: string | null
  /** Vrai si le dossier est trop générique ou partagé : seul l'exécutable exact est reconnu. */
  exactOnly: boolean
  /** Nom du processus de jeu reconnu quelle que soit son emplacement (Riot : anti-triche qui masque le chemin ; Minecraft Bedrock lancé par le Minecraft Launcher). */
  riotName: RegExp | null
  qualifies: (name: string) => boolean
}

interface GameMatch {
  processes: ProcessInfo[]
  oldestCreatedAt: number | null
}

interface ActiveSession {
  id: number
  startedAt: number
  lastSeenAt: number
  lastSavedAt: number
}

interface Candidate {
  firstSeenAt: number
  seenPolls: number
}

interface PendingLaunch {
  at: number
  /** Vrai si le lancement a déjà été enregistré par l'appelant (suivi indisponible). */
  counted: boolean
}

function normalizePath(value: string): string {
  return value.replace(/^\\\\\?\\/, '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

function toRoot(value: string): string {
  return `${normalizePath(value)}\\`
}

function isIgnoredName(name: string): boolean {
  return IGNORED_NAMES.some((pattern) => pattern.test(name))
}

function qualifierFor(game: MonitoredGame): (name: string) => boolean {
  const gameOnly = game.platform === 'riot' ? RIOT_GAME_PROCESSES[game.externalId] : undefined
  return (name) => !isIgnoredName(name) && (gameOnly ? gameOnly.test(name) : true)
}

function buildMatchers(games: MonitoredGame[]): Matcher[] {
  const matchers: Matcher[] = []
  for (const game of games) {
    const root = game.installPath ? toRoot(game.installPath) : null
    const executable = game.launchPath ? normalizePath(game.launchPath) : null
    if (!root && !executable) continue
    matchers.push({
      id: game.id,
      title: game.title ?? game.externalId,
      platform: game.platform,
      root,
      executable,
      exactOnly: false,
      riotName: gameProcessNameFor(game),
      qualifies: qualifierFor(game),
    })
  }
  for (const matcher of matchers) {
    const root = matcher.root
    if (!root) {
      matcher.exactOnly = true
      continue
    }
    const minimumSegments = matcher.platform === 'local' ? MIN_ROOT_SEGMENTS : MIN_PLATFORM_ROOT_SEGMENTS
    const shallow = root.split('\\').filter(Boolean).length < minimumSegments
    // Un jeu sans exécutable connu (Steam, Epic, Riot) garde la reconnaissance par dossier même s'il en contient un autre :
    // le dossier le plus précis l'emporte dans ownerOf.
    const containsOther =
      matcher.executable !== null &&
      matchers.some(
        (other) =>
          other !== matcher &&
          ((other.root !== null && other.root.startsWith(root)) ||
            (other.executable !== null && other.executable.startsWith(root))),
      )
    matcher.exactOnly = shallow || containsOther
  }
  return matchers
}

function iso(milliseconds: number): string {
  return new Date(milliseconds).toISOString()
}

function parseTime(value: string, fallback: number): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function secondsBetween(from: number, to: number): number {
  return Math.max(0, Math.floor((to - from) / 1000))
}

function toUpdate(session: ActiveSession, ended: boolean): PlaySessionUpdate {
  return {
    id: session.id,
    lastSeenAt: iso(session.lastSeenAt),
    durationSeconds: secondsBetween(session.startedAt, session.lastSeenAt),
    ended,
  }
}

/**
 * Suit les jeux en cours d'exécution : détecte lancement et fermeture, associe les processus aux jeux
 * (dossier d'installation, exécutable exact, processus enfants), évite les doubles lancements et
 * mesure le temps de jeu. Aucune dépendance à Electron : tout passe par les options injectées.
 */
export class GameProcessMonitor {
  private readonly options: GameProcessMonitorOptions
  private readonly now: () => number
  private readonly systemRoot: string
  private readonly log: (message: string, error?: unknown) => void
  private readonly trace: (message: string) => void
  private matchers: Matcher[] = []
  private matcherById = new Map<string, Matcher>()
  private exactIndex = new Map<string, string>()
  private nameIndex = new Map<string, string | null>()
  /** Nom d'exécutable (minuscules) → jeu qui le contient, null si plusieurs jeux en ont un du même nom. */
  private folderNames = new Map<string, string | null>()
  private generation = 0
  private indexing: Promise<void> | null = null
  private readonly sessions = new Map<string, ActiveSession>()
  private readonly candidates = new Map<string, Candidate>()
  private readonly pending = new Map<string, PendingLaunch>()
  private readonly blocked = new Set<string>()
  /** Enfants déjà rattachés à un jeu : ils restent associés quand leur parent (le launcher) se ferme. */
  private readonly attachedChildren = new Map<number, { gameId: string; createdAt: number | null }>()
  private readonly listeners = new Set<Listener>()
  private openSessions: OpenPlaySession[] = []
  private timer: NodeJS.Timeout | null = null
  private inFlight: Promise<void> | null = null
  private started = false
  private stopped = false
  private firstScanDone = false
  private failures = 0
  private lastSuccessAt: number | null = null

  constructor(options: GameProcessMonitorOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.systemRoot = `${normalizePath(options.systemRoot ?? process.env.SystemRoot ?? 'C:\\Windows')}\\`
    this.log = options.log ?? ((message, error) => console.error(message, error))
    this.trace = options.trace ?? (() => undefined)
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getRunning(): RunningGame[] {
    return [...this.sessions].map(([gameId, session]) => ({ gameId, startedAt: iso(session.startedAt) }))
  }

  /** Vrai quand les derniers relevés ont réussi : sinon l'appelant garde l'enregistrement historique. */
  isTracking(): boolean {
    return this.started && !this.stopped && this.lastSuccessAt !== null && this.failures < FAILURE_LIMIT
  }

  /** Charge la bibliothèque et les sessions laissées ouvertes. Sans effet si déjà fait. */
  async initialize(): Promise<void> {
    if (this.started) return
    this.started = true
    try {
      this.openSessions = await this.options.store.listOpenSessions()
    } catch (error) {
      this.log('Relay — sessions de jeu ouvertes illisibles :', error)
      this.openSessions = []
    }
    await this.refreshGames()
  }

  /** Premier relevé immédiat (reconnaissance des jeux déjà ouverts), puis relevés périodiques. */
  async start(): Promise<void> {
    await this.initialize()
    this.stopped = false
    await this.tick()
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** À appeler quand la bibliothèque change (synchronisation, import, suppression). */
  async refreshGames(): Promise<void> {
    const games = await this.options.loadGames()
    this.matchers = buildMatchers(games)
    this.matcherById = new Map(this.matchers.map((matcher) => [matcher.id, matcher]))
    this.exactIndex = new Map()
    const names = new Map<string, string | null>()
    for (const matcher of this.matchers) {
      if (!matcher.executable) continue
      this.exactIndex.set(matcher.executable, matcher.id)
      const name = matcher.executable.slice(matcher.executable.lastIndexOf('\\') + 1)
      names.set(name, names.has(name) ? null : matcher.id)
    }
    this.nameIndex = names
    for (const matcher of this.matchers) {
      const mode = matcher.exactOnly ? 'exécutable exact seulement' : 'dossier'
      const warning = matcher.exactOnly && matcher.executable === null ? ' ⚠ NON DÉTECTABLE (dossier trop générique, aucun exécutable connu)' : ''
      this.trace(`jeu suivi : ${matcher.title} [${matcher.id}] dossier=${matcher.root ?? '-'} exe=${matcher.executable ?? '-'} mode=${mode}${warning}`)
    }
    this.generation += 1
    const generation = this.generation
    this.indexing = this.indexFolderExecutables(this.matchers, generation).catch((error: unknown) => {
      this.log('Relay — index des exécutables des jeux impossible :', error)
    })
  }

  /** Liste les .exe des dossiers de jeux en arrière-plan : le premier relevé attend la fin de cet index. */
  private async indexFolderExecutables(matchers: Matcher[], generation: number): Promise<void> {
    const lister = this.options.listExecutableNames
    if (!lister) return
    const names = new Map<string, string | null>()
    for (const matcher of matchers) {
      if (matcher.root === null || matcher.exactOnly) continue
      let found: string[]
      try {
        found = await lister(matcher.root)
      } catch {
        continue
      }
      for (const raw of found) {
        const name = raw.toLowerCase()
        if (isIgnoredName(name)) continue
        names.set(name, names.has(name) && names.get(name) !== matcher.id ? null : matcher.id)
      }
    }
    if (generation !== this.generation) return
    this.folderNames = names
    this.trace(`index des exécutables : ${[...names.values()].filter((id) => id !== null).length} nom(s) unique(s) sur ${matchers.length} jeu(x)`)
  }

  /**
   * À appeler avant de transférer le lancement au launcher.
   * Faux : le jeu tourne déjà, est en cours de détection, ou un lancement vient d'être demandé.
   */
  beginLaunch(gameId: string): boolean {
    const now = this.now()
    if (this.sessions.has(gameId) || this.candidates.has(gameId)) return false
    const pending = this.pending.get(gameId)
    if (pending && now - pending.at < DOUBLE_CLICK_MS) return false
    this.pending.set(gameId, { at: now, counted: false })
    return true
  }

  /** Le transfert au launcher a échoué : le lancement n'a pas eu lieu. */
  abortLaunch(gameId: string): void {
    this.pending.delete(gameId)
  }

  /**
   * Le transfert au launcher a réussi. Si `trackable`, le monitor enregistrera le lancement à la détection
   * du jeu et la fonction renvoie false. Sinon elle renvoie true : l'appelant doit enregistrer le lancement
   * lui-même (comportement historique) et le monitor ne le recomptera pas.
   */
  commitLaunch(gameId: string, trackable: boolean): boolean {
    const pending = this.pending.get(gameId)
    if (trackable) {
      if (pending) pending.at = this.now()
      this.pollSoon()
      return false
    }
    if (pending) pending.counted = true
    return true
  }

  /** Relevé unique des processus. Les appels simultanés partagent le même relevé. */
  poll(): Promise<void> {
    this.inFlight ??= this.runPoll().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async tick(): Promise<void> {
    try {
      await this.poll()
    } catch (error) {
      this.log('Relay — suivi des jeux interrompu :', error)
    }
    if (!this.stopped) this.schedule(this.nextDelay())
  }

  private nextDelay(): number {
    if (this.failures >= FAILURE_LIMIT) return FAILURE_POLL_MS
    if (this.sessions.size > 0 || this.candidates.size > 0 || this.pending.size > 0) return FAST_POLL_MS
    return IDLE_POLL_MS
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.tick()
    }, delay)
    this.timer.unref()
  }

  private pollSoon(): void {
    if (!this.started || this.stopped || this.inFlight) return
    this.schedule(AFTER_LAUNCH_POLL_MS)
  }

  private async runPoll(): Promise<void> {
    if (!this.firstScanDone && this.indexing) await this.indexing
    let processes: ProcessInfo[]
    try {
      processes = await this.options.listProcesses()
    } catch (error) {
      this.failures += 1
      if (this.failures === 1 || this.failures % 20 === 0) this.log('Relay — relevé des processus impossible :', error)
      return
    }
    this.failures = 0
    const now = this.now()
    this.lastSuccessAt = now
    this.expirePending(now, processes)

    const matches = this.match(processes)
    const updates: PlaySessionUpdate[] = []
    let changed = false

    if (!this.firstScanDone) changed = this.resumeOpenSessions(matches, now, updates)

    for (const [gameId, session] of this.sessions) {
      if (matches.has(gameId)) {
        session.lastSeenAt = now
        if (now - session.lastSavedAt >= HEARTBEAT_MS) {
          updates.push(toUpdate(session, false))
          session.lastSavedAt = now
        }
      } else if (now - session.lastSeenAt >= END_GRACE_MS) {
        updates.push(toUpdate(session, true))
        this.sessions.delete(gameId)
        this.trace(`session terminée : ${this.matcherById.get(gameId)?.title ?? gameId} [${gameId}] durée=${secondsBetween(session.startedAt, session.lastSeenAt)} s`)
        changed = true
      }
    }

    for (const gameId of [...this.candidates.keys()]) if (!matches.has(gameId)) this.candidates.delete(gameId)
    for (const gameId of [...this.blocked]) if (!matches.has(gameId)) this.blocked.delete(gameId)

    for (const [gameId, match] of matches) {
      if (this.sessions.has(gameId) || this.blocked.has(gameId)) continue
      const candidate = this.candidates.get(gameId) ?? { firstSeenAt: now, seenPolls: 0 }
      candidate.seenPolls += 1
      this.candidates.set(gameId, candidate)
      const aliveFor = match.oldestCreatedAt !== null ? now - match.oldestCreatedAt : 0
      if (candidate.seenPolls >= CONFIRM_POLLS || aliveFor >= CONFIRM_ALIVE_MS) {
        if (await this.startSession(gameId, match, candidate, now)) changed = true
      }
    }

    this.firstScanDone = true
    if (updates.length > 0) {
      try {
        await this.options.store.saveSessions(updates)
      } catch (error) {
        this.log('Relay — temps de jeu non enregistré :', error)
      }
    }
    if (changed) this.emit()
  }

  /** Premier relevé : reprend les sessions restées ouvertes si le jeu tourne toujours, ferme les autres. */
  private resumeOpenSessions(matches: Map<string, GameMatch>, now: number, updates: PlaySessionUpdate[]): boolean {
    let changed = false
    for (const row of this.openSessions) {
      const startedAt = parseTime(row.startedAt, now)
      const lastSeenAt = parseTime(row.lastSeenAt, startedAt)
      const match = matches.get(row.gameId)
      // Un processus créé après le dernier relevé de la session est une autre partie : l'ancienne est close.
      const sameRun =
        match !== undefined &&
        (match.oldestCreatedAt === null || match.oldestCreatedAt <= lastSeenAt + HEARTBEAT_MS)
      if (sameRun && !this.sessions.has(row.gameId)) {
        this.sessions.set(row.gameId, { id: row.id, startedAt, lastSeenAt: now, lastSavedAt: now })
        changed = true
      } else {
        updates.push({
          id: row.id,
          lastSeenAt: iso(lastSeenAt),
          durationSeconds: secondsBetween(startedAt, lastSeenAt),
          ended: true,
        })
      }
    }
    this.openSessions = []
    return changed
  }

  private async startSession(gameId: string, match: GameMatch, candidate: Candidate, now: number): Promise<boolean> {
    const created = match.oldestCreatedAt
    const startedAt = created !== null && created <= now ? created : candidate.firstSeenAt
    const pending = this.pending.get(gameId)
    const adopted = !this.firstScanDone
    const source: PlaySessionSource = adopted ? 'adopted' : pending ? 'relay' : 'external'
    // Un jeu déjà ouvert au démarrage de Relay a été lancé avant : on suit son temps de jeu sans recompter le lancement.
    const record = !adopted && !(pending?.counted ?? false)

    let id: number | null = null
    try {
      id = await this.options.store.startSession(gameId, iso(startedAt), source)
    } catch (error) {
      this.log(`Relay — session de jeu non enregistrée (${gameId}) :`, error)
    }
    this.candidates.delete(gameId)
    if (id === null) {
      this.blocked.add(gameId)
      return false
    }
    this.pending.delete(gameId)
    this.sessions.set(gameId, { id, startedAt, lastSeenAt: now, lastSavedAt: now })
    this.trace(`session démarrée : ${this.matcherById.get(gameId)?.title ?? gameId} [${gameId}] source=${source}`)
    if (record) {
      try {
        await this.options.store.recordLaunch(gameId, iso(startedAt))
      } catch (error) {
        this.log(`Relay — lancement non enregistré (${gameId}) :`, error)
      }
    }
    return true
  }

  private expirePending(now: number, processes: ProcessInfo[]): void {
    for (const [gameId, pending] of this.pending) {
      if (now - pending.at <= PENDING_TTL_MS) continue
      this.pending.delete(gameId)
      const matcher = this.matcherById.get(gameId)
      const root = matcher?.root ?? null
      const inFolder = root ? processes.filter((proc) => proc.path !== null && normalizePath(proc.path).startsWith(root)) : []
      const names = [...new Set(inFolder.map((proc) => proc.name))].slice(0, 6).join(', ')
      const compact = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')
      const key = compact(matcher?.title ?? '').slice(0, 6)
      const similar = key.length >= 4
        ? processes.filter((proc) => compact(proc.name).includes(key)).slice(0, 6)
          .map((proc) => `${proc.name} [${proc.path ?? 'chemin illisible'}]`)
        : []
      this.trace(
        `lancement non détecté : ${matcher?.title ?? gameId} [${gameId}] après ${Math.round(PENDING_TTL_MS / 1000)} s — ` +
          (inFolder.length > 0
            ? `${inFolder.length} processus dans le dossier (${names}) mais aucun retenu (exclu, ambigu ou mode exact)`
            : 'aucun processus dans le dossier d’installation') +
          ` ; processus au nom proche : ${similar.length > 0 ? similar.join(' ; ') : 'aucun'}`,
      )
    }
  }

  private emit(): void {
    const running = this.getRunning()
    for (const listener of this.listeners) {
      try {
        listener(running)
      } catch (error) {
        this.log('Relay — abonné au suivi des jeux en erreur :', error)
      }
    }
  }

  /** Jeu auquel appartient un processus : exécutable exact, sinon plus long dossier d'installation (sans ambiguïté). */
  private ownerOf(proc: ProcessInfo): { gameId: string; exact: boolean } | null {
    const name = proc.name.toLowerCase()
    // Riot : le processus de jeu a un nom unique, reconnu même quand l'anti-triche masque son chemin (ou s'il est ailleurs).
    const riot = this.matchers.find((matcher) => matcher.riotName?.test(name))
    if (riot) return { gameId: riot.id, exact: true }
    if (proc.path === null) {
      const direct = this.nameIndex.get(name)
      if (direct) return { gameId: direct, exact: false }
      const viaFolder = this.folderNames.get(name)
      return viaFolder ? { gameId: viaFolder, exact: false } : null
    }
    const normalized = normalizePath(proc.path)
    const exactId = this.exactIndex.get(normalized)
    if (exactId) return { gameId: exactId, exact: true }
    let best: Matcher | null = null
    let tied: Matcher[] = []
    for (const matcher of this.matchers) {
      const root = matcher.root
      if (matcher.exactOnly || root === null || !normalized.startsWith(root)) continue
      if (best === null || root.length > (best.root as string).length) {
        best = matcher
        tied = [matcher]
      } else if (root.length === (best.root as string).length) {
        tied.push(matcher)
      }
    }
    if (best === null) return null
    if (tied.length === 1) return { gameId: best.id, exact: false }
    // Dossier partagé : on tranche en faveur du seul jeu que Relay vient de lancer ou qui est déjà suivi.
    const active = tied.filter((matcher) => this.sessions.has(matcher.id) || this.pending.has(matcher.id) || this.candidates.has(matcher.id))
    const [only] = active
    return active.length === 1 && only ? { gameId: only.id, exact: false } : null
  }

  private isPlausibleChild(parent: ProcessInfo, child: ProcessInfo): boolean {
    if (child.path === null) return false
    // PID réutilisé : un enfant ne peut pas être plus ancien que son parent.
    if (parent.createdAt !== null && child.createdAt !== null && child.createdAt < parent.createdAt) return false
    const normalized = normalizePath(child.path)
    if (normalized.startsWith(this.systemRoot)) return false
    return !SYSTEM_PATH_FRAGMENTS.some((fragment) => normalized.includes(fragment))
  }

  /** Regroupe les processus par jeu : appartenance par chemin, puis descendants des processus reconnus. */
  private match(processes: ProcessInfo[]): Map<string, GameMatch> {
    const matches = new Map<string, GameMatch>()
    if (this.matchers.length === 0) return matches
    const owned = new Set<number>()
    const frontier: Array<{ proc: ProcessInfo; gameId: string }> = []
    const present = new Map(processes.map((proc) => [proc.pid, proc]))
    for (const [pid, attached] of this.attachedChildren) {
      const current = present.get(pid)
      if (!current || current.createdAt !== attached.createdAt) this.attachedChildren.delete(pid)
    }
    const add = (gameId: string, proc: ProcessInfo): void => {
      const entry = matches.get(gameId) ?? { processes: [], oldestCreatedAt: null }
      entry.processes.push(proc)
      if (proc.createdAt !== null && (entry.oldestCreatedAt === null || proc.createdAt < entry.oldestCreatedAt)) {
        entry.oldestCreatedAt = proc.createdAt
      }
      matches.set(gameId, entry)
    }

    for (const proc of processes) {
      const owner = this.ownerOf(proc)
      if (owner === null) {
        const attached = this.attachedChildren.get(proc.pid)
        const attachedMatcher = attached ? this.matcherById.get(attached.gameId) : undefined
        if (attached && attachedMatcher?.qualifies(proc.name.toLowerCase())) {
          owned.add(proc.pid)
          add(attached.gameId, proc)
          frontier.push({ proc, gameId: attached.gameId })
        }
        continue
      }
      owned.add(proc.pid)
      const matcher = this.matcherById.get(owner.gameId)
      if (!matcher) continue
      if (!owner.exact && !matcher.qualifies(proc.name.toLowerCase())) continue
      add(owner.gameId, proc)
      frontier.push({ proc, gameId: owner.gameId })
    }
    if (frontier.length === 0) return matches

    const children = new Map<number, ProcessInfo[]>()
    for (const proc of processes) {
      const siblings = children.get(proc.ppid)
      if (siblings) siblings.push(proc)
      else children.set(proc.ppid, [proc])
    }
    const visited = new Set(owned)
    while (frontier.length > 0) {
      const next = frontier.pop()
      if (!next) break
      const matcher = this.matcherById.get(next.gameId)
      if (!matcher) continue
      for (const child of children.get(next.proc.pid) ?? []) {
        if (visited.has(child.pid)) continue
        visited.add(child.pid)
        if (!this.isPlausibleChild(next.proc, child) || !matcher.qualifies(child.name.toLowerCase())) continue
        add(next.gameId, child)
        this.attachedChildren.set(child.pid, { gameId: next.gameId, createdAt: child.createdAt })
        frontier.push({ proc: child, gameId: next.gameId })
      }
    }
    return matches
  }
}
