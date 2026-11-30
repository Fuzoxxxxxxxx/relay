import path from 'node:path'
import { absolutePath, asRecords, scanRegistryPlatform, textOf } from '../installs'
import type { InstallCandidate, InstallScanResult } from '../installs'

export interface UbisoftRegistryEntry {
  /** Identifiant d'installation Ubisoft Connect (nombre, nom de la clé). */
  id: string
  installFolder: string | null
}

// Ubisoft Connect inscrit chaque jeu installé sous HKLM\SOFTWARE\WOW6432Node\Ubisoft\Launcher\Installs\<id> (valeur InstallDir).
// Le registre ne donne pas le nom du jeu : on prend celui de son dossier d'installation.
const REGISTRY_SCRIPT = String.raw`
$found = $false
$entries = @()
foreach ($launcher in @('HKLM:\SOFTWARE\WOW6432Node\Ubisoft\Launcher', 'HKLM:\SOFTWARE\Ubisoft\Launcher')) {
  if (Test-Path -LiteralPath $launcher) { $found = $true }
  $installs = Join-Path $launcher 'Installs'
  if (-not (Test-Path -LiteralPath $installs)) { continue }
  foreach ($key in Get-ChildItem -LiteralPath $installs) {
    try {
      $p = Get-ItemProperty -LiteralPath $key.PSPath
      $entries += [pscustomobject]@{ Id = [string]$key.PSChildName; InstallFolder = [string]$p.InstallDir }
    } catch { }
  }
}
[pscustomobject]@{ Found = $found; Entries = $entries }
`

export function parseUbisoftRegistry(items: unknown[]): { found: boolean; entries: UbisoftRegistryEntry[] } {
  const root = asRecords(items[0])[0]
  if (!root) return { found: false, entries: [] }
  const entries: UbisoftRegistryEntry[] = []
  for (const raw of asRecords(root.Entries)) {
    const id = textOf(raw.Id)
    if (id) entries.push({ id, installFolder: textOf(raw.InstallFolder) || null })
  }
  return { found: root.Found === true, entries }
}

export function ubisoftCandidates(entries: UbisoftRegistryEntry[]): InstallCandidate[] {
  const candidates: InstallCandidate[] = []
  for (const entry of entries) {
    if (!/^\d{1,10}$/.test(entry.id) || !entry.installFolder) continue
    const installPath = absolutePath(entry.installFolder)
    const title = installPath ? path.basename(installPath) : ''
    if (!installPath || !title) continue
    candidates.push({ appId: entry.id, title, installPath })
  }
  return candidates
}

export function scanUbisoftGames(): Promise<InstallScanResult> {
  return scanRegistryPlatform({ label: 'Ubisoft Connect', script: REGISTRY_SCRIPT, parse: parseUbisoftRegistry, candidates: ubisoftCandidates })
}
