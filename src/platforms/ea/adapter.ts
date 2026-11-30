import { absolutePath, asRecords, scanRegistryPlatform, slugId, textOf } from '../installs'
import type { InstallCandidate, InstallScanResult } from '../installs'

export interface EaRegistryEntry {
  /** Nom de la clé de registre (en général le nom du jeu). */
  key: string
  installFolder: string | null
}

/** Clés qui ne sont pas des jeux (le client lui-même, ses composants). */
const NOT_A_GAME = /^(ea desktop|ea app|ea core|ea games|electronic arts|origin|origin web helper|ea anticheat.*|ea (link|help).*)$/i

// L'EA app (ex-Origin) inscrit les jeux sous « EA Games\<jeu> » (valeur « Install Dir »), parfois sous « Electronic Arts\<jeu> ».
const REGISTRY_SCRIPT = String.raw`
$found = (Test-Path -LiteralPath (Join-Path $env:ProgramData 'EA Desktop')) -or (Test-Path -LiteralPath (Join-Path $env:ProgramData 'Origin'))
$entries = @()
$roots = @(
  'HKLM:\SOFTWARE\WOW6432Node\EA Games', 'HKLM:\SOFTWARE\EA Games',
  'HKLM:\SOFTWARE\WOW6432Node\Electronic Arts', 'HKLM:\SOFTWARE\Electronic Arts'
)
foreach ($root in $roots) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  $found = $true
  foreach ($key in Get-ChildItem -LiteralPath $root) {
    try {
      $p = Get-ItemProperty -LiteralPath $key.PSPath
      $dir = [string]$p.'Install Dir'
      if (-not $dir) { $dir = [string]$p.InstallDir }
      $entries += [pscustomobject]@{ Key = [string]$key.PSChildName; InstallFolder = $dir }
    } catch { }
  }
}
[pscustomobject]@{ Found = $found; Entries = $entries }
`

export function parseEaRegistry(items: unknown[]): { found: boolean; entries: EaRegistryEntry[] } {
  const root = asRecords(items[0])[0]
  if (!root) return { found: false, entries: [] }
  const entries: EaRegistryEntry[] = []
  for (const raw of asRecords(root.Entries)) {
    const key = textOf(raw.Key)
    if (key) entries.push({ key, installFolder: textOf(raw.InstallFolder) || null })
  }
  return { found: root.Found === true, entries }
}

export function eaCandidates(entries: EaRegistryEntry[]): InstallCandidate[] {
  const candidates: InstallCandidate[] = []
  for (const entry of entries) {
    if (NOT_A_GAME.test(entry.key) || !entry.installFolder) continue
    const installPath = absolutePath(entry.installFolder)
    const appId = slugId(entry.key)
    if (!installPath || !appId) continue
    candidates.push({ appId, title: entry.key, installPath })
  }
  return candidates
}

export function scanEaGames(): Promise<InstallScanResult> {
  return scanRegistryPlatform({ label: 'EA app', script: REGISTRY_SCRIPT, parse: parseEaRegistry, candidates: eaCandidates })
}
