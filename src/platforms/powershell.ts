import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function powershellPath(): string {
  return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * Exécute un script PowerShell et renvoie ce qu'il produit, converti en JSON (toujours sous forme de tableau).
 * Le script part en Base64 (-EncodedCommand) et le résultat revient en Base64 UTF-8 : pas de souci de guillemets,
 * ni de page de code de la console pour les chemins accentués. Toute erreur du script fait échouer l'appel.
 */
export async function runPowerShellJson(script: string, timeoutMs = 20_000): Promise<unknown[]> {
  if (process.platform !== 'win32') throw new Error('Cette détection n’est disponible que sous Windows.')
  const wrapped = [
    "$ErrorActionPreference = 'Stop'",
    `$items = @(& { ${script} })`,
    '$json = ConvertTo-Json -InputObject $items -Compress -Depth 5',
    '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))',
  ].join('\n')
  let stdout: string
  try {
    ;({ stdout } = await execFileAsync(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(wrapped, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
    ))
  } catch (error) {
    // Le message d'origine contient tout le script encodé : on ne garde que l'essentiel.
    const stderr = (error as { stderr?: unknown }).stderr
    const detail = typeof stderr === 'string' && stderr.trim()
      ? stderr.trim().split(/\r?\n/)[0]
      : (error as { killed?: boolean }).killed ? 'délai dépassé' : 'PowerShell a échoué'
    throw new Error(detail.slice(0, 200))
  }
  const value: unknown = JSON.parse(Buffer.from(stdout.trim(), 'base64').toString('utf8'))
  return Array.isArray(value) ? value : [value]
}
