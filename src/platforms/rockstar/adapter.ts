import { access, stat } from 'node:fs/promises'
import path from 'node:path'
import { runPowerShellJson } from '../powershell'

export interface RockstarInstalledGame {
  /** Identifiant stable dérivé du nom de la clé de registre (ex. « grand-theft-auto-v »). */
  appId: string
  title: string
  installPath: string
  /** Programme qui démarre le jeu via le Rockstar Games Launcher (PlayGTAV.exe…), null s'il n'est pas reconnu. */
  launchExecutable: string | null
}

export interface RockstarScanResult {
  detected: boolean
  complete: boolean
  games: RockstarInstalledGame[]
  errors: string[]
}

export interface RockstarRegistryEntry {
  key: string
  installFolder: string | null
}

/** Clés du registre Rockstar qui ne sont pas des jeux (launcher, Social Club, composants). */
const NOT_A_GAME = /^(launcher|social ?club.*|rockstar games (launcher|social club)|redist.*|.*(redistributable|bug ?reporter).*)$/i

/** Noms propres des jeux dont la clé de registre est abrégée. Les autres gardent le nom de leur clé. */
const KNOWN_TITLES: Array<[RegExp, string]> = [
  [/^(gtav enhanced|grand theft auto v enhanced)$/i, 'Grand Theft Auto V Enhanced'],
  [/^(gtav|gta ?5|grand theft auto v)$/i, 'Grand Theft Auto V'],
  [/^(rdr2|red dead redemption 2)$/i, 'Red Dead Redemption 2'],
  [/^(gta ?iv|grand theft auto iv.*)$/i, 'Grand Theft Auto IV'],
  [/^(mp3|max payne 3)$/i, 'Max Payne 3'],
  [/^(la noire|l\.?a\.? noire)$/i, 'L.A. Noire'],
  [/^bully.*$/i, 'Bully: Scholarship Edition'],
]

/** Programmes de lancement connus, par ordre de préférence (ceux qui passent par le launcher d'abord). */
const LAUNCH_EXECUTABLES = [
  'PlayGTAV.exe',
  'PlayRDR2.exe',
  'LANoire.exe',
  'MaxPayne3.exe',
  'Bully.exe',
  'GTAIV.exe',
  'GTA5.exe',
  'RDR2.exe',
]

// Le Rockstar Games Launcher inscrit chaque jeu sous HKLM\SOFTWARE\WOW6432Node\Rockstar Games\<jeu> (valeur InstallFolder).
const REGISTRY_SCRIPT = String.raw`
$found = $false
$entries = @()
foreach ($root in @('HKLM:\SOFTWARE\WOW6432Node\Rockstar Games', 'HKLM:\SOFTWARE\Rockstar Games')) {
  if (Test-Path -LiteralPath $root) {
    $found = $true
    foreach ($key in Get-ChildItem -LiteralPath $root) {
      $properties = Get-ItemProperty -LiteralPath $key.PSPath
      $entries += [pscustomobject]@{ Key = [string]$key.PSChildName; InstallFolder = [string]$properties.InstallFolder }
    }
  }
}
[pscustomobject]@{ Found = $found; Entries = $entries }
`

export function parseRockstarRegistry(items: unknown[]): { found: boolean; entries: RockstarRegistryEntry[] } {
  const root = items[0]
  if (typeof root !== 'object' || root === null) return { found: false, entries: [] }
  const record = root as Record<string, unknown>
  const rawEntries: unknown[] = Array.isArray(record.Entries) ? record.Entries : record.Entries ? [record.Entries] : []
  const entries: RockstarRegistryEntry[] = []
  for (const raw of rawEntries) {
    if (typeof raw !== 'object' || raw === null) continue
    const { Key: key, InstallFolder: folder } = raw as Record<string, unknown>
    if (typeof key !== 'string' || !key.trim()) continue
    entries.push({ key: key.trim(), installFolder: typeof folder === 'string' && folder.trim() ? folder.trim() : null })
  }
  return { found: record.Found === true, entries }
}

export function rockstarGameId(key: string): string {
  return key.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

export function rockstarTitle(key: string): string {
  const cleaned = key.trim()
  return KNOWN_TITLES.find(([pattern]) => pattern.test(cleaned))?.[1] ?? cleaned
}

/** Entrées du registre qui ressemblent à un jeu installé : dossier absolu, identifiant valide, sans doublon. */
export function rockstarCandidates(entries: RockstarRegistryEntry[]): Array<{ appId: string; title: string; installPath: string }> {
  const seen = new Set<string>()
  const candidates: Array<{ appId: string; title: string; installPath: string }> = []
  for (const entry of entries) {
    if (NOT_A_GAME.test(entry.key) || !entry.installFolder || !path.isAbsolute(entry.installFolder)) continue
    const appId = rockstarGameId(entry.key)
    if (!appId || appId.length > 128 || seen.has(appId)) continue
    seen.add(appId)
    candidates.push({ appId, title: rockstarTitle(entry.key), installPath: path.resolve(entry.installFolder) })
  }
  return candidates
}

async function findLaunchExecutable(folder: string): Promise<string | null> {
  for (const name of LAUNCH_EXECUTABLES) {
    const candidate = path.join(folder, name)
    try {
      await access(candidate)
      return candidate
    } catch {
      // programme absent : on essaie le suivant
    }
  }
  return null
}

/** Vérifie sur disque que les dossiers existent (un jeu désinstallé laisse parfois sa clé) et repère le programme de lancement. */
export async function inspectRockstarInstalls(
  entries: RockstarRegistryEntry[],
): Promise<{ games: RockstarInstalledGame[]; errors: string[] }> {
  const games: RockstarInstalledGame[] = []
  const errors: string[] = []
  for (const candidate of rockstarCandidates(entries)) {
    try {
      if (!(await stat(candidate.installPath)).isDirectory()) continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      errors.push(`${candidate.title} : ${error instanceof Error ? error.message : 'vérification impossible.'}`)
      continue
    }
    games.push({ ...candidate, launchExecutable: await findLaunchExecutable(candidate.installPath) })
  }
  return { games, errors }
}

export async function scanRockstarGames(): Promise<RockstarScanResult> {
  let registry: ReturnType<typeof parseRockstarRegistry>
  try {
    registry = parseRockstarRegistry(await runPowerShellJson(REGISTRY_SCRIPT))
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'erreur inconnue'
    return { detected: true, complete: false, games: [], errors: [`Rockstar Games : le registre est illisible (${reason}).`] }
  }
  if (!registry.found) return { detected: false, complete: false, games: [], errors: [] }
  const { games, errors } = await inspectRockstarInstalls(registry.entries)
  return { detected: true, complete: errors.length === 0, games, errors }
}
