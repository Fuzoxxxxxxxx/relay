import path from 'node:path'
import { appendFile, readdir, stat, writeFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
} from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import {
  clearSteamCredentials,
  clearIgdbCredentials,
  clearSteamGridDbKey,
  clearDeepLKey,
  getCacheDirectory,
  getSettings,
  listGames,
  listOpenPlaySessions,
  listRecentGames,
  readAppState,
  removeLocalGame,
  renameGame,
  resetSettings,
  readSteamCredentials,
  readIgdbCredentials,
  readSteamGridDbKey,
  readDeepLKey,
  recordLaunch,
  removePlatformGames,
  saveSteamCredentials,
  saveIgdbCredentials,
  saveSteamGridDbKey,
  saveDeepLKey,
  savePlaySessions,
  setCacheDirectory,
  setGameHidden,
  startPlaySession,
  syncPlatformGames,
  toggleFavorite,
  updateSettings,
  writeAppState,
} from './database'
import type { AppStateNamespace } from './database'
import { computeLaunchContext } from './launchContext'
import { GameArtworkService } from './artwork'
import { GameMetadataService } from './metadata'
import type { ManualMatch } from './metadata'
import { FrenchTranslator } from './translate'
import { GameMediaService } from './media'
import { InstallSizeService } from './diskUsage'
import { GameProcessMonitor } from './GameProcessMonitor'
import { listProcesses } from './processSnapshot'
import { UpdateService } from './updater'
import { Splash } from './splash'
import { readStartupPrefs, writeStartupPrefs } from './startupPrefs'
import {
  findSteamRoot,
  getOwnedSteamGames,
  scanSteamLibraries,
  steamPlatformStatus,
} from '../platforms/steam/adapter'
import { readEpicNamespace, scanEpicGames } from '../platforms/epic/adapter'
import type { EpicInstalledGame, EpicScanResult } from '../platforms/epic/adapter'
import { scanRiotGames } from '../platforms/riot/adapter'
import { launchXboxGame, scanXboxGames } from '../platforms/xbox/adapter'
import { scanRockstarGames } from '../platforms/rockstar/adapter'
import { scanGogGames } from '../platforms/gog/adapter'
import { scanEaGames } from '../platforms/ea/adapter'
import { scanUbisoftGames } from '../platforms/ubisoft/adapter'
import { scanBattleNetGames } from '../platforms/battlenet/adapter'
import type { InstallScanResult } from '../platforms/installs'
import { inspectGameExecutable, localGameId, validateGameExecutable } from '../platforms/local/adapter'
import { IgdbClient } from '../platforms/igdb/adapter'
import { SteamGridDbClient } from '../platforms/steamgriddb/adapter'
import { EgDataClient } from '../platforms/egdata/adapter'
import type { ArtworkKind, ArtworkPlatform, CustomArtworkKind, ExternalLinkId, GameRecord, LaunchAcknowledgement, LaunchContext, LaunchResult, LocalImportResult, PlatformId } from '../shared/types'
import { changelog } from '../shared/changelog'
import { compareVersions } from '../shared/version'

// Keep existing local libraries and settings after the product rename.
app.setPath('userData', path.join(app.getPath('appData'), 'nexora'))

const igdbClient = new IgdbClient(readIgdbCredentials)
const egDataClient = new EgDataClient()
const steamGridDbClient = new SteamGridDbClient(readSteamGridDbKey)
const translator = new FrenchTranslator(readDeepLKey, getCacheDirectory)
const metadataService = new GameMetadataService(getCacheDirectory, {
  igdb: igdbClient,
  egdata: egDataClient,
  epicNamespace: readEpicNamespace,
  translate: (text) => translator.toFrench(text),
})
const mediaService = new GameMediaService(getCacheDirectory, metadataService)
const installSizeService = new InstallSizeService()
const updateService = new UpdateService()
const artworkService = new GameArtworkService(getCacheDirectory, {
  metadata: metadataService,
  steamGridDb: steamGridDbClient,
})
let mainWindow: BrowserWindow | null = null
/** Appelé quand l'interface signale son premier rendu (IPC app:renderer-ready) ; défini par createWindow. */
let rendererReadyHandler: (() => void) | null = null

/** Si l'interface ne signale rien après ready-to-show, on affiche la fenêtre quand même. */
const RENDERER_READY_TIMEOUT_MS = 4_000
/** Garde-fou absolu : au-delà, la fenêtre est affichée même si le chargement n'est pas terminé. */
const STARTUP_TIMEOUT_MS = 20_000

/* ---------- Bienvenue et nouveautés ---------- */

let launchContextPromise: Promise<LaunchContext> | null = null

/** Le développement partage le dossier de données du .exe : ses marqueurs sont séparés pour ne pas masquer les nouveautés d'une version publiée. */
function appStateNamespace(): AppStateNamespace {
  return app.isPackaged ? '' : 'dev.'
}

/** Développement uniquement : RELAY_PREVIEW_LAUNCH=welcome ou update force l'affichage, sans rien mémoriser. */
function launchPreview(): 'welcome' | 'update' | null {
  const value = process.env.RELAY_PREVIEW_LAUNCH
  return !app.isPackaged && (value === 'welcome' || value === 'update') ? value : null
}

async function computeLaunchContextAtStartup(): Promise<LaunchContext> {
  const currentVersion = app.getVersion()
  const preview = launchPreview()
  if (preview === 'welcome') return { currentVersion, welcome: true, whatsNew: null }
  if (preview === 'update') {
    return { currentVersion, welcome: false, whatsNew: { from: '0.0.0', to: changelog[0]?.version ?? currentVersion, change: 'minor' } }
  }
  const namespace = appStateNamespace()
  const state = await readAppState(namespace)
  const context = computeLaunchContext(currentVersion, state)
  // Bienvenue en attente : on retient le premier lancement pour la représenter tant qu'elle n'a pas été fermée.
  if (context.welcome && state.firstRunAt === null) await writeAppState(namespace, { firstRunAt: new Date().toISOString() })
  return context
}

/** Calculé une seule fois (avant toute synchronisation) puis mémorisé : la lecture reste idempotente. */
function getLaunchContext(): Promise<LaunchContext> {
  launchContextPromise ??= computeLaunchContextAtStartup().catch((error: unknown) => {
    launchContextPromise = null
    throw error
  })
  return launchContextPromise
}

async function acknowledgeLaunch(kind: LaunchAcknowledgement): Promise<void> {
  const context = await getLaunchContext()
  if (!launchPreview()) {
    const namespace = appStateNamespace()
    const stored = (await readAppState(namespace)).lastSeenVersion
    // On garde la version la plus haute jamais présentée : une rétrogradation ne réaffiche pas d'anciennes nouveautés.
    const lastSeenVersion = stored !== null && (compareVersions(stored, context.currentVersion) ?? -1) > 0 ? stored : context.currentVersion
    await writeAppState(namespace, kind === 'welcome' ? { welcomeDismissedAt: new Date().toISOString(), lastSeenVersion } : { lastSeenVersion })
  }
  launchContextPromise = Promise.resolve(kind === 'welcome' ? { ...context, welcome: false } : { ...context, whatsNew: null })
}

/** Journal de diagnostic du suivi des jeux : %APPDATA%\nexora\suivi-jeux.log (tronqué au-delà de 512 Ko au démarrage). */
function trackingLogPath(): string {
  return path.join(app.getPath('userData'), 'suivi-jeux.log')
}

function traceTracking(message: string): void {
  const line = `${new Date().toISOString()} ${message}`
  console.log(`Relay — ${message}`)
  void appendFile(trackingLogPath(), `${line}\n`, 'utf8').catch(() => undefined)
}

/** Noms des .exe d'un dossier de jeu (4 niveaux, 4000 entrées au plus, parcours en largeur). */
async function listExecutableNames(root: string): Promise<string[]> {
  const names: string[] = []
  const queue: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }]
  let visited = 0
  for (let next = queue.shift(); next !== undefined && visited < 4000; next = queue.shift()) {
    let entries: Dirent[]
    try {
      entries = await readdir(next.directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      visited += 1
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.exe')) names.push(entry.name)
      else if (entry.isDirectory() && next.depth < 4) queue.push({ directory: path.join(next.directory, entry.name), depth: next.depth + 1 })
    }
  }
  return names
}

/** Suivi des processus : détecte lancement et fermeture des jeux installés et mesure le temps de jeu. */
const processMonitor = new GameProcessMonitor({
  listProcesses,
  listExecutableNames,
  log: (message, error) => {
    console.error(message, error)
    traceTracking(`${message} ${error instanceof Error ? error.message : ''}`.trim())
  },
  trace: traceTracking,
  loadGames: async () => (await listGames())
    .filter((game) => game.installed && isMonitoredPlatform(game.platform) && (game.installPath !== null || game.launchPath !== null))
    .map(({ id, title, platform, externalId, installPath, launchPath }) => ({ id, title, platform, externalId, installPath, launchPath })),
  store: {
    listOpenSessions: listOpenPlaySessions,
    startSession: startPlaySession,
    saveSessions: savePlaySessions,
    recordLaunch,
  },
})

const repositoryUrl = 'https://github.com/Fuzoxxxxxxxx/relay'
const externalLinks: Record<ExternalLinkId, string> = {
  website: 'https://relaylauncher.vercel.app/',
  github: repositoryUrl,
  releases: `${repositoryUrl}/releases`,
  issues: `${repositoryUrl}/issues`,
  egdata: 'https://egdata.app/',
  igdb: 'https://www.igdb.com/',
  steamgriddb: 'https://www.steamgriddb.com/',
  deepl: 'https://www.deepl.com/',
}

function trustedSender(event: IpcMainInvokeEvent): void {
  const senderUrl = event.senderFrame?.url ?? ''
  const isDev = isSameOrigin(senderUrl, process.env.VITE_DEV_SERVER_URL)
  let isPackaged = false
  try {
    const packagedEntry = path.resolve(__dirname, '..', '..', 'dist', 'index.html')
    isPackaged = senderUrl.startsWith('file://')
      && path.resolve(fileURLToPath(senderUrl)).toLowerCase() === packagedEntry.toLowerCase()
  } catch {
    isPackaged = false
  }
  if (!isDev && !isPackaged) throw new Error('Origine IPC non autorisée.')
}

function isSameOrigin(first: string, second: string | undefined): boolean {
  if (!second) return false
  try {
    return new URL(first).origin === new URL(second).origin
  } catch {
    return false
  }
}

function requireString(value: unknown, label: string, maxLength = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new Error(`${label} invalide.`)
  }
  return value
}

const monitoredPlatforms: readonly string[] = ['steam', 'epic', 'riot', 'xbox', 'rockstar', 'gog', 'ea', 'ubisoft', 'battlenet', 'local']

function isArtworkPlatform(value: unknown): value is ArtworkPlatform {
  return typeof value === 'string' && monitoredPlatforms.includes(value)
}

function isMonitoredPlatform(platform: PlatformId): boolean {
  return monitoredPlatforms.includes(platform)
}

/** Enregistre les jeux d'un scan par registre (Xbox, Rockstar, GOG, EA, Ubisoft, Battle.net) : le statut d'installation n'est réinitialisé que si la lecture est complète. */
async function syncInstalledPlatform(
  platform: 'xbox' | 'rockstar' | 'gog' | 'ea' | 'ubisoft' | 'battlenet',
  scan: {
    detected: boolean
    complete: boolean
    games: Array<{ appId: string; title: string; installPath: string; launchExecutable: string | null }>
  },
): Promise<{ added: number; updated: number }> {
  if (!scan.detected) return { added: 0, updated: 0 }
  return syncPlatformGames(platform, {
    installedGames: scan.games.map((game) => ({
      appId: game.appId,
      title: game.title,
      installPath: game.installPath,
      launchPath: game.launchExecutable ?? undefined,
    })),
    ownedGames: [],
    resetInstalledStatus: scan.complete,
  })
}

/**
 * `installations.jsonl` n'a pas de nom de jeu : quand il a fallu le déduire du dossier (« rocketleague »), on demande
 * le nom officiel à egdata via le namespace du jeu (« Rocket League »). En cas d'échec, le nom déduit est conservé.
 */
async function resolveGuessedEpicTitles(games: EpicInstalledGame[]): Promise<void> {
  const compact = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/g, '')
  await Promise.all(games.map(async (game) => {
    if (!game.titleIsGuess || !game.namespace) return
    try {
      const offer = await egDataClient.findBySandbox(game.namespace, game.title, (first, second) => compact(first) === compact(second))
      const officialTitle = offer?.title.replace(/[®™]/g, '').trim()
      if (officialTitle) {
        game.title = officialTitle
        game.titleIsGuess = false
      }
    } catch {
      // egdata indisponible : on garde le nom déduit du dossier
    }
  }))
}

/** Message affiché pour Epic : explique ce qui n'a pas été importé au lieu de l'ignorer en silence. */
function epicNote(scan: EpicScanResult): string {
  if (scan.games.length === 0 && scan.skipped.length === 0) {
    return 'Aucun jeu Epic installé trouvé. Relay importe uniquement les jeux installés, pas toute votre bibliothèque Epic.'
  }
  const base = 'Jeux installés importés depuis les manifestes locaux du launcher.'
  if (scan.skipped.length === 0) return base
  const shown = scan.skipped.slice(0, 3).map((item) => `${item.title} (${item.reason})`).join(' ; ')
  const more = scan.skipped.length > 3 ? ` et ${scan.skipped.length - 3} autre(s)` : ''
  return `${base} Non importé(s) : ${shown}${more}.`
}

/** Chemin normalisé servant à reconnaître un même jeu vu par deux launchers. */
function installKey(installPath: string): string {
  return path.resolve(installPath).toLowerCase()
}

/**
 * Lance le scan d'un launcher (GOG, EA, Ubisoft, Battle.net). Un jeu déjà détecté dans le même dossier par une autre
 * plateforme y reste (pas de doublon) ; une erreur est notée sans interrompre la synchronisation.
 */
async function runInstallScan(
  label: string,
  scan: () => Promise<InstallScanResult>,
  claimed: Set<string>,
  errors: string[],
): Promise<InstallScanResult> {
  try {
    const result = await scan()
    errors.push(...result.errors)
    const games = result.games.filter((game) => !claimed.has(installKey(game.installPath)))
    for (const game of games) claimed.add(installKey(game.installPath))
    return { ...result, games }
  } catch (error) {
    errors.push(`${label} : ${error instanceof Error ? error.message : 'Erreur de lecture inconnue.'}`)
    return { detected: false, complete: false, games: [], errors: [] }
  }
}

function refreshProcessMonitor(): void {
  void processMonitor.refreshGames().catch((error: unknown) => {
    console.error('Relay — actualisation du suivi des jeux impossible :', error)
  })
}

/** Transmet le lancement au launcher de la plateforme. N'enregistre rien : voir settleLaunch. */
async function handOffLaunch(game: GameRecord): Promise<void> {
  if (game.platform === 'steam') {
    if (!/^\d+$/.test(game.externalId)) throw new Error('Identifiant Steam invalide.')
    if (!await findSteamRoot()) throw new Error('Steam n’est pas détecté. Installez Steam pour lancer ce jeu.')
    const protocolUrl = game.installed
      ? `steam://run/${game.externalId}`
      : `steam://install/${game.externalId}`
    await shell.openExternal(protocolUrl)
    return
  }
  if (game.platform === 'epic') {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(game.externalId)) throw new Error('Identifiant Epic Games invalide.')
    await shell.openExternal(`com.epicgames.launcher://apps/${encodeURIComponent(game.externalId)}?action=launch&silent=true`)
    return
  }
  if (game.platform === 'riot') {
    if (!['league_of_legends', 'valorant', 'pft'].includes(game.externalId)) {
      throw new Error('Identifiant de jeu Riot Games non pris en charge.')
    }
    if (!game.installed) throw new Error('Ce jeu Riot Games n’est pas installé.')
    await shell.openExternal(`riotclient://launch-product=${game.externalId}&launch-patchline=live`)
    return
  }
  if (game.platform === 'local') {
    if (!game.installed || !game.installPath || !game.launchPath) {
      throw new Error('Le jeu local n’a pas de programme de lancement enregistré.')
    }
    const executable = await validateGameExecutable(game.installPath, game.launchPath)
    const launchError = await shell.openPath(executable)
    if (launchError) throw new Error(`Impossible de lancer ${game.title} : ${launchError}`)
    return
  }
  if (game.platform === 'xbox') {
    if (!game.installed) throw new Error('Ce jeu Xbox n’est pas installé.')
    await launchXboxGame(game.externalId, game.installPath)
    return
  }
  const launchers: Partial<Record<PlatformId, string>> = {
    rockstar: 'le Rockstar Games Launcher',
    gog: 'GOG Galaxy',
    ea: 'l’EA app',
    battlenet: 'Battle.net',
  }
  const launcher = launchers[game.platform]
  if (launcher) {
    if (!game.installed || !game.installPath || !game.launchPath) {
      throw new Error(`Relay ne connaît pas le programme de lancement de ce jeu ${game.platformLabel} : lancez-le depuis ${launcher}.`)
    }
    const executable = await validateGameExecutable(game.installPath, game.launchPath)
    const launchError = await shell.openPath(executable)
    if (launchError) throw new Error(`Impossible de lancer ${game.title} : ${launchError}`)
    return
  }
  if (game.platform === 'ubisoft') {
    if (!game.installed) throw new Error('Ce jeu Ubisoft Connect n’est pas installé.')
    if (!/^\d{1,10}$/.test(game.externalId)) throw new Error('Identifiant Ubisoft Connect invalide.')
    await shell.openExternal(`uplay://launch/${game.externalId}/0`)
    return
  }
  throw new Error('Aucune méthode de lancement vérifiée n’est disponible pour ce jeu.')
}

/**
 * Après un transfert réussi : le monitor enregistre le lancement quand le jeu démarre vraiment.
 * Si le suivi est indisponible, ou si Relay va se fermer après le lancement, on garde l'enregistrement immédiat historique.
 */
async function settleLaunch(gameId: string): Promise<void> {
  const settings = await getSettings().catch(() => null)
  const trackable = processMonitor.isTracking() && settings?.afterLaunch !== 'close'
  if (processMonitor.commitLaunch(gameId, trackable)) await recordLaunch(gameId)
}

async function requireGame(gameId: unknown) {
  const id = requireString(gameId, 'Identifiant du jeu')
  const game = (await listGames()).find((item) => item.id === id)
  if (!game) throw new Error('Jeu introuvable dans la bibliothèque.')
  if (!isArtworkPlatform(game.platform)) throw new Error('Plateforme non prise en charge pour les métadonnées.')
  return { ...game, platform: game.platform }
}

/** Oublie images automatiques et correspondances de tous les jeux (les choix manuels sont conservés). */
async function refreshAllArtwork(): Promise<number> {
  artworkService.resetLookupCache('steam', 'epic', 'riot', 'xbox', 'rockstar', 'gog', 'ea', 'ubisoft', 'battlenet', 'local')
  let refreshed = 0
  for (const game of await listGames()) {
    if (!isArtworkPlatform(game.platform)) continue
    await artworkService.refresh(game.platform, game.externalId, game.title)
    refreshed += 1
  }
  return refreshed
}

async function registerIpcHandlers(): Promise<void> {
  ipcMain.handle('library:list', async (event) => {
    trustedSender(event)
    return listGames()
  })
  ipcMain.handle('library:recents', async (event) => {
    trustedSender(event)
    return listRecentGames()
  })
  ipcMain.handle('library:sync', async (event) => {
    trustedSender(event)
    const sendProgress = (stage: string, completed: number, total: number) => {
      event.sender.send('library:sync-progress', { stage, completed, total })
    }
    const errors: string[] = []
    const total = 11
    sendProgress('Recherche des launchers installés (Steam, Epic Games, Riot Games, Xbox, Rockstar, GOG, EA, Ubisoft, Battle.net)', 0, total)
    const steamRoot = await findSteamRoot()
    sendProgress('Lecture des bibliothèques Steam', 1, total)
    let steamGames: Array<{ appId: string; title: string; installPath: string }> = []
    let resetSteamInstallStatus = false
    let ownedGames: Array<{ appId: string; title: string }> = []
    let steamNote = steamRoot ? 'Le launcher est détecté, mais ses bibliothèques n’ont pas pu être lues.' : 'Steam n’a pas été détecté sur cet ordinateur.'
    const steamDetected = Boolean(steamRoot)
    if (steamRoot) {
      try {
        const libraries = await scanSteamLibraries()
        steamGames = libraries.flatMap((library) => library.games)
        errors.push(...libraries.flatMap((library) => library.error ? [library.error] : []))
        resetSteamInstallStatus = libraries.length > 0 && libraries.every((library) => library.complete)
        steamNote = 'Jeux installés importés depuis les bibliothèques Steam locales.'
      } catch (error) {
        errors.push(`Steam : ${error instanceof Error ? error.message : 'Erreur de lecture inconnue.'}`)
      }
    }
    let credentials: Awaited<ReturnType<typeof readSteamCredentials>> = null
    if (steamDetected) {
      try {
        credentials = await readSteamCredentials()
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Les identifiants Steam n’ont pas pu être lus.')
      }
    }
    if (credentials) {
      try {
        ownedGames = await getOwnedSteamGames(credentials.apiKey, credentials.steamId)
        steamNote = 'Bibliothèque locale et jeux possédés synchronisés.'
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'La bibliothèque Steam possédée n’a pas pu être importée.')
      }
    } else if (steamDetected) {
      steamNote = 'Jeux installés importés. Configurez Steam Web API pour importer les jeux possédés.'
    }
    sendProgress('Lecture des manifestes Epic Games', 2, total)
    let epicScan: EpicScanResult = { detected: false, complete: false, games: [], errors: [], skipped: [] }
    try {
      epicScan = await scanEpicGames()
      await resolveGuessedEpicTitles(epicScan.games)
      errors.push(...epicScan.errors)
    } catch (error) {
      errors.push(`Epic Games : ${error instanceof Error ? error.message : 'Erreur de lecture inconnue.'}`)
    }

    sendProgress('Lecture des installations Riot Games', 3, total)
    let riotScan: Awaited<ReturnType<typeof scanRiotGames>> = {
      detected: false,
      complete: false,
      games: [],
      errors: [],
    }
    try {
      riotScan = await scanRiotGames()
      errors.push(...riotScan.errors)
    } catch (error) {
      errors.push(`Riot Games : ${error instanceof Error ? error.message : 'Erreur de lecture inconnue.'}`)
    }

    sendProgress('Lecture des jeux Xbox', 4, total)
    let xboxScan: Awaited<ReturnType<typeof scanXboxGames>> = { detected: false, complete: false, games: [], errors: [], excluded: [], packages: [] }
    try {
      xboxScan = await scanXboxGames()
      errors.push(...xboxScan.errors)
      traceTracking(
        `scan Xbox : paquets reconnus [${xboxScan.packages.join(', ')}] ; jeux [${xboxScan.games.map((game) => `${game.title} (${game.appId})`).join(' ; ')}] ; exclus [${xboxScan.excluded.join(', ')}]`,
      )
    } catch (error) {
      errors.push(`Xbox : ${error instanceof Error ? error.message : 'Erreur de lecture inconnue.'}`)
    }

    sendProgress('Lecture des jeux Rockstar Games', 5, total)
    let rockstarScan: Awaited<ReturnType<typeof scanRockstarGames>> = { detected: false, complete: false, games: [], errors: [] }
    try {
      rockstarScan = await scanRockstarGames()
      // Un jeu déjà détecté par Steam ou Epic dans le même dossier reste sur sa plateforme (pas de doublon).
      const otherInstalls = new Set([...steamGames, ...epicScan.games].map((game) => path.resolve(game.installPath).toLowerCase()))
      rockstarScan = {
        ...rockstarScan,
        games: rockstarScan.games.filter((game) => !otherInstalls.has(path.resolve(game.installPath).toLowerCase())),
      }
      errors.push(...rockstarScan.errors)
    } catch (error) {
      errors.push(`Rockstar Games : ${error instanceof Error ? error.message : 'Erreur de lecture inconnue.'}`)
    }

    // Un jeu déjà vu dans un dossier par un launcher n'est pas ajouté une seconde fois par un autre (ex. jeu EA ou Ubisoft installé via Steam).
    const claimedInstalls = new Set([...steamGames, ...epicScan.games, ...rockstarScan.games].map((game) => installKey(game.installPath)))

    sendProgress('Lecture des jeux GOG', 6, total)
    const gogScan = await runInstallScan('GOG', scanGogGames, claimedInstalls, errors)
    sendProgress('Lecture des jeux EA app', 7, total)
    const eaScan = await runInstallScan('EA app', scanEaGames, claimedInstalls, errors)
    sendProgress('Lecture des jeux Ubisoft Connect', 8, total)
    const ubisoftScan = await runInstallScan('Ubisoft Connect', scanUbisoftGames, claimedInstalls, errors)
    sendProgress('Lecture des jeux Battle.net', 9, total)
    const battleNetScan = await runInstallScan('Battle.net', scanBattleNetGames, claimedInstalls, errors)

    sendProgress('Enregistrement des jeux détectés', 10, total)
    const steamResult = steamDetected
      ? await syncPlatformGames('steam', {
        installedGames: steamGames,
        ownedGames,
        resetInstalledStatus: resetSteamInstallStatus,
      })
      : { added: 0, updated: 0 }
    // Chemin de l'exécutable connu par Epic : permet de reconnaître le jeu même quand Windows masque le chemin du processus.
    const epicInstalled = epicScan.games.map((game) => ({
      appId: game.appId,
      title: game.title,
      installPath: game.installPath,
      launchPath: game.launchExecutable ?? undefined,
    }))
    const epicResult = epicScan.detected && epicScan.complete
      ? await syncPlatformGames('epic', {
        installedGames: epicInstalled,
        ownedGames: [],
        resetInstalledStatus: true,
      })
      : epicScan.detected
        ? await syncPlatformGames('epic', {
          installedGames: epicInstalled,
          ownedGames: [],
          resetInstalledStatus: false,
        })
        : { added: 0, updated: 0 }
    const riotResult = riotScan.detected && riotScan.complete
      ? await syncPlatformGames('riot', {
        installedGames: riotScan.games,
        ownedGames: [],
        resetInstalledStatus: true,
      })
      : riotScan.detected
        ? await syncPlatformGames('riot', {
          installedGames: riotScan.games,
          ownedGames: [],
          resetInstalledStatus: false,
        })
        : { added: 0, updated: 0 }
    // Fortnite et ses modes (Sauver le monde…) n'ont qu'une fiche : les anciennes fiches séparées sont retirées de la bibliothèque.
    if (epicScan.games.some((game) => game.appId.toLowerCase() === 'fortnite')) {
      const staleFortnite = (await listGames())
        .filter((game) => game.platform === 'epic' && game.externalId.toLowerCase() !== 'fortnite' && /fortnite/i.test(game.title))
        .map((game) => game.externalId)
      await removePlatformGames('epic', [...(epicScan.grouped ?? []), ...staleFortnite])
    }
    const xboxResult = await syncInstalledPlatform('xbox', xboxScan)
    await removePlatformGames('xbox', xboxScan.excluded)
    const rockstarResult = await syncInstalledPlatform('rockstar', rockstarScan)
    const gogResult = await syncInstalledPlatform('gog', gogScan)
    const eaResult = await syncInstalledPlatform('ea', eaScan)
    const ubisoftResult = await syncInstalledPlatform('ubisoft', ubisoftScan)
    const battleNetResult = await syncInstalledPlatform('battlenet', battleNetScan)

    const allGames = await listGames()
    const localGames = allGames.filter((game) => game.platform === 'local')
    sendProgress('Synchronisation terminée', total, total)
    refreshProcessMonitor()
    return {
      added: steamResult.added + epicResult.added + riotResult.added + xboxResult.added + rockstarResult.added
        + gogResult.added + eaResult.added + ubisoftResult.added + battleNetResult.added,
      updated: steamResult.updated + epicResult.updated + riotResult.updated + xboxResult.updated + rockstarResult.updated
        + gogResult.updated + eaResult.updated + ubisoftResult.updated + battleNetResult.updated,
      installed: steamGames.length + epicScan.games.length + riotScan.games.length + xboxScan.games.length + rockstarScan.games.length
        + gogScan.games.length + eaScan.games.length + ubisoftScan.games.length + battleNetScan.games.length + localGames.length,
      ownedImported: ownedGames.length,
      platforms: [
        steamPlatformStatus(steamDetected, steamGames.length, steamNote),
        {
          id: 'epic',
          label: 'Epic Games',
          detected: epicScan.detected,
          installedGames: epicScan.games.length,
          note: epicScan.detected
            ? epicNote(epicScan)
            : 'Epic Games Launcher ou ses manifestes locaux n’ont pas été détectés.',
        },
        {
          id: 'riot',
          label: 'Riot Games',
          detected: riotScan.detected,
          installedGames: riotScan.games.length,
          note: riotScan.detected
            ? `${riotScan.games.length} jeu(x) installé(s) trouvé(s) via le manifeste du client.`
            : 'Riot Client ou son manifeste local n’a pas été détecté.',
        },
        {
          id: 'xbox',
          label: 'Xbox',
          detected: xboxScan.detected,
          installedGames: xboxScan.games.length,
          note: xboxScan.detected
            ? `${xboxScan.games.length} jeu(x) installé(s) trouvé(s) parmi les applications Windows (Xbox, Game Pass, Microsoft Store).`
            : 'L’application Xbox et ses jeux n’ont pas été détectés.',
        },
        {
          id: 'rockstar',
          label: 'Rockstar Games',
          detected: rockstarScan.detected,
          installedGames: rockstarScan.games.length,
          note: rockstarScan.detected
            ? `${rockstarScan.games.length} jeu(x) installé(s) trouvé(s) via le Rockstar Games Launcher.`
            : 'Le Rockstar Games Launcher n’a pas été détecté.',
        },
        {
          id: 'gog',
          label: 'GOG Galaxy',
          detected: gogScan.detected,
          installedGames: gogScan.games.length,
          note: gogScan.detected
            ? `${gogScan.games.length} jeu(x) installé(s) trouvé(s) via le registre GOG (Galaxy ou installeur hors ligne).`
            : 'GOG Galaxy n’a pas été détecté.',
        },
        {
          id: 'ea',
          label: 'EA app',
          detected: eaScan.detected,
          installedGames: eaScan.games.length,
          note: eaScan.detected
            ? `${eaScan.games.length} jeu(x) installé(s) trouvé(s) via le registre de l’EA app.`
            : 'L’EA app n’a pas été détectée.',
        },
        {
          id: 'ubisoft',
          label: 'Ubisoft Connect',
          detected: ubisoftScan.detected,
          installedGames: ubisoftScan.games.length,
          note: ubisoftScan.detected
            ? `${ubisoftScan.games.length} jeu(x) installé(s) trouvé(s) via Ubisoft Connect.`
            : 'Ubisoft Connect n’a pas été détecté.',
        },
        {
          id: 'battlenet',
          label: 'Battle.net',
          detected: battleNetScan.detected,
          installedGames: battleNetScan.games.length,
          note: battleNetScan.detected
            ? `${battleNetScan.games.length} jeu(x) Blizzard installé(s) trouvé(s) via Battle.net.`
            : 'Battle.net n’a pas été détecté.',
        },
        {
          id: 'local',
          label: 'Jeux locaux',
          detected: localGames.length > 0,
          installedGames: localGames.length,
          note: localGames.length
            ? `${localGames.length} jeu(x) ajouté(s) manuellement depuis un fichier .exe.`
            : 'Déposez le fichier .exe du jeu dans cette section pour l’ajouter.',
        },
      ],
      errors,
    }
  })
  ipcMain.handle('library:toggle-favorite', async (event, gameId: unknown) => {
    trustedSender(event)
    return toggleFavorite(requireString(gameId, 'Identifiant du jeu'))
  })
  ipcMain.handle('library:import-local-executables', async (event, executablePaths: unknown): Promise<LocalImportResult> => {
    trustedSender(event)
    let selectedExecutables: string[]
    if (executablePaths === undefined) {
      if (!mainWindow) throw new Error('La fenêtre Relay n’est pas disponible.')
      const executableDialog = await dialog.showOpenDialog(mainWindow, {
        title: 'Choisir les programmes .exe des jeux',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Programmes Windows', extensions: ['exe'] }],
      })
      if (executableDialog.canceled || executableDialog.filePaths.length === 0) return { games: [], created: 0, errors: [] }
      selectedExecutables = executableDialog.filePaths
    } else {
      if (!Array.isArray(executablePaths) || executablePaths.length === 0 || executablePaths.length > 200) {
        throw new Error('Liste de fichiers invalide.')
      }
      selectedExecutables = executablePaths.map((item) => requireString(item, 'Fichier du jeu', 1024))
    }

    // Chaque fichier est vérifié séparément : un fichier refusé n'empêche pas l'import des autres.
    const errors: string[] = []
    const importable = new Map<string, { appId: string; title: string; installPath: string; launchPath: string }>()
    for (const selectedExecutable of selectedExecutables) {
      try {
        const game = await inspectGameExecutable(selectedExecutable)
        const validatedExecutable = await validateGameExecutable(game.folderPath, game.executablePath)
        const externalId = localGameId(validatedExecutable)
        importable.set(externalId, { appId: externalId, title: game.title, installPath: game.folderPath, launchPath: validatedExecutable })
      } catch (error) {
        errors.push(`${path.basename(selectedExecutable)} : ${error instanceof Error ? error.message : 'import impossible.'}`)
      }
    }
    if (importable.size === 0) return { games: [], created: 0, errors }

    const alreadyKnown = new Set((await listGames()).filter((game) => game.platform === 'local').map((game) => game.externalId))
    await syncPlatformGames('local', {
      installedGames: [...importable.values()],
      ownedGames: [],
      resetInstalledStatus: false,
    })
    const games = (await listGames()).filter((game) => game.platform === 'local' && importable.has(game.externalId))
    refreshProcessMonitor()
    return { games, created: games.filter((game) => !alreadyKnown.has(game.externalId)).length, errors }
  })
  ipcMain.handle('library:install-size', async (event, gameId: unknown, refresh: unknown) => {
    trustedSender(event)
    const id = requireString(gameId, 'Identifiant du jeu')
    if (refresh !== undefined && typeof refresh !== 'boolean') throw new Error('Option d’actualisation invalide.')
    const game = (await listGames()).find((item) => item.id === id)
    if (!game) throw new Error('Jeu introuvable dans la bibliothèque.')
    if (!game.installed || !game.installPath) return null
    return installSizeService.size(game.installPath, refresh === true)
  })
  ipcMain.handle('library:remove-local-game', async (event, gameId: unknown) => {
    trustedSender(event)
    const id = requireString(gameId, 'Identifiant du jeu')
    const game = (await listGames()).find((item) => item.id === id)
    if (!game || game.platform !== 'local') throw new Error('Jeu local introuvable dans la bibliothèque.')
    await removeLocalGame(id)
    refreshProcessMonitor()
    return true
  })
  ipcMain.handle('library:launch', async (event, gameId: unknown): Promise<LaunchResult> => {
    trustedSender(event)
    const id = requireString(gameId, 'Identifiant du jeu')
    const game = (await listGames()).find((item) => item.id === id)
    if (!game) throw new Error('Jeu introuvable dans la bibliothèque.')
    // Seuls les jeux installés sont suivis : les autres ouvrent une page d'installation, sans lancement.
    const monitored = game.installed && isMonitoredPlatform(game.platform)
    if (monitored && !processMonitor.beginLaunch(id)) return { status: 'already-running' }
    try {
      await handOffLaunch(game)
    } catch (error) {
      if (monitored) processMonitor.abortLaunch(id)
      throw error
    }
    if (monitored) await settleLaunch(id)
    return { status: 'launched' }
  })
  ipcMain.handle('library:set-hidden', async (event, gameId: unknown, hidden: unknown) => {
    trustedSender(event)
    if (typeof hidden !== 'boolean') throw new Error('Valeur de masquage invalide.')
    return setGameHidden(requireString(gameId, 'Identifiant du jeu'), hidden)
  })
  ipcMain.handle('library:rename', async (event, gameId: unknown, title: unknown) => {
    trustedSender(event)
    if (title !== null && typeof title !== 'string') throw new Error('Nom du jeu invalide.')
    const updated = await renameGame(requireString(gameId, 'Identifiant du jeu'), title)
    // Epic, Xbox, Rockstar, les autres launchers et les jeux locaux retrouvent leurs images à partir du nom : on relance la recherche.
    if (updated.platform !== 'steam' && updated.platform !== 'riot' && isArtworkPlatform(updated.platform)) {
      await artworkService.refresh(updated.platform, updated.externalId, updated.title)
    }
    return updated
  })
  ipcMain.handle('library:open-folder', async (event, gameId: unknown) => {
    trustedSender(event)
    const id = requireString(gameId, 'Identifiant du jeu')
    const game = (await listGames()).find((item) => item.id === id)
    if (!game) throw new Error('Jeu introuvable dans la bibliothèque.')
    if (!game.installed || !game.installPath) throw new Error('Ce jeu n’a pas de dossier d’installation connu.')
    const folder = await stat(game.installPath).catch(() => null)
    if (!folder?.isDirectory()) throw new Error('Le dossier d’installation est introuvable sur ce disque.')
    const failure = await shell.openPath(game.installPath)
    if (failure) throw new Error(`Impossible d’ouvrir le dossier : ${failure}`)
  })
  ipcMain.handle('library:uninstall', async (event, gameId: unknown) => {
    trustedSender(event)
    const id = requireString(gameId, 'Identifiant du jeu')
    const game = (await listGames()).find((item) => item.id === id)
    if (!game) throw new Error('Jeu introuvable dans la bibliothèque.')
    if (game.platform !== 'steam' || !game.installed || !/^\d+$/.test(game.externalId)) {
      throw new Error('La désinstallation n’est proposée que pour les jeux Steam installés.')
    }
    if (!await findSteamRoot()) throw new Error('Steam n’est pas détecté.')
    // Steam affiche lui-même sa confirmation : Relay ne supprime aucun fichier.
    await shell.openExternal(`steam://uninstall/${game.externalId}`)
  })
  ipcMain.handle('library:open-steamdb', async (event, gameId: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    const { match } = await metadataService.details(game.platform, game.externalId, game.title)
    if (!match.steamAppId || !/^\d+$/.test(match.steamAppId)) throw new Error('Ce jeu n’a pas de page SteamDB connue.')
    await shell.openExternal(`https://steamdb.info/app/${match.steamAppId}/`)
  })
  ipcMain.handle('metadata:get', async (event, gameId: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    return metadataService.details(game.platform, game.externalId, game.title)
  })
  ipcMain.handle('metadata:refresh', async (event, gameId: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    await artworkService.refresh(game.platform, game.externalId, game.title)
    return metadataService.details(game.platform, game.externalId, game.title)
  })
  ipcMain.handle('metadata:search-matches', async (event, gameId: unknown, query: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    return metadataService.searchCandidates(requireString(query, 'Recherche', 120), game.platform)
  })
  ipcMain.handle('metadata:set-match', async (event, gameId: unknown, source: unknown, id: unknown, name: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    let override: ManualMatch
    if (source === 'steam' || source === 'igdb') {
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Identifiant de correspondance invalide.')
      override = { source, id }
    } else if (source === 'egdata') {
      if (game.platform !== 'epic' && game.platform !== 'riot') throw new Error('egdata n’est disponible que pour les jeux Epic et Riot.')
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw new Error('Identifiant de correspondance invalide.')
      override = { source, id, title: requireString(name, 'Nom du jeu', 200) }
    } else {
      throw new Error('Source de correspondance invalide.')
    }
    await metadataService.setOverride(game.platform, game.externalId, override)
    await artworkService.refresh(game.platform, game.externalId, game.title, true)
    return metadataService.details(game.platform, game.externalId, game.title)
  })
  ipcMain.handle('metadata:clear-match', async (event, gameId: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    await metadataService.setOverride(game.platform, game.externalId, null)
    await artworkService.refresh(game.platform, game.externalId, game.title, true)
    return metadataService.details(game.platform, game.externalId, game.title)
  })
  ipcMain.handle('artwork:choose-custom', async (event, platform: unknown, appId: unknown, kind: unknown) => {
    trustedSender(event)
    if (!isArtworkPlatform(platform)) throw new Error('Plateforme d’illustration invalide.')
    if (kind !== 'cover' && kind !== 'hero') throw new Error('Type d’illustration invalide.')
    if (!mainWindow) throw new Error('La fenêtre Relay n’est pas disponible.')
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: kind === 'cover' ? 'Choisir une jaquette' : 'Choisir une bannière',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    })
    if (selection.canceled || !selection.filePaths[0]) return false
    await artworkService.setCustom(platform, requireString(appId, 'Identifiant du jeu', 128), kind as CustomArtworkKind, selection.filePaths[0])
    return true
  })
  ipcMain.handle('artwork:clear-custom', async (event, platform: unknown, appId: unknown) => {
    trustedSender(event)
    if (!isArtworkPlatform(platform)) throw new Error('Plateforme d’illustration invalide.')
    await artworkService.clearCustom(platform, requireString(appId, 'Identifiant du jeu', 128))
  })
  ipcMain.handle('artwork:refresh-all', async (event) => {
    trustedSender(event)
    return refreshAllArtwork()
  })
  ipcMain.handle('artwork:load', async (event, platform: unknown, appId: unknown, title: unknown, kind: unknown) => {
    trustedSender(event)
    if (!isArtworkPlatform(platform)) throw new Error('Plateforme d’illustration invalide.')
    const id = requireString(appId, 'Identifiant du jeu', 128)
    const gameTitle = requireString(title, 'Titre du jeu', 200)
    if (typeof kind !== 'string' || !['cover', 'hero', 'icon'].includes(kind)) {
      throw new Error('Type d’illustration invalide.')
    }
    const artwork = await artworkService.get(platform, id, gameTitle, kind as ArtworkKind)
    if (artwork || platform !== 'local') return artwork
    const localGame = (await listGames()).find((game) => game.platform === 'local' && game.externalId === id)
    if (!localGame?.launchPath) return null
    const executableIcon = await app.getFileIcon(localGame.launchPath, { size: 'large' })
    return executableIcon.isEmpty() ? null : executableIcon.toDataURL()
  })
  ipcMain.handle('artwork:refresh', async (event, platform: unknown, appId: unknown, title: unknown) => {
    trustedSender(event)
    if (!isArtworkPlatform(platform)) throw new Error('Plateforme d’illustration invalide.')
    return artworkService.refresh(platform, requireString(appId, 'Identifiant du jeu', 128), requireString(title, 'Titre du jeu', 200))
  })
  ipcMain.handle('settings:get', async (event) => {
    trustedSender(event)
    return getSettings()
  })
  ipcMain.handle('settings:update', async (event, value: unknown) => {
    trustedSender(event)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Paramètres invalides.')
    const updated = value as Parameters<typeof updateSettings>[0]
    const settings = await updateSettings(updated)
    if (updated.launchAtStartup !== undefined) {
      app.setLoginItemSettings({ openAtLogin: updated.launchAtStartup })
    }
    if (updated.autoCheckUpdates !== undefined || updated.includePrereleases !== undefined) {
      updateService.configure({ autoCheck: settings.autoCheckUpdates, allowPrerelease: settings.includePrereleases })
    }
    return settings
  })
  ipcMain.handle('settings:choose-cache-directory', async (event) => {
    trustedSender(event)
    if (!mainWindow) throw new Error('La fenêtre Relay n’est pas disponible.')
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choisir le dossier de cache des illustrations',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return getSettings()
    await setCacheDirectory(result.filePaths[0])
    return getSettings()
  })
  ipcMain.handle('settings:reset', async (event) => {
    trustedSender(event)
    const settings = await resetSettings()
    app.setLoginItemSettings({ openAtLogin: settings.launchAtStartup })
    updateService.configure({ autoCheck: settings.autoCheckUpdates, allowPrerelease: settings.includePrereleases })
    return settings
  })
  ipcMain.handle('settings:open-data-directory', async (event) => {
    trustedSender(event)
    const failure = await shell.openPath(app.getPath('userData'))
    if (failure) throw new Error(`Impossible d’ouvrir le dossier des données : ${failure}`)
  })
  ipcMain.handle('library:export', async (event) => {
    trustedSender(event)
    if (!mainWindow) throw new Error('La fenêtre Relay n’est pas disponible.')
    const today = new Date().toISOString().slice(0, 10)
    const target = await dialog.showSaveDialog(mainWindow, {
      title: 'Exporter la bibliothèque',
      defaultPath: path.join(app.getPath('documents'), `relay-bibliotheque-${today}.json`),
      filters: [{ name: 'Fichier JSON', extensions: ['json'] }],
    })
    if (target.canceled || !target.filePath) return { saved: false, count: 0 }
    // Chemins d'installation et de lancement volontairement exclus : l'export peut être partagé.
    const games = (await listGames()).map((game) => ({
      title: game.title,
      originalTitle: game.originalTitle,
      platform: game.platform,
      externalId: game.externalId,
      installed: game.installed,
      favorite: game.favorite,
      hidden: game.hidden,
      addedAt: game.addedAt,
      lastPlayedAt: game.lastPlayedAt,
      launchCount: game.launchCount,
      playTimeSeconds: game.playTimeSeconds,
      developer: game.developer,
      publisher: game.publisher,
    }))
    await writeFile(target.filePath, JSON.stringify({ exportedAt: new Date().toISOString(), relayVersion: app.getVersion(), games }, null, 2), 'utf8')
    return { saved: true, count: games.length }
  })
  ipcMain.handle('settings:save-steam-credentials', async (event, steamId: unknown, apiKey: unknown) => {
    trustedSender(event)
    await saveSteamCredentials(
      requireString(steamId, 'Identifiant Steam', 17),
      requireString(apiKey, 'Clé Steam Web API', 32),
    )
    return getSettings()
  })
  ipcMain.handle('settings:clear-steam-credentials', async (event) => {
    trustedSender(event)
    await clearSteamCredentials()
    return getSettings()
  })
  ipcMain.handle('settings:save-igdb-credentials', async (event, clientId: unknown, clientSecret: unknown) => {
    trustedSender(event)
    const credentials = {
      clientId: requireString(clientId, 'Client ID Twitch/IGDB', 128),
      clientSecret: requireString(clientSecret, 'Client Secret Twitch/IGDB', 128),
    }
    await igdbClient.validateCredentials(credentials)
    await saveIgdbCredentials(credentials.clientId, credentials.clientSecret)
    await refreshAllArtwork()
    return getSettings()
  })
  ipcMain.handle('settings:clear-igdb-credentials', async (event) => {
    trustedSender(event)
    await clearIgdbCredentials()
    igdbClient.clearCache()
    await refreshAllArtwork()
    return getSettings()
  })
  ipcMain.handle('settings:save-steamgriddb-key', async (event, apiKey: unknown) => {
    trustedSender(event)
    const key = requireString(apiKey, 'Clé SteamGridDB', 64)
    await steamGridDbClient.validateKey(key)
    await saveSteamGridDbKey(key)
    await refreshAllArtwork()
    return getSettings()
  })
  ipcMain.handle('settings:clear-steamgriddb-key', async (event) => {
    trustedSender(event)
    await clearSteamGridDbKey()
    steamGridDbClient.clearCache()
    await refreshAllArtwork()
    return getSettings()
  })
  ipcMain.handle('media:list', async (event, gameId: unknown) => {
    trustedSender(event)
    const game = await requireGame(gameId)
    return mediaService.list(game.platform, game.externalId, game.title)
  })
  ipcMain.handle('media:image', async (event, gameId: unknown, id: unknown, size: unknown) => {
    trustedSender(event)
    if (typeof id !== 'string' || (size !== 'thumb' && size !== 'full')) throw new Error('Demande d’image invalide.')
    const game = await requireGame(gameId)
    return mediaService.image(game.platform, game.externalId, game.title, id, size)
  })
  ipcMain.handle('media:open-video', async (event, gameId: unknown, id: unknown) => {
    trustedSender(event)
    if (typeof id !== 'string') throw new Error('Demande de vidéo invalide.')
    const game = await requireGame(gameId)
    const url = await mediaService.videoUrl(game.platform, game.externalId, game.title, id)
    if (!url) throw new Error('Vidéo introuvable.')
    await shell.openExternal(url)
  })
  ipcMain.handle('settings:save-deepl-key', async (event, apiKey: unknown) => {
    trustedSender(event)
    const key = requireString(apiKey, 'Clé DeepL', 80)
    await translator.validateKey(key)
    await saveDeepLKey(key)
    // Les descriptions restées sans traduction (faute de clé) sont recalculées au prochain affichage.
    await metadataService.expireDegraded()
    return getSettings()
  })
  ipcMain.handle('settings:clear-deepl-key', async (event) => {
    trustedSender(event)
    await clearDeepLKey()
    return getSettings()
  })

  ipcMain.handle('update:get-state', async (event) => {
    trustedSender(event)
    return updateService.getState()
  })
  ipcMain.handle('update:check', async (event) => {
    trustedSender(event)
    return updateService.check()
  })
  ipcMain.handle('update:install', async (event) => {
    trustedSender(event)
    updateService.install()
  })

  ipcMain.handle('app:open-link', async (event, id: unknown) => {
    trustedSender(event)
    if (typeof id !== 'string' || !Object.hasOwn(externalLinks, id)) throw new Error('Lien non autorisé.')
    await shell.openExternal(externalLinks[id as ExternalLinkId])
  })

  ipcMain.handle('app:get-launch-context', async (event) => {
    trustedSender(event)
    return getLaunchContext()
  })
  ipcMain.handle('app:acknowledge-launch', async (event, kind: unknown) => {
    trustedSender(event)
    if (kind !== 'welcome' && kind !== 'whats-new') throw new Error('Acquittement invalide.')
    await acknowledgeLaunch(kind)
  })

  ipcMain.handle('processes:get-running', async (event) => {
    trustedSender(event)
    return processMonitor.getRunning()
  })

  ipcMain.on('app:renderer-ready', (event) => {
    if (event.senderFrame?.url && mainWindow?.webContents.mainFrame.url === event.senderFrame.url) rendererReadyHandler?.()
  })

  ipcMain.on('window:minimize', (event) => {
    if (event.senderFrame?.url && mainWindow?.webContents.mainFrame.url === event.senderFrame.url) mainWindow.minimize()
  })
  ipcMain.on('window:toggle-maximize', (event) => {
    if (event.senderFrame?.url && mainWindow?.webContents.mainFrame.url === event.senderFrame.url) {
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
    }
  })
  ipcMain.on('window:close', (event) => {
    if (event.senderFrame?.url && mainWindow?.webContents.mainFrame.url === event.senderFrame.url) mainWindow.close()
  })
}

function createWindow(splash: Splash | null = null): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0a0b0f',
    frame: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  const window = mainWindow
  let windowReady = false
  let rendererReady = false
  let revealed = false

  /** Affiche la fenêtre principale (après la durée minimale du splash), puis le splash s'efface en fondu. */
  const reveal = (): void => {
    if (revealed) return
    revealed = true
    void (splash ? splash.minimumElapsed() : Promise.resolve()).then(() => {
      if (window.isDestroyed()) {
        splash?.destroy()
        return
      }
      window.show()
      void splash?.dismiss()
      // « Démarrer réduit » : la fenêtre est réduite dans la barre des tâches dès son ouverture.
      void getSettings().then((settings) => {
        if (settings.startMinimized && !window.isDestroyed()) window.minimize()
      }).catch(() => undefined)
    })
  }
  // Sans splash : comportement historique (affichage dès ready-to-show). Avec splash : on attend aussi le premier rendu des données.
  const tryReveal = (): void => {
    if (windowReady && (rendererReady || !splash)) reveal()
  }
  rendererReadyHandler = () => {
    rendererReady = true
    tryReveal()
  }
  window.once('ready-to-show', () => {
    windowReady = true
    tryReveal()
    if (splash) setTimeout(reveal, RENDERER_READY_TIMEOUT_MS)
  })
  if (splash) setTimeout(reveal, STARTUP_TIMEOUT_MS)
  window.on('closed', () => splash?.destroy())
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    // -3 (ERR_ABORTED) : navigation annulée volontairement (will-navigate), pas une panne.
    if (!isMainFrame || errorCode === -3) return
    console.error(`Relay — chargement de l'interface impossible (${errorCode}) : ${errorDescription}`)
    splash?.destroy()
    dialog.showErrorBox('Relay', 'L’interface de Relay n’a pas pu être chargée. Relancez l’application ou réinstallez-la.')
    app.quit()
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devOrigin = process.env.VITE_DEV_SERVER_URL
    if (isSameOrigin(targetUrl, devOrigin)) return
    const packagedEntry = pathToFileURL(path.resolve(__dirname, '..', '..', 'dist', 'index.html')).href
    if (!devOrigin && targetUrl === packagedEntry) return
    event.preventDefault()
  })

  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL).catch((error: unknown) => {
      console.error('Impossible de charger l’interface de développement :', error)
    })
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html')).catch((error: unknown) => {
      console.error('Impossible de charger l’interface Relay :', error)
    })
  }
}

// Une seule instance : indispensable pour que l'installeur puisse remplacer les fichiers lors d'une mise à jour.
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (hasSingleInstanceLock) {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })
} else {
  app.quit()
}

void (async () => {
  if (!hasSingleInstanceLock) return
  try {
    await app.whenReady()
    // Splash en premier : les préférences viennent d'un petit JSON lu en synchrone, sans attendre la base de données.
    const startup = readStartupPrefs()
    const splash = startup.splashAnimation && !startup.startMinimized ? new Splash(startup.reducedMotion) : null
    await registerIpcHandlers()
    // Le contexte est calculé avant la fenêtre : aucune synchronisation n'a encore pu écrire de jeux dans la base.
    void getLaunchContext().catch(() => undefined)
    createWindow(splash)
    updateService.onChange((state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:state', state)
    })
    void getSettings()
      .then((settings) => {
        updateService.configure({ autoCheck: settings.autoCheckUpdates, allowPrerelease: settings.includePrereleases })
        // Remet d'aplomb les copies lues au démarrage suivant (fichier absent ou réglage modifié hors de l'application).
        writeStartupPrefs({ startMinimized: settings.startMinimized, reducedMotion: settings.motion === 'reduced' })
      })
      .catch(() => undefined)
    updateService.start()

    processMonitor.onChange((running) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('processes:changed', running)
    })
    const logInfo = await stat(trackingLogPath()).catch(() => null)
    if (logInfo && logInfo.size > 512 * 1024) await writeFile(trackingLogPath(), '', 'utf8').catch(() => undefined)
    void processMonitor.start().catch((error: unknown) => {
      console.error('Relay — suivi des jeux indisponible :', error)
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  } catch (error) {
    console.error('Relay — erreur de démarrage :', error)
    app.quit()
  }
})()

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault())
})
