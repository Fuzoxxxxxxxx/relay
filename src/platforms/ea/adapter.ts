import { absolutePath, asRecords, scanRegistryPlatform, slugId, textOf } from '../installs'
import type { InstallCandidate, InstallScanResult } from '../installs'

export interface EaRegistryEntry {
  /** Nom du jeu : clé de registre, titre de installerdata.xml ou nom du dossier. */
  key: string
  installFolder: string | null
}

/** Clés qui ne sont pas des jeux (le client lui-même, ses composants). */
const NOT_A_GAME = /^(ea desktop|ea app|ea core|ea games|electronic arts|origin|origin web helper|ea anticheat.*|ea (link|help).*)$/i

// L'EA app (ex-Origin) n'inscrit pas toujours ses jeux dans le registre, selon la version du client et le dossier choisi.
// Deux sources sont donc lues :
//   1. le registre : « EA Games\<jeu> » et « Electronic Arts\<jeu> » (valeur « Install Dir ») ;
//   2. le disque : tout dossier qui contient « __Installer » (présent dans chaque jeu EA), quel que soit le nom de la
//      bibliothèque (« EA », « Jeux\EA »…), cherché jusqu'à 3 niveaux sous la racine de chaque disque fixe, plus le
//      dossier de téléchargement noté dans les réglages de l'EA app.
const REGISTRY_SCRIPT = String.raw`
$found = (Test-Path -LiteralPath (Join-Path $env:ProgramData 'EA Desktop')) -or (Test-Path -LiteralPath (Join-Path $env:ProgramData 'Origin'))
$entries = @()

# 1. Registre
$registryRoots = @(
  'HKLM:\SOFTWARE\WOW6432Node\EA Games', 'HKLM:\SOFTWARE\EA Games',
  'HKLM:\SOFTWARE\WOW6432Node\Electronic Arts', 'HKLM:\SOFTWARE\Electronic Arts'
)
foreach ($root in $registryRoots) {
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

# 2. Disque : un jeu EA contient toujours un dossier __Installer
$skip = '^(Windows|\$Recycle\.Bin|System Volume Information|ProgramData|Users|PerfLogs|Recovery|MSOCache|steamapps|node_modules|AppData|\.git)$'
$script:budget = 3000

function Get-EaGameFolders($path, $depth) {
  foreach ($dir in Get-ChildItem -LiteralPath $path -Directory -ErrorAction SilentlyContinue) {
    if ($script:budget -le 0) { return }
    if ($dir.Name -match $skip) { continue }
    $script:budget--
    if (Test-Path -LiteralPath (Join-Path $dir.FullName '__Installer')) { $dir.FullName; continue }
    if ($depth -gt 1) { Get-EaGameFolders $dir.FullName ($depth - 1) }
  }
}

$folders = New-Object System.Collections.Generic.List[string]
foreach ($drive in [System.IO.DriveInfo]::GetDrives()) {
  if ($drive.DriveType -ne 'Fixed' -or -not $drive.IsReady) { continue }
  foreach ($game in @(Get-EaGameFolders $drive.RootDirectory.FullName 3)) { $folders.Add($game) }
}
$settings = Join-Path $env:LOCALAPPDATA 'Electronic Arts\EA Desktop'
if (Test-Path -LiteralPath $settings) {
  foreach ($file in Get-ChildItem -LiteralPath $settings -Filter 'user_*.ini' -ErrorAction SilentlyContinue) {
    foreach ($line in Get-Content -LiteralPath $file.FullName -ErrorAction SilentlyContinue) {
      if ($line -match '^user\.downloadinplacedir=(.+)$') {
        $library = $Matches[1].Trim()
        if (Test-Path -LiteralPath $library) {
          foreach ($game in @(Get-EaGameFolders $library 1)) { $folders.Add($game) }
        }
      }
    }
  }
}
foreach ($folder in ($folders | Select-Object -Unique)) {
  $found = $true
  $title = ''
  $xml = Join-Path $folder '__Installer\installerdata.xml'
  if (Test-Path -LiteralPath $xml) {
    $match = [regex]::Match((Get-Content -Raw -LiteralPath $xml -ErrorAction SilentlyContinue), '<gameTitle[^>]*>([^<]+)</gameTitle>')
    if ($match.Success) { $title = $match.Groups[1].Value.Trim() }
  }
  if (-not $title) { $title = Split-Path -Leaf $folder }
  $entries += [pscustomobject]@{ Key = $title; InstallFolder = $folder }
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

/** Un même jeu peut venir du registre et du disque : le dossier d'installation sert de clé (le registre passe en premier). */
export function eaCandidates(entries: EaRegistryEntry[]): InstallCandidate[] {
  const candidates: InstallCandidate[] = []
  const seenFolders = new Set<string>()
  for (const entry of entries) {
    if (NOT_A_GAME.test(entry.key) || !entry.installFolder) continue
    const installPath = absolutePath(entry.installFolder)
    const appId = slugId(entry.key)
    if (!installPath || !appId) continue
    const folderKey = installPath.toLowerCase()
    if (seenFolders.has(folderKey)) continue
    seenFolders.add(folderKey)
    candidates.push({ appId, title: entry.key, installPath })
  }
  return candidates
}

export function scanEaGames(): Promise<InstallScanResult> {
  return scanRegistryPlatform({ label: 'EA app', script: REGISTRY_SCRIPT, parse: parseEaRegistry, candidates: eaCandidates })
}
