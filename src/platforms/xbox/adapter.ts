import { spawn } from 'node:child_process'
import { access, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { runPowerShellJson } from '../powershell'
import { prettifyFolderName } from '../titles'

export interface XboxInstalledGame {
  /** PackageFamilyName du jeu (ex. « Microsoft.624F8B84B80_8wekyb3d8bbwe »). */
  appId: string
  title: string
  installPath: string
  /** Exécutable réel du jeu (hors GameLaunchHelper), null s'il n'est pas lisible. */
  launchExecutable: string | null
  /** Vrai si le titre est déduit du dossier faute de nom dans le menu Démarrer. */
  titleIsGuess?: boolean
}

export interface XboxScanResult {
  detected: boolean
  complete: boolean
  games: XboxInstalledGame[]
  errors: string[]
  /** Paquets volontairement non listés (ex. « Minecraft for Windows » quand le Minecraft Launcher est installé) : à retirer de la bibliothèque. */
  excluded: string[]
  /** Noms de tous les paquets reconnus comme jeux avant filtrage (diagnostic). */
  packages: string[]
}

export interface XboxPackage {
  family: string
  name: string
  location: string
  /** Nom affiché dans le menu Démarrer (Get-StartApps), s'il existe. */
  title: string | null
  apps: Array<{ id: string; executable: string | null }>
}

const FAMILY_NAME = /^[A-Za-z0-9.-]{1,64}_[a-z0-9]{13}$/
const APPLICATION_ID = /^[A-Za-z0-9._-]{1,64}$/
/** Programmes qui ne sont pas le jeu lui-même. */
const NOT_THE_GAME = /^(gamelaunchhelper|.*crash.*|.*redist.*|.*setup.*)\.exe$/i
/** Minecraft : on propose le Minecraft Launcher (Java et Bedrock) plutôt que « Minecraft for Windows » seul. */
const MINECRAFT_LAUNCHER_PACKAGE = 'Microsoft.4297127D64EC6'
const MINECRAFT_BEDROCK_PACKAGE = 'Microsoft.MinecraftUWP'

// Jeux Xbox / Microsoft Store : paquets Appx installés dans X:\XboxGames ou contenant un MicrosoftGame.Config.
// Les noms viennent du menu Démarrer (Get-StartApps), clés « PackageFamilyName!ApplicationId ».
const PACKAGES_SCRIPT = String.raw`
$names = @{}
try { foreach ($app in Get-StartApps) { $names[[string]$app.AppID] = [string]$app.Name } } catch { }
$gamingApp = $null -ne (Get-AppxPackage -Name 'Microsoft.GamingApp' -ErrorAction SilentlyContinue)
$alwaysGames = @('Microsoft.4297127D64EC6')
$packages = @()
foreach ($pkg in Get-AppxPackage) {
  if ($pkg.IsFramework -or $pkg.IsResourcePackage -or -not $pkg.InstallLocation) { continue }
  $location = [string]$pkg.InstallLocation
  $isGame = ($alwaysGames -contains $pkg.Name) -or ($location -match '\\XboxGames\\') -or (Test-Path -LiteralPath (Join-Path $location 'MicrosoftGame.Config'))
  # Jeux du Microsoft Store dans WindowsApps (dossier protégé, sans MicrosoftGame.Config) : reconnus à l'API Xbox Live de leur manifeste.
  $manifest = $null
  if ($isGame -or ($pkg.SignatureKind -eq 'Store' -and $pkg.Name -notmatch '^(Microsoft\.(Xbox|Gaming)|Windows\.)')) {
    try { $manifest = Get-AppxPackageManifest -Package $pkg -ErrorAction Stop } catch { }
  }
  if (-not $isGame -and $manifest -and $manifest.OuterXml -match 'Microsoft\.Xbox\.Services|EraAdapter\.Windows\.Xbox|XboxLive|Microsoft\.GamingServices') { $isGame = $true }
  if (-not $isGame) { continue }
  $apps = @()
  $title = $null
  try {
    if (-not $manifest) { $manifest = [xml](Get-Content -LiteralPath (Join-Path $location 'AppxManifest.xml') -Raw -ErrorAction Stop) }
    foreach ($application in @($manifest.Package.Applications.Application)) {
      $apps += [pscustomobject]@{ Id = [string]$application.Id; Executable = [string]$application.Executable }
      $key = [string]$pkg.PackageFamilyName + '!' + [string]$application.Id
      if (-not $title -and $names.ContainsKey($key)) { $title = $names[$key] }
    }
  } catch { }
  $packages += [pscustomobject]@{ Family = [string]$pkg.PackageFamilyName; Name = [string]$pkg.Name; Location = $location; Title = $title; Apps = $apps }
}
[pscustomobject]@{ GamingApp = $gamingApp; Packages = $packages }
`

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function parseXboxPackages(items: unknown[]): { gamingApp: boolean; packages: XboxPackage[] } {
  const root = items[0]
  if (typeof root !== 'object' || root === null) return { gamingApp: false, packages: [] }
  const record = root as Record<string, unknown>
  const packages: XboxPackage[] = []
  for (const raw of toArray(record.Packages)) {
    if (typeof raw !== 'object' || raw === null) continue
    const item = raw as Record<string, unknown>
    const family = text(item.Family)
    const location = text(item.Location)
    if (!family || !location) continue
    const apps: XboxPackage['apps'] = []
    for (const rawApp of toArray(item.Apps)) {
      if (typeof rawApp !== 'object' || rawApp === null) continue
      const app = rawApp as Record<string, unknown>
      const id = text(app.Id)
      if (id) apps.push({ id, executable: text(app.Executable) })
    }
    packages.push({ family, name: text(item.Name) ?? family, location, title: text(item.Title), apps })
  }
  return { gamingApp: record.GamingApp === true, packages }
}

function isInside(folder: string, candidate: string): boolean {
  return candidate.toLowerCase().startsWith(`${folder.toLowerCase()}${path.sep}`)
}

async function existingExecutable(installPath: string, relative: string): Promise<string | null> {
  if (path.isAbsolute(relative) || NOT_THE_GAME.test(path.basename(relative))) return null
  const candidate = path.resolve(installPath, relative)
  if (!isInside(installPath, candidate)) return null
  try {
    await access(candidate)
    return candidate
  } catch {
    return null
  }
}

/** L'exécutable du manifeste est souvent GameLaunchHelper.exe : le vrai programme est dans MicrosoftGame.Config. */
async function findGameExecutable(installPath: string, pkg: XboxPackage): Promise<string | null> {
  try {
    const config = await readFile(path.join(installPath, 'MicrosoftGame.Config'), 'utf8')
    for (const match of config.matchAll(/<Executable\b[^>]*\bName="([^"]+)"/gi)) {
      const found = await existingExecutable(installPath, match[1])
      if (found) return found
    }
  } catch {
    // MicrosoftGame.Config absent ou illisible : on essaie le manifeste
  }
  for (const app of pkg.apps) {
    if (!app.executable) continue
    const found = await existingExecutable(installPath, app.executable)
    if (found) return found
  }
  return null
}

function isPackage(pkg: XboxPackage, name: string): boolean {
  // Windows renvoie parfois le nom en majuscules (MICROSOFT.MINECRAFTUWP).
  return pkg.name.toLowerCase() === name.toLowerCase()
}

function titleFromPackage(installPath: string, pkg: XboxPackage): string {
  if (isPackage(pkg, MINECRAFT_LAUNCHER_PACKAGE)) return 'Minecraft Launcher'
  const xboxFolder = /\\XboxGames\\([^\\]+)(?:\\|$)/i.exec(installPath)?.[1]
  return prettifyFolderName(xboxFolder ?? pkg.name.replace(/^Microsoft\./i, ''))
}

/** « HelloNeighbor » (nom du menu Démarrer sans espace) → « Hello Neighbor ». */
function spaceCamelCase(title: string): string {
  return /\s/.test(title) ? title : title.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
}

/** Vérifie les dossiers sur disque (un paquet peut rester listé après un déplacement) et repère l'exécutable du jeu. */
export async function resolveXboxGames(
  packages: XboxPackage[],
): Promise<{ games: XboxInstalledGame[]; errors: string[]; excluded: string[] }> {
  const games: XboxInstalledGame[] = []
  const errors: string[] = []
  const excluded: string[] = []
  const seen = new Set<string>()
  // Avec le Minecraft Launcher installé, « Minecraft for Windows » n'est pas listé séparément : le launcher le lance.
  const hasMinecraftLauncher = packages.some((pkg) => isPackage(pkg, MINECRAFT_LAUNCHER_PACKAGE))
  for (const pkg of packages) {
    if (hasMinecraftLauncher && isPackage(pkg, MINECRAFT_BEDROCK_PACKAGE)) {
      excluded.push(pkg.family)
      continue
    }
    if (!FAMILY_NAME.test(pkg.family) || !path.isAbsolute(pkg.location) || seen.has(pkg.family)) continue
    let readable = true
    try {
      if (!(await stat(pkg.location)).isDirectory()) continue
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') continue
      // Dossiers WindowsApps protégés : le jeu reste lançable, seul son exécutable n'est pas lisible.
      if (code !== 'EACCES' && code !== 'EPERM') {
        errors.push(`${pkg.title ?? pkg.name} : ${error instanceof Error ? error.message : 'vérification impossible.'}`)
        continue
      }
      readable = false
    }
    seen.add(pkg.family)
    const installPath = path.resolve(pkg.location)
    games.push({
      appId: pkg.family,
      title: pkg.title ? spaceCamelCase(pkg.title) : titleFromPackage(installPath, pkg),
      installPath,
      launchExecutable: readable ? await findGameExecutable(installPath, pkg) : null,
      ...(pkg.title ? {} : { titleIsGuess: true }),
    })
  }
  return { games, errors, excluded }
}

export async function scanXboxGames(): Promise<XboxScanResult> {
  let parsed: ReturnType<typeof parseXboxPackages>
  try {
    parsed = parseXboxPackages(await runPowerShellJson(PACKAGES_SCRIPT, 60_000))
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'erreur inconnue'
    return { detected: true, complete: false, games: [], errors: [`Xbox : les applications installées sont illisibles (${reason}).`], excluded: [], packages: [] }
  }
  const { games, errors, excluded } = await resolveXboxGames(parsed.packages)
  return {
    detected: parsed.gamingApp || games.length > 0,
    complete: errors.length === 0,
    games,
    errors,
    excluded,
    packages: parsed.packages.map((pkg) => pkg.name),
  }
}

/** Identifiant de lancement « PackageFamilyName!ApplicationId » : l'Application Id vient du manifeste (« Game » par défaut). */
export async function resolveXboxAumid(family: string, installPath: string | null): Promise<string> {
  if (!FAMILY_NAME.test(family)) throw new Error('Identifiant Xbox invalide.')
  let applicationId: string | null = null
  if (installPath) {
    try {
      const manifest = await readFile(path.join(installPath, 'AppxManifest.xml'), 'utf8')
      const found = /<Application\b[^>]*\bId="([^"]+)"/i.exec(manifest)?.[1]
      if (found && APPLICATION_ID.test(found)) applicationId = found
    } catch {
      // manifeste illisible (WindowsApps est protégé) : on interroge Windows
    }
  }
  if (!applicationId) {
    try {
      const result = await runPowerShellJson(
        `$pkg = Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq '${family}' } | Select-Object -First 1\n`
        + 'if ($pkg) { $m = Get-AppxPackageManifest -Package $pkg; [pscustomobject]@{ Id = [string]@($m.Package.Applications.Application)[0].Id } }',
        15_000,
      )
      const found = text((result[0] as Record<string, unknown> | undefined)?.Id)
      if (found && APPLICATION_ID.test(found)) applicationId = found
    } catch {
      // identifiant par défaut ci-dessous
    }
  }
  return `${family}!${applicationId ?? 'Game'}`
}

/** Lance le jeu par son identifiant d'application (même méthode que le menu Démarrer). */
export async function launchXboxGame(family: string, installPath: string | null): Promise<void> {
  const aumid = await resolveXboxAumid(family, installPath)
  const explorer = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe')
  await new Promise<void>((resolve, reject) => {
    const child = spawn(explorer, [`shell:AppsFolder\\${aumid}`], { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
