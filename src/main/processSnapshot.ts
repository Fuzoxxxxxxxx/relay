import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface ProcessInfo {
  pid: number
  ppid: number
  name: string
  /** Chemin complet de l'exécutable (null pour certains processus protégés ou élevés). */
  path: string | null
  /** Date de création du processus, en millisecondes Unix (null si inconnue). */
  createdAt: number | null
}

export type ProcessSource = () => Promise<ProcessInfo[]>

const SNAPSHOT_TIMEOUT_MS = 20_000
const SNAPSHOT_MAX_BUFFER = 32 * 1024 * 1024

// Le JSON est renvoyé en Base64 (UTF-8) : indépendant de la page de code de la console, les chemins accentués restent intacts.
const SNAPSHOT_SCRIPT = [
  "$json = Get-CimInstance -ClassName Win32_Process | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, @{ Name = 'Created'; Expression = { if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null } } } | ConvertTo-Json -Compress",
  '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))',
].join('; ')

function powershellPath(): string {
  return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** Transforme le JSON de Win32_Process en liste de processus (entrées invalides ignorées). */
export function parseProcessList(json: string): ProcessInfo[] {
  const text = json.trim()
  if (!text) return []
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('La liste des processus est illisible.')
  }
  const items = Array.isArray(value) ? value : [value]
  const processes: ProcessInfo[] = []
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const pid = record.ProcessId
    const ppid = record.ParentProcessId
    const name = record.Name
    if (typeof pid !== 'number' || !Number.isInteger(pid) || typeof name !== 'string' || !name) continue
    const executablePath = record.ExecutablePath
    const created = record.Created
    processes.push({
      pid,
      ppid: typeof ppid === 'number' && Number.isInteger(ppid) ? ppid : 0,
      name,
      path: typeof executablePath === 'string' && executablePath.trim() ? executablePath : null,
      createdAt: typeof created === 'number' && Number.isFinite(created) ? created : null,
    })
  }
  return processes
}

/**
 * Relevé instantané des processus en cours. Lève une erreur si le relevé est impossible ou vide :
 * le monitor ne doit jamais interpréter un échec comme « plus aucun jeu ne tourne ».
 */
export async function listProcesses(): Promise<ProcessInfo[]> {
  if (process.platform !== 'win32') throw new Error('Le suivi des processus n’est pris en charge que sous Windows.')
  const { stdout } = await execFileAsync(
    powershellPath(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SNAPSHOT_SCRIPT],
    { windowsHide: true, timeout: SNAPSHOT_TIMEOUT_MS, maxBuffer: SNAPSHOT_MAX_BUFFER },
  )
  const processes = parseProcessList(Buffer.from(stdout.trim(), 'base64').toString('utf8'))
  if (processes.length === 0) throw new Error('Le relevé des processus est vide.')
  return processes
}
