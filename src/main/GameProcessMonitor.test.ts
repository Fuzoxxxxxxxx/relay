import { describe, expect, it } from 'vitest'
import type { OpenPlaySession, PlaySessionSource, PlaySessionUpdate } from './database'
import { GameProcessMonitor, type MonitoredGame, type SessionStore } from './GameProcessMonitor'
import type { ProcessInfo } from './processSnapshot'

const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const iso = (ms: number): string => new Date(ms).toISOString()

interface FakeSession {
  id: number
  gameId: string
  startedAt: string
  lastSeenAt: string
  durationSeconds: number
  endedAt: string | null
  source: PlaySessionSource
}

class FakeStore implements SessionStore {
  sessions: FakeSession[] = []
  launches: Array<{ gameId: string; at: string }> = []

  async listOpenSessions(): Promise<OpenPlaySession[]> {
    return this.sessions
      .filter((session) => session.endedAt === null)
      .map(({ id, gameId, startedAt, lastSeenAt }) => ({ id, gameId, startedAt, lastSeenAt }))
  }

  async startSession(gameId: string, startedAt: string, source: PlaySessionSource): Promise<number> {
    const id = this.sessions.length + 1
    this.sessions.push({ id, gameId, startedAt, lastSeenAt: startedAt, durationSeconds: 0, endedAt: null, source })
    return id
  }

  async saveSessions(updates: PlaySessionUpdate[]): Promise<void> {
    for (const update of updates) {
      const session = this.sessions.find((item) => item.id === update.id)
      if (!session) continue
      session.lastSeenAt = update.lastSeenAt
      session.durationSeconds = update.durationSeconds
      session.endedAt = update.ended ? update.lastSeenAt : null
    }
  }

  async recordLaunch(gameId: string, at: string): Promise<void> {
    this.launches.push({ gameId, at })
  }
}

let nextPid = 1000
function proc(path: string | null, options: Partial<ProcessInfo> = {}): ProcessInfo {
  const name = options.name ?? (path ? path.slice(path.lastIndexOf('\\') + 1) : 'unknown.exe')
  return { pid: nextPid++, ppid: 4, name, path, createdAt: null, ...options }
}

function harness(games: MonitoredGame[], store = new FakeStore(), extra: Partial<ConstructorParameters<typeof GameProcessMonitor>[0]> = {}) {
  let time = T0
  let processes: ProcessInfo[] = []
  let failing = false
  const monitor = new GameProcessMonitor({
    listProcesses: async () => {
      if (failing) throw new Error('PowerShell indisponible')
      return processes
    },
    loadGames: async () => games,
    store,
    now: () => time,
    systemRoot: 'C:\\Windows',
    log: () => undefined,
    ...extra,
  })
  const events: string[][] = []
  monitor.onChange((running) => events.push(running.map((game) => game.gameId)))
  return {
    monitor,
    store,
    events,
    fail: (value: boolean) => {
      failing = value
    },
    async step(ms: number, next?: ProcessInfo[]): Promise<void> {
      time += ms
      if (next !== undefined) processes = next
      await monitor.poll()
    },
    async init(): Promise<void> {
      await monitor.initialize()
    },
  }
}

const foo: MonitoredGame = {
  id: 'steam:1',
  platform: 'steam',
  externalId: '1',
  installPath: 'C:\\Games\\SteamLibrary\\steamapps\\common\\Foo',
  launchPath: null,
}
const fooExe = 'C:\\Games\\SteamLibrary\\steamapps\\common\\Foo\\Foo.exe'

describe('GameProcessMonitor', () => {
  it('reconnaît un jeu déjà ouvert sans recompter le lancement', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [proc(fooExe, { createdAt: T0 - 3_600_000 })])
    expect(h.monitor.getRunning()).toEqual([{ gameId: foo.id, startedAt: iso(T0 - 3_600_000) }])
    expect(h.store.sessions[0]?.source).toBe('adopted')
    expect(h.store.launches).toEqual([])
    expect(h.events).toEqual([[foo.id]])
  })

  it('détecte un lancement externe, le compte une fois, et clôt la session après le délai de grâce', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc(fooExe, { createdAt: T0 + 5_000 })])
    expect(h.monitor.getRunning()).toEqual([])
    await h.step(5_000)
    expect(h.monitor.getRunning()).toHaveLength(1)
    expect(h.store.sessions[0]).toMatchObject({ source: 'external', startedAt: iso(T0 + 5_000) })
    expect(h.store.launches).toEqual([{ gameId: foo.id, at: iso(T0 + 5_000) }])
    await h.step(5_000, [])
    await h.step(5_000)
    expect(h.monitor.getRunning()).toHaveLength(1)
    await h.step(5_000)
    expect(h.monitor.getRunning()).toEqual([])
    expect(h.store.sessions[0]).toMatchObject({ endedAt: iso(T0 + 10_000), durationSeconds: 5 })
    expect(h.store.launches).toHaveLength(1)
  })

  it('enregistre un lancement demandé par Relay à la détection, et refuse les doublons', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [])
    expect(h.monitor.beginLaunch(foo.id)).toBe(true)
    expect(h.monitor.commitLaunch(foo.id, true)).toBe(false)
    expect(h.monitor.beginLaunch(foo.id)).toBe(false)
    await h.step(5_000, [proc(fooExe, { createdAt: T0 + 4_000 })])
    expect(h.monitor.beginLaunch(foo.id)).toBe(false)
    await h.step(5_000)
    expect(h.store.sessions[0]?.source).toBe('relay')
    expect(h.store.launches).toHaveLength(1)
    expect(h.monitor.beginLaunch(foo.id)).toBe(false)
  })

  it('ne compte pas un lancement qui ne démarre jamais, et autorise une nouvelle tentative', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [])
    expect(h.monitor.beginLaunch(foo.id)).toBe(true)
    h.monitor.commitLaunch(foo.id, true)
    await h.step(5_000)
    expect(h.monitor.beginLaunch(foo.id)).toBe(false)
    await h.step(5_000)
    expect(h.monitor.beginLaunch(foo.id)).toBe(true)
    await h.step(100_000)
    expect(h.store.launches).toEqual([])
    expect(h.store.sessions).toEqual([])
  })

  it('libère le verrou quand le transfert au launcher échoue', async () => {
    const h = harness([foo])
    await h.init()
    expect(h.monitor.beginLaunch(foo.id)).toBe(true)
    h.monitor.abortLaunch(foo.id)
    expect(h.monitor.beginLaunch(foo.id)).toBe(true)
  })

  it('ne recompte pas un lancement déjà enregistré par l’appelant', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [])
    expect(h.monitor.beginLaunch(foo.id)).toBe(true)
    expect(h.monitor.commitLaunch(foo.id, false)).toBe(true)
    await h.step(5_000, [proc(fooExe, { createdAt: T0 + 4_000 })])
    await h.step(5_000)
    expect(h.store.sessions[0]?.source).toBe('relay')
    expect(h.store.launches).toEqual([])
  })

  it('ignore les processus éclairs et les utilitaires du dossier du jeu', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc(fooExe, { createdAt: T0 + 5_000 })])
    await h.step(5_000, [proc('C:\\Games\\SteamLibrary\\steamapps\\common\\Foo\\UnityCrashHandler64.exe')])
    await h.step(5_000)
    await h.step(5_000)
    expect(h.monitor.getRunning()).toEqual([])
    expect(h.store.launches).toEqual([])
  })

  it('regroupe launcher et exécutable du jeu en une seule session, même avec une relance', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [])
    const launcher = 'C:\\Games\\SteamLibrary\\steamapps\\common\\Foo\\Launcher.exe'
    const game = 'C:\\Games\\SteamLibrary\\steamapps\\common\\Foo\\bin\\Game.exe'
    await h.step(5_000, [proc(launcher, { createdAt: T0 + 5_000 })])
    await h.step(5_000)
    expect(h.monitor.getRunning()).toHaveLength(1)
    await h.step(5_000, [])
    await h.step(5_000)
    await h.step(5_000, [proc(game, { createdAt: T0 + 24_000 })])
    await h.step(5_000)
    expect(h.store.sessions).toHaveLength(1)
    expect(h.monitor.getRunning()).toHaveLength(1)
  })

  it('rattache un processus enfant hors du dossier, mais pas un processus système', async () => {
    const local: MonitoredGame = {
      id: 'local:foo',
      platform: 'local',
      externalId: 'foo',
      installPath: 'C:\\Games\\Foo\\bin',
      launchPath: 'C:\\Games\\Foo\\bin\\launcher.exe',
    }
    const h = harness([local])
    await h.init()
    await h.step(0, [])
    const launcher = proc(local.launchPath, { createdAt: T0 + 1_000 })
    const child = proc('C:\\Games\\Foo\\game.exe', { ppid: launcher.pid, createdAt: T0 + 2_000 })
    const shell = proc('C:\\Windows\\System32\\cmd.exe', { ppid: launcher.pid, createdAt: T0 + 2_000 })
    await h.step(5_000, [launcher, child, shell])
    await h.step(5_000)
    expect(h.monitor.getRunning()).toHaveLength(1)
    // Le launcher se ferme : l'enfant devenu orphelin garde la session ouverte.
    await h.step(5_000, [child, shell])
    await h.step(30_000)
    expect(h.monitor.getRunning()).toHaveLength(1)
    // Le jeu se ferme : seul le processus système reste, la session se termine.
    await h.step(5_000, [shell])
    await h.step(15_000)
    expect(h.monitor.getRunning()).toEqual([])
  })

  it('n’attribue pas un processus quand deux jeux locaux partagent le même dossier', async () => {
    const a: MonitoredGame = { id: 'local:a', platform: 'local', externalId: 'a', installPath: 'C:\\Games\\Pack', launchPath: 'C:\\Games\\Pack\\a.exe' }
    const b: MonitoredGame = { id: 'local:b', platform: 'local', externalId: 'b', installPath: 'C:\\Games\\Pack', launchPath: 'C:\\Games\\Pack\\b.exe' }
    const h = harness([a, b])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc('C:\\Games\\Pack\\other.exe', { createdAt: T0 }), proc('C:\\Games\\Pack\\b.exe', { createdAt: T0 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['local:b'])
  })

  it('préfère le jeu au dossier le plus précis quand un dossier en contient un autre', async () => {
    const container: MonitoredGame = { id: 'local:lib', platform: 'local', externalId: 'lib', installPath: 'C:\\Games\\Lib', launchPath: 'C:\\Games\\Lib\\lib.exe' }
    const inner: MonitoredGame = { id: 'steam:9', platform: 'steam', externalId: '9', installPath: 'C:\\Games\\Lib\\Inner', launchPath: null }
    const h = harness([container, inner])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc('C:\\Games\\Lib\\Inner\\inner.exe', { createdAt: T0 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['steam:9'])
  })

  it('Riot : seul le processus de jeu compte, pas le client', async () => {
    const lol: MonitoredGame = {
      id: 'riot:league_of_legends',
      platform: 'riot',
      externalId: 'league_of_legends',
      installPath: 'C:\\Riot Games\\League of Legends',
      launchPath: null,
    }
    const h = harness([lol])
    await h.init()
    await h.step(0, [])
    const client = proc('C:\\Riot Games\\League of Legends\\LeagueClient.exe', { createdAt: T0 - 600_000 })
    await h.step(5_000, [client])
    await h.step(5_000)
    expect(h.monitor.getRunning()).toEqual([])
    const game = proc('C:\\Riot Games\\League of Legends\\Game\\League of Legends.exe', { createdAt: T0 + 9_000 })
    await h.step(5_000, [client, game])
    await h.step(5_000)
    expect(h.monitor.getRunning()).toHaveLength(1)
  })

  it('reprend une session restée ouverte si le jeu tourne toujours, sinon la ferme au dernier relevé', async () => {
    const store = new FakeStore()
    store.sessions.push(
      { id: 1, gameId: foo.id, startedAt: iso(T0 - 600_000), lastSeenAt: iso(T0 - 5_000), durationSeconds: 0, endedAt: null, source: 'relay' },
      { id: 2, gameId: 'steam:2', startedAt: iso(T0 - 300_000), lastSeenAt: iso(T0 - 120_000), durationSeconds: 0, endedAt: null, source: 'relay' },
    )
    const other: MonitoredGame = { ...foo, id: 'steam:2', externalId: '2', installPath: 'C:\\Games\\SteamLibrary\\steamapps\\common\\Bar' }
    const h = harness([foo, other], store)
    await h.init()
    await h.step(0, [proc(fooExe, { createdAt: T0 - 600_000 })])
    expect(h.store.sessions).toHaveLength(2)
    expect(h.monitor.getRunning()).toEqual([{ gameId: foo.id, startedAt: iso(T0 - 600_000) }])
    expect(h.store.sessions[1]).toMatchObject({ endedAt: iso(T0 - 120_000), durationSeconds: 180 })
    expect(h.store.sessions[0]?.endedAt).toBeNull()
  })

  it('enregistre la progression chaque minute et conserve les sessions si le relevé échoue', async () => {
    const h = harness([foo])
    await h.init()
    await h.step(0, [proc(fooExe, { createdAt: T0 - 60_000 })])
    for (let index = 0; index < 12; index += 1) await h.step(5_000)
    expect(h.store.sessions[0]?.durationSeconds).toBeGreaterThanOrEqual(120)
    expect(h.store.sessions[0]?.endedAt).toBeNull()
    expect(h.monitor.isTracking()).toBe(true)
    h.fail(true)
    for (let index = 0; index < 3; index += 1) await h.step(5_000)
    expect(h.monitor.isTracking()).toBe(false)
    expect(h.monitor.getRunning()).toHaveLength(1)
    h.fail(false)
    await h.step(5_000)
    expect(h.monitor.isTracking()).toBe(true)
    expect(h.monitor.getRunning()).toHaveLength(1)
  })

  it('retrouve un jeu local par son nom quand le chemin du processus est inaccessible', async () => {
    const local: MonitoredGame = { id: 'local:foo', platform: 'local', externalId: 'foo', installPath: 'C:\\Games\\Foo', launchPath: 'C:\\Games\\Foo\\Foo.exe' }
    const h = harness([local])
    await h.init()
    await h.step(0, [proc(null, { name: 'Foo.exe', createdAt: T0 - 60_000 })])
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['local:foo'])
  })

  it('détecte un jeu Steam installé directement sous un dossier de lecteur (D:\\Foo)', async () => {
    const shallow: MonitoredGame = { id: 'steam:7', platform: 'steam', externalId: '7', installPath: 'D:\\Foo', launchPath: null }
    const h = harness([shallow])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc('D:\\Foo\\bin\\Foo.exe', { createdAt: T0 + 4_000 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['steam:7'])
  })

  it('garde la détection par dossier d’un jeu sans exécutable qui en contient un autre', async () => {
    const outer: MonitoredGame = { id: 'epic:outer', platform: 'epic', externalId: 'outer', installPath: 'C:\\Games\\Outer', launchPath: null }
    const inner: MonitoredGame = { id: 'epic:inner', platform: 'epic', externalId: 'inner', installPath: 'C:\\Games\\Outer\\Inner', launchPath: null }
    const h = harness([outer, inner])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc('C:\\Games\\Outer\\Outer.exe', { createdAt: T0 + 4_000 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['epic:outer'])
  })

  it('tranche un dossier partagé en faveur du jeu que Relay vient de lancer', async () => {
    const a: MonitoredGame = { id: 'epic:a', platform: 'epic', externalId: 'a', installPath: 'C:\\Games\\Shared', launchPath: null }
    const b: MonitoredGame = { id: 'epic:b', platform: 'epic', externalId: 'b', installPath: 'C:\\Games\\Shared', launchPath: null }
    const h = harness([a, b])
    await h.init()
    await h.step(0, [])
    expect(h.monitor.beginLaunch('epic:b')).toBe(true)
    h.monitor.commitLaunch('epic:b', true)
    await h.step(5_000, [proc('C:\\Games\\Shared\\Game.exe', { createdAt: T0 + 4_000 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['epic:b'])
    expect(h.store.launches).toHaveLength(1)
  })

  it('Riot : reconnaît le processus de jeu par son nom quand son chemin est masqué par l’anti-triche', async () => {
    const valorant: MonitoredGame = {
      id: 'riot:valorant',
      platform: 'riot',
      externalId: 'valorant',
      installPath: 'C:\\Riot Games\\VALORANT\\live',
      launchPath: null,
    }
    const h = harness([valorant])
    await h.init()
    await h.step(0, [])
    expect(h.monitor.beginLaunch(valorant.id)).toBe(true)
    h.monitor.commitLaunch(valorant.id, true)
    await h.step(5_000, [proc(null, { name: 'VALORANT-Win64-Shipping.exe', createdAt: T0 + 4_000 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['riot:valorant'])
    expect(h.store.launches).toHaveLength(1)
  })

  it('Epic : reconnaît par son nom un .exe du dossier quand le chemin du processus est masqué', async () => {
    const rocketLeague: MonitoredGame = {
      id: 'epic:Sugar',
      platform: 'epic',
      externalId: 'Sugar',
      installPath: 'C:\\Program Files\\Epic Games\\rocketleague',
      launchPath: 'C:\\Program Files\\Epic Games\\rocketleague\\Binaries\\Win64\\Launcher.exe',
    }
    const h = harness([rocketLeague], new FakeStore(), {
      listExecutableNames: async () => ['RocketLeague.exe', 'Launcher.exe', 'CrashReportClient.exe'],
    })
    await h.init()
    await h.step(0, [proc(null, { name: 'RocketLeague.exe', createdAt: T0 - 60_000 })])
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual(['epic:Sugar'])
  })

  it('n’attribue pas par son nom un .exe présent dans les dossiers de deux jeux', async () => {
    const a: MonitoredGame = { id: 'epic:a', platform: 'epic', externalId: 'a', installPath: 'C:\\Games\\A', launchPath: null }
    const b: MonitoredGame = { id: 'epic:b', platform: 'epic', externalId: 'b', installPath: 'C:\\Games\\B', launchPath: null }
    const h = harness([a, b], new FakeStore(), { listExecutableNames: async () => ['Game.exe'] })
    await h.init()
    await h.step(0, [proc(null, { name: 'Game.exe', createdAt: T0 - 60_000 })])
    expect(h.monitor.getRunning()).toEqual([])
  })

  it('Minecraft Launcher : suit aussi Minecraft Bedrock, dont le processus est dans un autre dossier', async () => {
    const launcher: MonitoredGame = {
      id: 'xbox:Microsoft.4297127D64EC6_8wekyb3d8bbwe',
      platform: 'xbox',
      externalId: 'Microsoft.4297127D64EC6_8wekyb3d8bbwe',
      installPath: 'C:\\Program Files\\WindowsApps\\Microsoft.4297127D64EC6_2.6.2.0_x64__8wekyb3d8bbwe',
      launchPath: null,
    }
    const h = harness([launcher])
    await h.init()
    await h.step(0, [])
    await h.step(5_000, [proc('C:\\Program Files\\WindowsApps\\Microsoft.MinecraftUWP_1.26.6501.0_x64__8wekyb3d8bbwe\\Minecraft.Windows.exe', { createdAt: T0 + 4_000 })])
    await h.step(5_000)
    expect(h.monitor.getRunning().map((game) => game.gameId)).toEqual([launcher.id])
  })
})
