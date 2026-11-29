import { access, readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { prettifyFolderName } from '../titles'

/** Source qui a remonté le jeu : manifestes `.item` (ancien), `installations.jsonl` (eglv2) ou les deux. */
export type EpicDetectionSource = 'manifest' | 'eglv2' | 'both'

/** Composant rattaché à un jeu parent via `parentInstallationId` (ex. Save the World pour Fortnite). */
export interface EpicInstalledComponent {
  appId: string
  title: string | null
  installPath: string | null
  /** Tags non vides de l'installation (ex. GFP_SaveTheWorldRoot, GFP_JunoRoot pour Fortnite). */
  tags: string[]
}

export interface EpicInstalledGame {
  appId: string
  title: string
  installPath: string
  launchExecutable: string | null
  /** Namespace du catalogue Epic, connu via `installations.jsonl`. */
  namespace?: string
  /** Renseigné par `scanEpicGames` ; absent sur le résultat brut de `parseEpicManifest`. */
  source?: EpicDetectionSource
  /** Vrai si le titre est déduit du nom du dossier (aucune source officielle) : à remplacer dès qu'un meilleur nom est connu. */
  titleIsGuess?: boolean
  /** Composants rattachés, uniquement connus via `installations.jsonl`. */
  components?: EpicInstalledComponent[]
}

export interface EpicSkippedItem {
  title: string
  reason: string
}

export interface EpicScanResult {
  detected: boolean
  complete: boolean
  games: EpicInstalledGame[]
  errors: string[]
  /** Manifestes qui ressemblent à un jeu mais n'ont pas pu être importés, avec la raison. */
  skipped: EpicSkippedItem[]
  /** appId des fiches fusionnées dans un autre jeu (ex. « Fortnite : Sauver le monde » dans Fortnite) : à retirer de la bibliothèque. */
  grouped?: string[]
}

export type EpicManifestInspection =
  | { status: 'game'; game: EpicInstalledGame }
  /** DLC, outils, composants : jamais signalés. */
  | { status: 'not-a-game' }
  | { status: 'rejected'; title: string; reason: string; code: 'invalid-json' | 'incomplete' | 'invalid' }

export type EpicArtworkKind = 'cover' | 'hero' | 'icon'

interface EpicCatalogImage {
  type?: unknown
  url?: unknown
}

interface EpicCatalogRelease {
  appId?: unknown
}

interface EpicCatalogProduct {
  title?: unknown
  releaseInfo?: unknown
  keyImages?: unknown
}

interface EpicManifest {
  AppName?: unknown
  DisplayName?: unknown
  InstallLocation?: unknown
  LaunchExecutable?: unknown
  bIsIncompleteInstall?: unknown
  bIsApplication?: unknown
  bIsExecutable?: unknown
  TechnicalType?: unknown
  AppCategories?: unknown
}

let catalogCache: { modifiedAt: number; products: EpicCatalogProduct[] } | null = null

function normalizeTitle(value: string): string {
  return value.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[®™]/g, '')
    .toLocaleLowerCase('en')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

async function readEpicCatalog(): Promise<EpicCatalogProduct[]> {
  const filePath = path.join(
    process.env.ProgramData ?? 'C:\\ProgramData',
    'Epic',
    'EpicGamesLauncher',
    'Data',
    'Catalog',
    'catcache.bin',
  )
  let fileInfo
  try {
    fileInfo = await stat(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  if (!fileInfo.isFile() || fileInfo.size > 8 * 1024 * 1024) return []
  if (catalogCache?.modifiedAt === fileInfo.mtimeMs) return catalogCache.products

  const encoded = await readFile(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encoded.trim(), 'base64').toString('utf8'))
  } catch (error) {
    console.error('Impossible de lire le cache de catalogue Epic.', error)
    return []
  }
  if (!Array.isArray(parsed)) return []
  const products = parsed.filter((item): item is EpicCatalogProduct =>
    typeof item === 'object' && item !== null && !Array.isArray(item),
  )
  catalogCache = { modifiedAt: fileInfo.mtimeMs, products }
  return products
}

export async function findEpicArtworkUrl(
  appId: string,
  title: string,
  kind: EpicArtworkKind,
): Promise<string | null> {
  const products = await readEpicCatalog()
  const normalizedTitle = normalizeTitle(title)
  const product = products.find((item) => {
    const releases = Array.isArray(item.releaseInfo) ? item.releaseInfo as EpicCatalogRelease[] : []
    const matchesAppId = releases.some((release) => release.appId === appId)
    return matchesAppId || (typeof item.title === 'string' && normalizeTitle(item.title) === normalizedTitle)
  })
  if (!product || !Array.isArray(product.keyImages)) return null

  const images = product.keyImages.filter((image): image is EpicCatalogImage =>
    typeof image === 'object' && image !== null && !Array.isArray(image),
  )
  const preferredTypes = kind === 'cover'
    ? ['DieselGameBoxTall', 'OfferImageTall', 'Thumbnail', 'Featured']
    : kind === 'hero'
      ? ['DieselGameBox', 'OfferImageWide', 'featuredMedia', 'Featured']
      : ['AndroidIcon', 'Thumbnail', 'DieselGameBoxTall', 'Featured']
  for (const preferredType of preferredTypes) {
    const candidate = images.find((image) => image.type === preferredType && typeof image.url === 'string')
    if (typeof candidate?.url !== 'string') continue
    try {
      const url = new URL(candidate.url)
      if (url.protocol === 'https:' && url.hostname === 'cdn1.epicgames.com') return url.href
    } catch {
      continue
    }
  }
  return null
}

/** Analyse un manifeste Epic et explique pourquoi il est écarté. Tolère un BOM UTF-8 en tête de fichier. */
export function inspectEpicManifest(contents: string): EpicManifestInspection {
  let value: unknown
  try {
    value = JSON.parse(contents.replace(/^\uFEFF/, ''))
  } catch {
    return { status: 'rejected', title: 'Manifeste illisible', reason: 'JSON mal formé', code: 'invalid-json' }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { status: 'rejected', title: 'Manifeste illisible', reason: 'format inattendu', code: 'invalid' }
  }
  const manifest = value as EpicManifest
  const appId = manifest.AppName
  const title = manifest.DisplayName
  const installPath = manifest.InstallLocation
  const launchExecutable = manifest.LaunchExecutable
  const label = typeof title === 'string' && title.trim()
    ? title.trim().slice(0, 80)
    : typeof appId === 'string' ? appId.slice(0, 80) : 'Manifeste sans nom'
  const rejected = (reason: string, code: 'incomplete' | 'invalid' = 'invalid'): EpicManifestInspection =>
    ({ status: 'rejected', title: label, reason, code })

  if (manifest.bIsIncompleteInstall === true) return rejected('installation ou mise à jour en cours', 'incomplete')
  if (typeof appId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(appId)) return rejected('identifiant Epic invalide')
  if (typeof title !== 'string' || !title.trim() || title.length > 200) return rejected('nom du jeu manquant ou trop long')
  if (typeof installPath !== 'string' || !path.isAbsolute(installPath)) return rejected('dossier d’installation absent ou relatif')
  if (!manifest.bIsApplication && !manifest.bIsExecutable
    && !String(manifest.TechnicalType ?? '').toLowerCase().includes('games')
    && !(Array.isArray(manifest.AppCategories) && manifest.AppCategories.includes('games'))) return { status: 'not-a-game' }
  if (typeof launchExecutable !== 'string') return rejected('exécutable de lancement absent du manifeste')

  const resolvedInstallPath = path.resolve(installPath)
  let resolvedExecutable: string | null = null
  if (launchExecutable.trim()) {
    if (path.isAbsolute(launchExecutable)) return rejected('chemin d’exécutable absolu non pris en charge')
    resolvedExecutable = path.resolve(resolvedInstallPath, launchExecutable)
    if (!resolvedExecutable.toLowerCase().startsWith(`${resolvedInstallPath.toLowerCase()}${path.sep.toLowerCase()}`)) {
      return rejected('exécutable en dehors du dossier d’installation')
    }
  }

  return {
    status: 'game',
    game: {
      appId,
      title: title.trim(),
      installPath: resolvedInstallPath,
      launchExecutable: resolvedExecutable,
    },
  }
}

export function parseEpicManifest(contents: string): EpicInstalledGame | null {
  const inspection = inspectEpicManifest(contents)
  return inspection.status === 'game' ? inspection.game : null
}

async function manifestDirectory(): Promise<string | null> {
  const candidates = [
    path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'),
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'EpicGamesLauncher', 'Data', 'Manifests')
      : null,
  ].filter((candidate): candidate is string => Boolean(candidate))
  for (const candidate of candidates) {
    try {
      if ((await stat(candidate)).isDirectory()) return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return null
}

/** Namespace du catalogue Epic (CatalogNamespace) d'un jeu installé, lu dans son manifeste `.item`. */
async function readManifestNamespace(appId: string): Promise<string | null> {
  const directory = await manifestDirectory()
  if (!directory) return null
  let files: string[]
  try {
    files = await readdir(directory)
  } catch {
    return null
  }
  for (const file of files.filter((name) => /\.item$/i.test(name))) {
    try {
      const manifest = JSON.parse(await readFile(path.join(directory, file), 'utf8')) as Record<string, unknown>
      const namespace = manifest.CatalogNamespace
      if (manifest.AppName === appId && typeof namespace === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(namespace)) {
        return namespace
      }
    } catch {
      continue
    }
  }
  return null
}

/** Ancienne méthode : scan des manifestes `.item` (inchangée, hors vérification disque factorisée). */
async function scanManifestEpicGames(): Promise<EpicScanResult> {
  const directory = await manifestDirectory()
  if (!directory) return { detected: false, complete: false, games: [], errors: [], skipped: [] }

  let files: string[]
  try {
    files = await readdir(directory)
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Accès au dossier refusé.'
    return {
      detected: true,
      complete: false,
      games: [],
      errors: [`Les manifestes Epic sont illisibles : ${reason}`],
      skipped: [],
    }
  }

  const games: EpicInstalledGame[] = []
  const errors: string[] = []
  const skipped: EpicSkippedItem[] = []
  let complete = true
  for (const file of files.filter((name) => /\.item$/i.test(name))) {
    let contents: string
    try {
      contents = await readFile(path.join(directory, file), 'utf8')
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Lecture impossible.'
      errors.push(`Manifeste Epic illisible (${file}) : ${reason}`)
      continue
    }
    const inspection = inspectEpicManifest(contents)
    if (inspection.status === 'not-a-game') continue
    if (inspection.status === 'rejected') {
      if (inspection.code === 'invalid-json') {
        complete = false
        errors.push(`Manifeste Epic invalide (${file}) : le JSON est mal formé.`)
        continue
      }
      if (inspection.code === 'incomplete') complete = false
      skipped.push({ title: inspection.title, reason: inspection.reason })
      continue
    }
    const game = inspection.game
    const verification = await verifyEpicInstall(game)
    if (verification.status === 'ok') games.push({ ...game, source: 'manifest' })
    else if (verification.status === 'skipped') skipped.push({ title: game.title, reason: verification.reason })
    else errors.push(`Installation Epic non vérifiable (${game.title}) : ${verification.reason}`)
  }

  return { detected: true, complete: complete && errors.length === 0, games, errors, skipped }
}

type EpicInstallVerification =
  | { status: 'ok' }
  | { status: 'skipped'; reason: string }
  | { status: 'error'; reason: string }

/** Vérifie sur disque que le dossier d'installation (et l'exécutable) existent. Partagé par les deux sources. */
async function verifyEpicInstall(game: EpicInstalledGame): Promise<EpicInstallVerification> {
  try {
    const installInfo = await stat(game.installPath)
    if (!installInfo.isDirectory()) {
      return { status: 'skipped', reason: 'le dossier d’installation n’est pas un dossier' }
    }
    if (game.launchExecutable) {
      const executableExists = await access(game.launchExecutable).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      })
      if (!executableExists) {
        return { status: 'skipped', reason: `exécutable introuvable (${path.relative(game.installPath, game.launchExecutable)})` }
      }
    }
    return { status: 'ok' }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'skipped', reason: 'dossier d’installation introuvable (disque débranché ou jeu déplacé ?)' }
    }
    return { status: 'error', reason: errorMessage(error, 'Vérification impossible.') }
  }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

// ---------------------------------------------------------------------------
// Nouveau lanceur Epic : %LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl
// ---------------------------------------------------------------------------

const MAX_INSTALLATIONS_FILE_BYTES = 16 * 1024 * 1024
const NON_GAME_KIND = /dlc|addon|add-on|plugin|editor|engine/i

export interface EpicInstallationRecord {
  installationId: string | null
  appId: string
  title: string | null
  installPath: string | null
  launchExecutable: string | null
  parentInstallationId: string | null
  /** Type brut déclaré par le launcher (ex. DLC, addon), s'il existe. */
  kind: string | null
  namespace: string | null
  /** Tags non vides. */
  tags: string[]
  /** `complete: false` (installation ou mise à jour en cours) ou drapeau équivalent. */
  incomplete: boolean
  /** Renseigné lors de la résolution du titre : vrai si le titre vient du nom du dossier. */
  titleIsGuess?: boolean
}

export interface EpicInstallationsParseResult {
  entries: EpicInstallationRecord[]
  /** Lignes non vides qui ne sont pas un objet JSON exploitable. */
  malformedLines: number
}

/** Champs de la ligne (niveau racine uniquement : les objets imbriqués comme `sidecar` ou `dependencyConfig` sont ignorés), clés en minuscules. */
function flattenRecord(record: Record<string, unknown>): Map<string, unknown> {
  const fields = new Map<string, unknown>()
  for (const [key, value] of Object.entries(record)) fields.set(key.toLowerCase(), value)
  return fields
}

function readString(fields: Map<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = fields.get(key.toLowerCase())
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function readFlag(fields: Map<string, unknown>, ...keys: string[]): boolean {
  return keys.some((key) => fields.get(key.toLowerCase()) === true)
}

/**
 * Analyse `installations.jsonl` (un objet JSON par ligne). Tolère BOM, CRLF et lignes illisibles.
 * Plusieurs lignes pour la même installation : la dernière l'emporte ; une ligne `deleted` la retire.
 */
export function parseEpicInstallationsJsonl(contents: string): EpicInstallationsParseResult {
  const byKey = new Map<string, EpicInstallationRecord>()
  let malformedLines = 0
  for (const rawLine of contents.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      malformedLines += 1
      continue
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      malformedLines += 1
      continue
    }
    const fields = flattenRecord(value as Record<string, unknown>)
    const installationId = readString(fields, 'installationId', 'installationGuid', 'id')
    // `artifactId` = identifiant d'application Epic (l'ancien `AppName` des manifestes).
    const appId = readString(fields, 'artifactId', 'appName', 'appId') ?? installationId
    const key = installationId ?? appId
    if (!key) {
      // Première ligne du fichier ({ version, writtenAt, entries }) : un en-tête, pas une erreur.
      if (!fields.has('entries')) malformedLines += 1
      continue
    }
    if (readFlag(fields, 'deleted', 'isDeleted', 'uninstalled')) {
      byKey.delete(key)
      continue
    }
    if (!appId) {
      malformedLines += 1
      continue
    }
    byKey.set(key, {
      installationId,
      appId,
      title: readString(fields, 'displayName', 'title', 'name'),
      installPath: readString(fields, 'dir', 'installLocation', 'installPath', 'installDirectory'),
      launchExecutable: readString(fields, 'launchExecutable', 'executable', 'launchPath'),
      parentInstallationId: readString(fields, 'parentInstallationId'),
      kind: readString(fields, 'technicalType', 'itemType'),
      namespace: readString(fields, 'namespace'),
      tags: Array.isArray(fields.get('tags'))
        ? (fields.get('tags') as unknown[]).filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
        : [],
      incomplete: fields.get('complete') === false
        || readFlag(fields, 'bIsIncompleteInstall', 'isIncompleteInstall', 'incomplete'),
    })
  }
  return { entries: [...byKey.values()], malformedLines }
}

/** Même garde-fous que le scan des manifestes : exécutable relatif et contenu dans le dossier d'installation. */
function resolveInstallExecutable(
  installPath: string,
  executable: string | null,
): { executable: string | null } | { reason: string } {
  if (!executable) return { executable: null }
  if (path.isAbsolute(executable)) return { reason: 'chemin d’exécutable absolu non pris en charge' }
  const resolved = path.resolve(installPath, executable)
  if (!resolved.toLowerCase().startsWith(`${installPath.toLowerCase()}${path.sep.toLowerCase()}`)) {
    return { reason: 'exécutable en dehors du dossier d’installation' }
  }
  return { executable: resolved }
}

function buildEglv2Candidates(entries: EpicInstallationRecord[]): {
  games: EpicInstalledGame[]
  skipped: EpicSkippedItem[]
  incomplete: boolean
} {
  const componentsByParent = new Map<string, EpicInstalledComponent[]>()
  const roots: EpicInstallationRecord[] = []
  for (const entry of entries) {
    if (!entry.parentInstallationId) {
      roots.push(entry)
      continue
    }
    const components = componentsByParent.get(entry.parentInstallationId) ?? []
    components.push({
      appId: entry.appId,
      title: entry.title,
      installPath: entry.installPath && path.isAbsolute(entry.installPath) ? path.resolve(entry.installPath) : null,
      tags: entry.tags,
    })
    componentsByParent.set(entry.parentInstallationId, components)
  }

  const games: EpicInstalledGame[] = []
  const skipped: EpicSkippedItem[] = []
  let incomplete = false
  for (const entry of roots) {
    if (entry.kind && NON_GAME_KIND.test(entry.kind)) continue
    const label = (entry.title ?? entry.appId).slice(0, 80)
    const reject = (reason: string) => { skipped.push({ title: label, reason }) }
    if (entry.incomplete) {
      incomplete = true
      reject('installation ou mise à jour en cours')
      continue
    }
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(entry.appId)) { reject('identifiant Epic invalide'); continue }
    if (!entry.title || entry.title.length > 200) { reject('nom du jeu manquant ou trop long'); continue }
    if (!entry.installPath || !path.isAbsolute(entry.installPath)) {
      reject('dossier d’installation absent ou relatif')
      continue
    }
    const installPath = path.resolve(entry.installPath)
    const launch = resolveInstallExecutable(installPath, entry.launchExecutable)
    if ('reason' in launch) { reject(launch.reason); continue }
    const components = entry.installationId ? componentsByParent.get(entry.installationId) : undefined
    games.push({
      appId: entry.appId,
      title: entry.title,
      installPath,
      launchExecutable: launch.executable,
      ...(entry.namespace && /^[A-Za-z0-9._-]{1,128}$/.test(entry.namespace) ? { namespace: entry.namespace } : {}),
      source: 'eglv2',
      ...(components?.length ? { components } : {}),
      ...(entry.titleIsGuess ? { titleIsGuess: true } : {}),
    })
  }
  return { games, skipped, incomplete }
}

/** Cherche `installations.jsonl` à la racine de com.epicgames.eglv2, puis dans ses sous-dossiers directs. */
async function locateEpicInstallationsFile(): Promise<string | null> {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) return null
  const root = path.join(localAppData, 'com.epicgames.eglv2')
  const directories = [root]
  try {
    const children = await readdir(root, { withFileTypes: true })
    directories.push(...children.filter((child) => child.isDirectory()).map((child) => path.join(root, child.name)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  for (const directory of directories) {
    const candidate = path.join(directory, 'installations.jsonl')
    try {
      if ((await stat(candidate)).isFile()) return candidate
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return null
}

/** Titre officiel depuis le cache de catalogue du launcher (releaseInfo.appId === artifactId). */
async function findEpicCatalogTitle(appId: string): Promise<string | null> {
  try {
    const products = await readEpicCatalog()
    const product = products.find((item) =>
      Array.isArray(item.releaseInfo) && (item.releaseInfo as EpicCatalogRelease[]).some((release) => release.appId === appId))
    return typeof product?.title === 'string' && product.title.replace(/[®™]/g, '').trim() ? product.title.replace(/[®™]/g, '').trim() : null
  } catch {
    return null
  }
}

/** `installations.jsonl` ne contient pas de nom : catalogue du launcher, puis nom du dossier (embelli) pour un jeu racine. */
async function withResolvedTitles(entries: EpicInstallationRecord[]): Promise<EpicInstallationRecord[]> {
  const resolved: EpicInstallationRecord[] = []
  for (const entry of entries) {
    if (entry.title) {
      resolved.push(entry)
      continue
    }
    const catalogTitle = await findEpicCatalogTitle(entry.appId)
    if (catalogTitle) {
      resolved.push({ ...entry, title: catalogTitle })
      continue
    }
    const folderName = !entry.parentInstallationId && entry.installPath ? path.basename(entry.installPath) : ''
    resolved.push(folderName
      ? { ...entry, title: prettifyFolderName(folderName), titleIsGuess: true }
      : { ...entry, title: null })
  }
  return resolved
}

async function readEglv2Namespace(appId: string): Promise<string | null> {
  try {
    const filePath = await locateEpicInstallationsFile()
    if (!filePath) return null
    const info = await stat(filePath)
    if (info.size > MAX_INSTALLATIONS_FILE_BYTES) return null
    const { entries } = parseEpicInstallationsJsonl(await readFile(filePath, 'utf8'))
    const entry = entries.find((item) => item.appId === appId && !item.parentInstallationId)
      ?? entries.find((item) => item.appId === appId)
    return entry?.namespace && /^[A-Za-z0-9._-]{1,128}$/.test(entry.namespace) ? entry.namespace : null
  } catch {
    return null
  }
}

/** Namespace du catalogue Epic d'un jeu installé : manifeste `.item` d'abord, puis `installations.jsonl`. */
export async function readEpicNamespace(appId: string): Promise<string | null> {
  return (await readManifestNamespace(appId)) ?? (await readEglv2Namespace(appId))
}

async function scanEglv2EpicGames(): Promise<EpicScanResult> {
  const failure = (message: string): EpicScanResult =>
    ({ detected: true, complete: false, games: [], errors: [message], skipped: [] })

  let filePath: string | null
  try {
    filePath = await locateEpicInstallationsFile()
  } catch (error) {
    return failure(`Le dossier du lanceur Epic (eglv2) est illisible : ${errorMessage(error, 'Accès refusé.')}`)
  }
  if (!filePath) return { detected: false, complete: false, games: [], errors: [], skipped: [] }

  let contents: string
  try {
    const info = await stat(filePath)
    if (info.size > MAX_INSTALLATIONS_FILE_BYTES) return failure('installations.jsonl est anormalement volumineux : lecture ignorée.')
    contents = await readFile(filePath, 'utf8')
  } catch (error) {
    return failure(`installations.jsonl est illisible : ${errorMessage(error, 'Lecture impossible.')}`)
  }

  const parsed = parseEpicInstallationsJsonl(contents)
  const malformedLines = parsed.malformedLines
  const entries = await withResolvedTitles(parsed.entries)
  const candidates = buildEglv2Candidates(entries)
  const games: EpicInstalledGame[] = []
  const errors: string[] = []
  const skipped: EpicSkippedItem[] = [...candidates.skipped]
  if (malformedLines > 0) errors.push(`installations.jsonl contient ${malformedLines} ligne(s) illisible(s).`)
  for (const game of candidates.games) {
    const verification = await verifyEpicInstall(game)
    if (verification.status === 'ok') games.push(game)
    else if (verification.status === 'skipped') skipped.push({ title: game.title, reason: verification.reason })
    else errors.push(`Installation Epic non vérifiable (${game.title}) : ${verification.reason}`)
  }
  return { detected: true, complete: !candidates.incomplete && errors.length === 0, games, errors, skipped }
}

// ---------------------------------------------------------------------------
// Fusion des deux sources
// ---------------------------------------------------------------------------

function epicGameKeys(game: EpicInstalledGame): string[] {
  const keys = [`id:${game.appId.toLowerCase()}`]
  if (game.launchExecutable) keys.push(`exe:${game.launchExecutable.toLowerCase()}`)
  return keys
}

function mergeComponents(
  current: EpicInstalledComponent[] | undefined,
  incoming: EpicInstalledComponent[],
): EpicInstalledComponent[] {
  const merged = [...(current ?? [])]
  for (const component of incoming) {
    if (!merged.some((item) => item.appId.toLowerCase() === component.appId.toLowerCase())) merged.push(component)
  }
  return merged
}

/**
 * Fortnite et ses modes (Sauver le monde, LEGO Fortnite, Festival…) partagent une seule installation :
 * une seule fiche « Fortnite », les autres sont rattachées comme composants.
 */
export function groupFortniteGames(games: EpicInstalledGame[]): { games: EpicInstalledGame[]; grouped: string[] } {
  const root = games.find((game) => game.appId.toLowerCase() === 'fortnite')
  if (!root) return { games, grouped: [] }
  const grouped: string[] = []
  const kept = games.filter((game) => {
    if (game === root || !/fortnite/i.test(game.title)) return true
    root.components = mergeComponents(root.components, [
      { appId: game.appId, title: game.title, installPath: game.installPath, tags: [] },
    ])
    grouped.push(game.appId)
    return false
  })
  return { games: kept, grouped }
}

/**
 * Priorité aux manifestes `.item` (comportement historique) ; eglv2 complète (exécutable manquant, composants)
 * et ajoute les jeux que l'ancien système ne voit pas. Un jeu validé par une source n'est jamais « écarté ».
 */
function mergeEpicScans(manifest: EpicScanResult, eglv2: EpicScanResult): EpicScanResult {
  const sources = [manifest, eglv2].filter((result) => result.detected)
  if (sources.length === 0) return { detected: false, complete: false, games: [], errors: [], skipped: [] }

  const games: EpicInstalledGame[] = []
  for (const game of [...manifest.games, ...eglv2.games]) {
    const keys = epicGameKeys(game)
    const existing = games.find((candidate) => epicGameKeys(candidate).some((key) => keys.includes(key)))
    if (!existing) {
      games.push({ ...game })
      continue
    }
    existing.launchExecutable ??= game.launchExecutable
    if (game.namespace) existing.namespace ??= game.namespace
    existing.source = 'both'
    if (game.components?.length) existing.components = mergeComponents(existing.components, game.components)
  }

  const grouping = groupFortniteGames(games)
  const hasFortnite = grouping.games.some((game) => game.appId.toLowerCase() === 'fortnite')
  const detectedTitles = new Set(grouping.games.map((game) => game.title.toLowerCase()))
  const seenSkipped = new Set<string>()
  const skipped = [...manifest.skipped, ...eglv2.skipped].filter((item) => {
    if (detectedTitles.has(item.title.toLowerCase())) return false
    // Les modes de Fortnite (Sauver le monde…) font partie de la fiche Fortnite : pas de « non importé » séparé.
    if (hasFortnite && /fortnite/i.test(item.title)) return false
    const key = `${item.title.toLowerCase()}|${item.reason}`
    if (seenSkipped.has(key)) return false
    seenSkipped.add(key)
    return true
  })

  return {
    detected: true,
    complete: sources.every((result) => result.complete),
    games: grouping.games,
    errors: [...manifest.errors, ...eglv2.errors],
    skipped,
    grouped: grouping.grouped,
  }
}

export async function scanEpicGames(): Promise<EpicScanResult> {
  const [manifest, eglv2] = await Promise.all([
    scanManifestEpicGames().catch((error): EpicScanResult => ({
      detected: true,
      complete: false,
      games: [],
      errors: [`Les manifestes Epic sont illisibles : ${errorMessage(error, 'Accès au dossier refusé.')}`],
      skipped: [],
    })),
    scanEglv2EpicGames(),
  ])
  return mergeEpicScans(manifest, eglv2)
}
