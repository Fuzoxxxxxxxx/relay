import path from 'node:path'
import { absolutePath, asRecords, scanRegistryPlatform, slugId, textOf } from '../installs'
import type { InstallCandidate, InstallScanResult } from '../installs'

export interface BattleNetRegistryEntry {
  key: string
  name: string
  installFolder: string | null
  /** Valeur DisplayIcon (souvent le programme du jeu, parfois suivie de « ,0 »). */
  icon: string | null
}

/** Applications Blizzard qui ne sont pas des jeux (le client Battle.net et son agent). */
const NOT_A_GAME = /^(battle\.net.*|blizzard (battle\.net|agent|launcher).*|agent|blizzard entertainment.*)$/i

// Battle.net n'a pas de registre dédié : chaque jeu Blizzard s'inscrit dans « Désinstaller un programme » (éditeur Blizzard Entertainment).
const REGISTRY_SCRIPT = String.raw`
$found = Test-Path -LiteralPath (Join-Path $env:ProgramData 'Battle.net')
$entries = @()
$roots = @(
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
)
foreach ($root in $roots) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  foreach ($key in Get-ChildItem -LiteralPath $root) {
    try {
      $p = Get-ItemProperty -LiteralPath $key.PSPath
      if ([string]$p.Publisher -ne 'Blizzard Entertainment') { continue }
      if ([string]$key.PSChildName -eq 'Battle.net') { $found = $true }
      $entries += [pscustomobject]@{
        Key = [string]$key.PSChildName
        Name = [string]$p.DisplayName
        InstallLocation = [string]$p.InstallLocation
        DisplayIcon = [string]$p.DisplayIcon
      }
    } catch { }
  }
}
if ($entries.Count -gt 0) { $found = $true }
[pscustomobject]@{ Found = $found; Entries = $entries }
`

export function parseBattleNetRegistry(items: unknown[]): { found: boolean; entries: BattleNetRegistryEntry[] } {
  const root = asRecords(items[0])[0]
  if (!root) return { found: false, entries: [] }
  const entries: BattleNetRegistryEntry[] = []
  for (const raw of asRecords(root.Entries)) {
    const key = textOf(raw.Key)
    if (!key) continue
    entries.push({
      key,
      name: textOf(raw.Name) || key,
      installFolder: textOf(raw.InstallLocation) || null,
      icon: textOf(raw.DisplayIcon) || null,
    })
  }
  return { found: root.Found === true, entries }
}

function iconExecutable(icon: string | null): string | null {
  if (!icon) return null
  const file = absolutePath(icon.replace(/,\s*-?\d+\s*$/, ''))
  return file && /\.exe$/i.test(file) ? file : null
}

export function battleNetCandidates(entries: BattleNetRegistryEntry[]): InstallCandidate[] {
  const candidates: InstallCandidate[] = []
  for (const entry of entries) {
    if (NOT_A_GAME.test(entry.key) || NOT_A_GAME.test(entry.name)) continue
    const executable = iconExecutable(entry.icon)
    const installPath = (entry.installFolder ? absolutePath(entry.installFolder) : null) ?? (executable ? path.dirname(executable) : null)
    const appId = slugId(entry.name) || slugId(entry.key)
    if (!installPath || !appId) continue
    candidates.push({ appId, title: entry.name, installPath, launchExecutable: executable })
  }
  return candidates
}

export function scanBattleNetGames(): Promise<InstallScanResult> {
  return scanRegistryPlatform({ label: 'Battle.net', script: REGISTRY_SCRIPT, parse: parseBattleNetRegistry, candidates: battleNetCandidates })
}
