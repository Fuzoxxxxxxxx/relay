import { scanRegistryPlatform, absolutePath, asRecords, textOf } from '../installs'
import type { InstallCandidate, InstallScanResult } from '../installs'

export interface GogRegistryEntry {
  /** Identifiant GOG du produit (nombre). */
  id: string
  name: string
  installFolder: string | null
  executable: string | null
  /** Renseigné pour les extensions (DLC) : elles dépendent d'un jeu de base et ne sont pas listées. */
  dependsOn: string | null
}

// GOG Galaxy (comme les installeurs hors ligne) inscrit chaque jeu sous HKLM\SOFTWARE\WOW6432Node\GOG.com\Games\<id>.
const REGISTRY_SCRIPT = String.raw`
$found = $false
$entries = @()
foreach ($root in @('HKLM:\SOFTWARE\WOW6432Node\GOG.com', 'HKLM:\SOFTWARE\GOG.com')) {
  if (Test-Path -LiteralPath $root) { $found = $true }
  $games = Join-Path $root 'Games'
  if (-not (Test-Path -LiteralPath $games)) { continue }
  foreach ($key in Get-ChildItem -LiteralPath $games) {
    try {
      $p = Get-ItemProperty -LiteralPath $key.PSPath
      $entries += [pscustomobject]@{
        Id = [string]$p.gameID
        Name = [string]$p.gameName
        Path = [string]$p.path
        Exe = [string]$p.exe
        DependsOn = [string]$p.dependsOn
      }
    } catch { }
  }
}
[pscustomobject]@{ Found = $found; Entries = $entries }
`

export function parseGogRegistry(items: unknown[]): { found: boolean; entries: GogRegistryEntry[] } {
  const root = asRecords(items[0])[0]
  if (!root) return { found: false, entries: [] }
  const entries: GogRegistryEntry[] = []
  for (const raw of asRecords(root.Entries)) {
    entries.push({
      id: textOf(raw.Id),
      name: textOf(raw.Name),
      installFolder: textOf(raw.Path) || null,
      executable: textOf(raw.Exe) || null,
      dependsOn: textOf(raw.DependsOn) || null,
    })
  }
  return { found: root.Found === true, entries }
}

/** Jeux de base uniquement (les DLC sont ignorés), avec un identifiant numérique et un dossier absolu. */
export function gogCandidates(entries: GogRegistryEntry[]): InstallCandidate[] {
  const candidates: InstallCandidate[] = []
  for (const entry of entries) {
    if (!/^\d{1,20}$/.test(entry.id) || entry.dependsOn || !entry.installFolder) continue
    const installPath = absolutePath(entry.installFolder)
    if (!installPath) continue
    candidates.push({ appId: entry.id, title: entry.name || `GOG ${entry.id}`, installPath, launchExecutable: entry.executable })
  }
  return candidates
}

export function scanGogGames(): Promise<InstallScanResult> {
  return scanRegistryPlatform({ label: 'GOG', script: REGISTRY_SCRIPT, parse: parseGogRegistry, candidates: gogCandidates })
}
