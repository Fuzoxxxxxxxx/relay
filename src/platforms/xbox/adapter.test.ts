import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseXboxPackages, resolveXboxAumid, resolveXboxGames, type XboxPackage } from './adapter'

vi.mock('../powershell', () => ({
  runPowerShellJson: vi.fn().mockResolvedValue([]),
}))

let temporaryDirectory = ''

afterEach(async () => {
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
  temporaryDirectory = ''
})

const FAMILY = 'Microsoft.624F8B84B80_8wekyb3d8bbwe'

describe('Xbox', () => {
  it('lit la sortie PowerShell, avec un seul paquet ou une liste', () => {
    expect(parseXboxPackages([])).toEqual({ gamingApp: false, packages: [] })
    const single = parseXboxPackages([{
      GamingApp: true,
      Packages: { Family: FAMILY, Name: 'Microsoft.624F8B84B80', Location: 'C:\\XboxGames\\Forza\\Content', Title: 'Forza Horizon 5', Apps: { Id: 'Game', Executable: 'GameLaunchHelper.exe' } },
    }])
    expect(single.gamingApp).toBe(true)
    expect(single.packages).toEqual([
      { family: FAMILY, name: 'Microsoft.624F8B84B80', location: 'C:\\XboxGames\\Forza\\Content', title: 'Forza Horizon 5', apps: [{ id: 'Game', executable: 'GameLaunchHelper.exe' }] },
    ])
    const list = parseXboxPackages([{ Packages: [{ Family: FAMILY, Location: 'C:\\a', Title: '', Apps: [] }, { Family: '', Location: 'C:\\b' }] }])
    expect(list.packages).toEqual([{ family: FAMILY, name: FAMILY, location: 'C:\\a', title: null, apps: [] }])
  })

  it('retrouve l\u2019ex\u00e9cutable r\u00e9el (hors GameLaunchHelper) et d\u00e9duit le nom du dossier XboxGames', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-xbox-'))
    const content = path.join(temporaryDirectory, 'XboxGames', 'Halo_Infinite', 'Content')
    await mkdir(content, { recursive: true })
    await writeFile(path.join(content, 'GameLaunchHelper.exe'), '')
    await writeFile(path.join(content, 'HaloInfinite.exe'), '')
    await writeFile(path.join(content, 'MicrosoftGame.Config'), '<Game><ExecutableList><Executable Name="HaloInfinite.exe" Id="Game"/></ExecutableList></Game>')
    const packages: XboxPackage[] = [
      { family: FAMILY, name: 'Microsoft.Halo', location: content, title: null, apps: [{ id: 'Game', executable: 'GameLaunchHelper.exe' }] },
      { family: 'Pas.Valide', name: 'x', location: content, title: 'x', apps: [] },
      { family: 'Autre.Jeu_8wekyb3d8bbwe', name: 'Autre', location: path.join(temporaryDirectory, 'absent'), title: 'Absent', apps: [] },
    ]

    const { games, errors } = await resolveXboxGames(packages)

    expect(errors).toEqual([])
    expect(games).toEqual([
      {
        appId: FAMILY,
        title: 'Halo Infinite',
        installPath: path.resolve(content),
        launchExecutable: path.join(content, 'HaloInfinite.exe'),
        titleIsGuess: true,
      },
    ])
  })

  it('garde le nom du menu D\u00e9marrer quand il existe', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-xbox-title-'))
    const content = path.join(temporaryDirectory, 'XboxGames', 'FH5', 'Content')
    await mkdir(content, { recursive: true })

    const { games } = await resolveXboxGames([{ family: FAMILY, name: 'x', location: content, title: 'Forza Horizon 5', apps: [] }])

    expect(games).toEqual([{ appId: FAMILY, title: 'Forza Horizon 5', installPath: path.resolve(content), launchExecutable: null }])
  })

  it('compose l\u2019identifiant de lancement depuis le manifeste, avec « Game » par d\u00e9faut', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-xbox-aumid-'))
    await writeFile(path.join(temporaryDirectory, 'AppxManifest.xml'), '<Package><Applications><Application Id="App" Executable="x.exe"/></Applications></Package>')

    await expect(resolveXboxAumid(FAMILY, temporaryDirectory)).resolves.toBe(`${FAMILY}!App`)
    await expect(resolveXboxAumid(FAMILY, path.join(temporaryDirectory, 'absent'))).resolves.toBe(`${FAMILY}!Game`)
    await expect(resolveXboxAumid(FAMILY, null)).resolves.toBe(`${FAMILY}!Game`)
    await expect(resolveXboxAumid('invalide', null)).rejects.toThrow('invalide')
  })

  it('propose le Minecraft Launcher plutôt que « Minecraft for Windows », sauf s’il est seul', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-xbox-minecraft-'))
    const launcherFolder = path.join(temporaryDirectory, 'WindowsApps', 'launcher')
    const bedrockFolder = path.join(temporaryDirectory, 'WindowsApps', 'bedrock')
    await mkdir(launcherFolder, { recursive: true })
    await mkdir(bedrockFolder, { recursive: true })
    const launcher: XboxPackage = { family: 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', name: 'Microsoft.4297127D64EC6', location: launcherFolder, title: null, apps: [] }
    const bedrock: XboxPackage = { family: 'Microsoft.MinecraftUWP_8wekyb3d8bbwe', name: 'MICROSOFT.MINECRAFTUWP', location: bedrockFolder, title: 'Minecraft for Windows', apps: [] }

    const both = await resolveXboxGames([bedrock, launcher])
    expect(both.games.map((game) => game.title)).toEqual(['Minecraft Launcher'])
    expect(both.excluded).toEqual([bedrock.family])

    const alone = await resolveXboxGames([bedrock])
    expect(alone.games.map((game) => game.title)).toEqual(['Minecraft for Windows'])
    expect(alone.excluded).toEqual([])
  })
})
