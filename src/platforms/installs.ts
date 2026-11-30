import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { runPowerShellJson } from './powershell'

export interface InstalledGame {
  /** Identifiant stable propre à la plateforme (lettres, chiffres, « . », « _ » et « - »). */
  appId: string
  title: string
  installPath: string
  /** Programme qui démarre le jeu, null s'il n'a pas pu être déterminé. */
  launchExecutable: string | null
}

export interface InstallScanResult {
  detected: boolean
  complete: boolean
  games: InstalledGame[]
  errors: string[]
}

export interface InstallCandidate {
  appId: string
  title: string
  installPath: string
  /** Exécutable annoncé par la plateforme (vérifié : il doit exister et se trouver dans le dossier du jeu). */
  launchExecutable?: string | null
}

export const APP_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/

/** « Grand Theft Auto V » → « grand-theft-auto-v ». */
export function slugId(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** PowerShell renvoie un objet seul au lieu d'un tableau quand il n'y a qu'une entrée. */
export function asRecords(value: unknown): Array<Record<string, unknown>> {
  const list: unknown[] = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
  return list.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
}

/** Chemin Windows absolu et normalisé (accepte les « / » du registre), sinon null. */
export function absolutePath(value: string): string | null {
  const cleaned = value.trim().replace(/^"+|"+$/g, '').replace(/\//g, '\\')
  return cleaned && path.isAbsolute(cleaned) ? path.resolve(cleaned) : null
}

/** Vrai si `file` se trouve dans `folder` (ou dessous). */
export function isInside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

const NOT_THE_GAME = /(unins|uninstall|setup|crash|report|redist|dxsetup|dotnet|cleanup|touchup|activation|anticheat|beservice|helper|updater|installer|webhelper|eadesktop|origin|support|config)/i
const BIN_FOLDER = /^(bin|bin32|bin64|binaries|win32|win64|x64|x86|game|release|retail|_retail_|_classic_)$/i
const MAX_FOLDERS = 40

function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function executableScore(fileName: string, size: number, depth: number, title: string): number {
  const base = compact(fileName.replace(/\.exe$/i, ''))
  const wanted = compact(title)
  let score = Math.min(size / 1_000_000, 200) - depth * 20
  if (wanted && base === wanted) score += 500
  else if (wanted && base.length >= 4 && (wanted.includes(base) || base.includes(wanted))) score += 250
  if (/(win64|shipping)/i.test(fileName)) score += 30
  return score
}

/** Cherche le programme principal d'un jeu : dossier racine puis sous-dossiers « bin » (2 niveaux), meilleur score d'abord. */
export async function findMainExecutable(folder: string, title: string): Promise<string | null> {
  let best: { file: string; score: number } | null = null
  const queue: Array<{ directory: string; depth: number }> = [{ directory: folder, depth: 0 }]
  let visitedFolders = 0
  for (let next = queue.shift(); next !== undefined && visitedFolders < MAX_FOLDERS; next = queue.shift()) {
    visitedFolders += 1
    let entries
    try {
      entries = await readdir(next.directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = path.join(next.directory, entry.name)
      if (entry.isFile() && /\.exe$/i.test(entry.name) && !NOT_THE_GAME.test(entry.name)) {
        const size = await stat(file).then((info) => info.size, () => 0)
        const score = executableScore(entry.name, size, next.depth, title)
        if (!best || score > best.score) best = { file, score }
      } else if (entry.isDirectory() && next.depth < 2 && BIN_FOLDER.test(entry.name)) {
        queue.push({ directory: file, depth: next.depth + 1 })
      }
    }
  }
  return best?.file ?? null
}

async function existingFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** Vérifie sur disque les dossiers (une désinstallation laisse parfois sa clé de registre) et détermine le programme de lancement. */
export async function inspectInstalls(
  label: string,
  candidates: InstallCandidate[],
  options: { findExecutable?: boolean } = {},
): Promise<{ games: InstalledGame[]; errors: string[] }> {
  const games: InstalledGame[] = []
  const errors: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (!APP_ID_PATTERN.test(candidate.appId) || seen.has(candidate.appId)) continue
    seen.add(candidate.appId)
    try {
      if (!(await stat(candidate.installPath)).isDirectory()) continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      errors.push(`${label} — ${candidate.title} : ${error instanceof Error ? error.message : 'vérification impossible.'}`)
      continue
    }
    let launchExecutable: string | null = null
    const announced = candidate.launchExecutable ? absolutePath(candidate.launchExecutable) : null
    if (announced && isInside(candidate.installPath, announced) && await existingFile(announced)) launchExecutable = announced
    else if (options.findExecutable !== false) launchExecutable = await findMainExecutable(candidate.installPath, candidate.title)
    games.push({ appId: candidate.appId, title: candidate.title, installPath: candidate.installPath, launchExecutable })
  }
  return { games, errors }
}

/** Scan type : un script PowerShell lit le registre, `parse` met en forme sa sortie, `candidates` en tire les jeux à vérifier. */
export async function scanRegistryPlatform<Entry>(options: {
  label: string
  script: string
  parse: (items: unknown[]) => { found: boolean; entries: Entry[] }
  candidates: (entries: Entry[]) => InstallCandidate[]
  findExecutable?: boolean
}): Promise<InstallScanResult> {
  let registry: { found: boolean; entries: Entry[] }
  try {
    registry = options.parse(await runPowerShellJson(options.script))
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'erreur inconnue'
    return { detected: true, complete: false, games: [], errors: [`${options.label} : le registre est illisible (${reason}).`] }
  }
  if (!registry.found) return { detected: false, complete: false, games: [], errors: [] }
  const { games, errors } = await inspectInstalls(options.label, options.candidates(registry.entries), { findExecutable: options.findExecutable })
  return { detected: true, complete: errors.length === 0, games, errors }
}
