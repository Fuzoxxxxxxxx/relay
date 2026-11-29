import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findEpicArtworkUrl,
  groupFortniteGames,
  inspectEpicManifest,
  parseEpicInstallationsJsonl,
  parseEpicManifest,
  scanEpicGames,
} from './adapter'

let temporaryDirectory = ''

afterEach(async () => {
  vi.unstubAllEnvs()
  if (temporaryDirectory) {
    await rm(temporaryDirectory, { recursive: true, force: true })
    temporaryDirectory = ''
  }
})

describe('Epic Games manifest parser', () => {
  it('parses a complete installed game manifest', () => {
    expect(parseEpicManifest(JSON.stringify({
      AppName: '963137e4c29d4c79a81323b8fab03a40',
      DisplayName: 'Among Us',
      InstallLocation: 'C:\\Program Files\\Epic Games\\AmongUs',
      LaunchExecutable: 'Among Us.exe',
      bIsIncompleteInstall: false,
      bIsApplication: true,
    }))).toEqual({
      appId: '963137e4c29d4c79a81323b8fab03a40',
      title: 'Among Us',
      installPath: 'C:\\Program Files\\Epic Games\\AmongUs',
      launchExecutable: 'C:\\Program Files\\Epic Games\\AmongUs\\Among Us.exe',
    })
  })

  it('ignores malformed, incomplete, non-game, and path-traversal manifests', () => {
    expect(parseEpicManifest('{invalid')).toBeNull()
    const base = {
      AppName: 'sample',
      DisplayName: 'Sample Game',
      InstallLocation: 'C:\\Games\\Sample',
      LaunchExecutable: 'Game.exe',
      bIsApplication: true,
    }
    expect(parseEpicManifest(JSON.stringify({ ...base, bIsIncompleteInstall: true }))).toBeNull()
    expect(parseEpicManifest(JSON.stringify({ ...base, bIsApplication: false }))).toBeNull()
    expect(parseEpicManifest(JSON.stringify({ ...base, LaunchExecutable: '..\\outside.exe' }))).toBeNull()
  })

  it('reads official cover and hero art from the Epic launcher catalog cache', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-epic-catalog-'))
    const cacheDirectory = path.join(temporaryDirectory, 'Epic', 'EpicGamesLauncher', 'Data', 'Catalog')
    await mkdir(cacheDirectory, { recursive: true })
    const products = [
      {
        title: 'Fortnite',
        releaseInfo: [{ appId: 'Fortnite' }],
        keyImages: [
          { type: 'DieselGameBoxTall', url: 'https://cdn1.epicgames.com/item/fn/fortnite-cover' },
          { type: 'DieselGameBox', url: 'https://cdn1.epicgames.com/item/fn/fortnite-hero' },
        ],
      },
      {
        title: 'Rocket League®',
        releaseInfo: [{ appId: 'Sugar' }],
        keyImages: [
          { type: 'DieselGameBoxTall', url: 'https://cdn1.epicgames.com/item/rocket/cover' },
          { type: 'DieselGameBox', url: 'https://cdn1.epicgames.com/item/rocket/hero' },
        ],
      },
    ]
    await writeFile(
      path.join(cacheDirectory, 'catcache.bin'),
      Buffer.from(JSON.stringify(products)).toString('base64'),
    )
    vi.stubEnv('ProgramData', temporaryDirectory)

    await expect(findEpicArtworkUrl('Fortnite', 'Fortnite', 'cover'))
      .resolves.toBe('https://cdn1.epicgames.com/item/fn/fortnite-cover')
    await expect(findEpicArtworkUrl('Sugar', 'Rocket League®', 'cover'))
      .resolves.toBe('https://cdn1.epicgames.com/item/rocket/cover')
    await expect(findEpicArtworkUrl('Sugar', 'Rocket League®', 'hero'))
      .resolves.toBe('https://cdn1.epicgames.com/item/rocket/hero')
  })
})

describe('Epic Games manifest diagnostics', () => {
  const absolute = (...parts: string[]) => path.resolve(path.sep, ...parts)
  const base = () => ({
    AppName: 'sample',
    DisplayName: 'Sample Game',
    InstallLocation: absolute('Games', 'Sample'),
    LaunchExecutable: 'Game.exe',
    bIsApplication: true,
  })

  it('explique pourquoi un manifeste de jeu est rejeté', () => {
    expect(inspectEpicManifest(JSON.stringify({ ...base(), LaunchExecutable: undefined })))
      .toMatchObject({ status: 'rejected', title: 'Sample Game', reason: 'exécutable de lancement absent du manifeste' })
    expect(inspectEpicManifest(JSON.stringify({ ...base(), LaunchExecutable: '../outside.exe' })))
      .toMatchObject({ status: 'rejected', reason: 'exécutable en dehors du dossier d’installation' })
    expect(inspectEpicManifest(JSON.stringify({ ...base(), bIsIncompleteInstall: true })))
      .toMatchObject({ status: 'rejected', code: 'incomplete' })
    expect(inspectEpicManifest('{invalid')).toMatchObject({ status: 'rejected', code: 'invalid-json' })
  })

  it('ne signale pas les DLC et composants qui ne sont pas des jeux', () => {
    expect(inspectEpicManifest(JSON.stringify({ ...base(), bIsApplication: false, LaunchExecutable: undefined })))
      .toEqual({ status: 'not-a-game' })
  })

  it('tolère un BOM UTF-8 en tête de manifeste', () => {
    expect(inspectEpicManifest(`\uFEFF${JSON.stringify(base())}`)).toMatchObject({ status: 'game' })
  })

  it('signale les jeux écartés au lieu de les ignorer en silence', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-epic-scan-'))
    const manifests = path.join(temporaryDirectory, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')
    await mkdir(manifests, { recursive: true })
    const okFolder = path.join(temporaryDirectory, 'Library', 'Ok')
    const noExeFolder = path.join(temporaryDirectory, 'Library', 'NoExe')
    await mkdir(okFolder, { recursive: true })
    await mkdir(noExeFolder, { recursive: true })
    await writeFile(path.join(okFolder, 'Game.exe'), '')
    const entry = (name: string, folder: string) => ({
      AppName: name,
      DisplayName: `Jeu ${name}`,
      InstallLocation: folder,
      LaunchExecutable: 'Game.exe',
      bIsApplication: true,
    })
    const item = (name: string, contents: string) => writeFile(path.join(manifests, `${name}.item`), contents)
    await item('ok', `\uFEFF${JSON.stringify(entry('ok', okFolder))}`)
    await item('noexe', JSON.stringify(entry('noexe', noExeFolder)))
    await item('gone', JSON.stringify(entry('gone', path.join(temporaryDirectory, 'Library', 'Gone'))))
    await item('updating', JSON.stringify({ ...entry('updating', okFolder), bIsIncompleteInstall: true }))
    await item('dlc', JSON.stringify({ ...entry('dlc', okFolder), bIsApplication: false }))
    vi.stubEnv('ProgramData', temporaryDirectory)
    // Isole le test de l'installation Epic réelle de la machine (dossier eglv2 absent).
    vi.stubEnv('LOCALAPPDATA', path.join(temporaryDirectory, 'LocalAppData'))

    const result = await scanEpicGames()

    expect(result.detected).toBe(true)
    expect(result.complete).toBe(false)
    expect(result.games.map((game) => game.appId)).toEqual(['ok'])
    expect(result.skipped).toHaveLength(3)
    expect(result.skipped).toEqual(expect.arrayContaining([
      { title: 'Jeu noexe', reason: expect.stringContaining('exécutable introuvable') },
      { title: 'Jeu gone', reason: expect.stringContaining('dossier d’installation introuvable') },
      { title: 'Jeu updating', reason: 'installation ou mise à jour en cours' },
    ]))
    expect(result.errors).toEqual([])
    expect(result.games[0]?.source).toBe('manifest')
  })
})

describe('Epic Games nouveau lanceur (com.epicgames.eglv2)', () => {
  const line = (record: Record<string, unknown>) => JSON.stringify(record)

  it('lit installations.jsonl réel : en-tête ignoré, BOM, CRLF, lignes illisibles, dernière ligne gagnante, suppression', () => {
    const contents = [
      `\uFEFF${line({ version: 1, writtenAt: '2026-11-25T11:29:43Z', entries: 4 })}`,
      line({ installationId: 'A1', complete: true, dir: 'C:\\Games\\Fortnite', platform: 'Windows', namespace: 'fn', artifactId: 'Fortnite', tags: ['', 'CosmeticPreInstall'], sidecar: { revision: 0 }, launchCommand: '', launchExecutable: 'FortniteGame/Bootstrap.exe' }),
      line({ installationId: 'B2', complete: true, dir: 'C:\\Games\\Fortnite', namespace: 'fn', artifactId: 'stw-id', tags: ['', 'GFP_SaveTheWorldRoot'], parentInstallationId: 'A1', launchExecutable: '' }),
      line({ installationId: 'C3', complete: false, dir: 'C:\\Games\\Old', artifactId: 'old', tags: [''] }),
      line({ installationId: 'C3', deleted: true, writtenAt: '2026-11-25T23:39:21Z' }),
      line({ installationId: 'A1', complete: false, dir: 'C:\\Games\\Fortnite', namespace: 'fn', artifactId: 'Fortnite', tags: [''], pendingVersion: '2', launchExecutable: 'FortniteGame/Bootstrap.exe' }),
      '{pas du json',
      '',
    ].join('\r\n')

    const result = parseEpicInstallationsJsonl(contents)

    expect(result.malformedLines).toBe(1)
    expect(result.entries.map((entry) => entry.appId)).toEqual(['Fortnite', 'stw-id'])
    expect(result.entries[0]).toMatchObject({
      installPath: 'C:\\Games\\Fortnite',
      namespace: 'fn',
      incomplete: true,
      launchExecutable: 'FortniteGame/Bootstrap.exe',
    })
    expect(result.entries[1]).toMatchObject({ parentInstallationId: 'A1', launchExecutable: null, tags: ['GFP_SaveTheWorldRoot'] })
  })

  it('fusionne les deux sources sans doublon et rattache les composants à leur jeu', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-epic-merge-'))
    const manifests = path.join(temporaryDirectory, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')
    const eglv2 = path.join(temporaryDirectory, 'LocalAppData', 'com.epicgames.eglv2')
    await mkdir(manifests, { recursive: true })
    await mkdir(eglv2, { recursive: true })
    const folder = async (name: string) => {
      const directory = path.join(temporaryDirectory, 'Library', name)
      await mkdir(directory, { recursive: true })
      await writeFile(path.join(directory, 'Game.exe'), '')
      return directory
    }
    const legacyFolder = await folder('Legacy')
    const sharedFolder = await folder('Shared')
    const fortniteFolder = await folder('Fortnite')
    const modernFolder = await folder('Modern')
    const item = (name: string, directory: string) => writeFile(path.join(manifests, `${name}.item`), JSON.stringify({
      AppName: name,
      DisplayName: `Jeu ${name}`,
      InstallLocation: directory,
      LaunchExecutable: 'Game.exe',
      bIsApplication: true,
    }))
    await item('legacy', legacyFolder)
    await item('shared', sharedFolder)
    await writeFile(path.join(eglv2, 'installations.jsonl'), [
      line({ version: 1, writtenAt: '2026-11-25T11:29:43Z', entries: 4 }),
      line({ installationId: 'i-shared', complete: true, dir: sharedFolder, namespace: 'ns-shared', artifactId: 'shared', tags: [''], launchCommand: '', launchExecutable: 'Game.exe' }),
      line({ installationId: 'i-fn', complete: true, dir: fortniteFolder, namespace: 'fn', artifactId: 'Fortnite', tags: [''], launchCommand: '', launchExecutable: 'Game.exe' }),
      line({ installationId: 'i-stw', complete: true, dir: fortniteFolder, namespace: 'fn', artifactId: 'SaveTheWorld', tags: ['', 'GFP_SaveTheWorldRoot'], parentInstallationId: 'i-fn', launchCommand: '', launchExecutable: '' }),
      line({ installationId: 'i-modern', complete: true, dir: modernFolder, namespace: 'ns-modern', artifactId: 'modern', tags: [''], launchCommand: '', launchExecutable: 'Game.exe' }),
    ].join('\n'))
    vi.stubEnv('ProgramData', temporaryDirectory)
    vi.stubEnv('LOCALAPPDATA', path.join(temporaryDirectory, 'LocalAppData'))

    const result = await scanEpicGames()

    expect(result.detected).toBe(true)
    expect(result.complete).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.games.map((game) => [game.appId, game.source])).toEqual([
      ['legacy', 'manifest'],
      ['shared', 'both'],
      ['Fortnite', 'eglv2'],
      ['modern', 'eglv2'],
    ])
    expect(result.games.find((game) => game.appId === 'shared')?.launchExecutable)
      .toBe(path.join(sharedFolder, 'Game.exe'))
    expect(result.games.find((game) => game.appId === 'Fortnite')).toMatchObject({
      namespace: 'fn',
      title: 'Fortnite',
      components: [
        { appId: 'SaveTheWorld', title: null, installPath: path.resolve(fortniteFolder), tags: ['GFP_SaveTheWorldRoot'] },
      ],
    })
    expect(result.games.find((game) => game.appId === 'shared')?.title).toBe('Jeu shared')
    expect(result.games.find((game) => game.appId === 'shared')?.namespace).toBe('ns-shared')
  })

  it('fonctionne avec eglv2 seul et signale une ligne illisible comme scan incomplet', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-epic-eglv2-'))
    const eglv2 = path.join(temporaryDirectory, 'LocalAppData', 'com.epicgames.eglv2')
    const gameFolder = path.join(temporaryDirectory, 'Library', 'Modern')
    await mkdir(eglv2, { recursive: true })
    await mkdir(gameFolder, { recursive: true })
    await writeFile(path.join(eglv2, 'installations.jsonl'), [
      line({ version: 1, writtenAt: '2026-11-25T11:29:43Z', entries: 1 }),
      line({ installationId: 'i-modern', complete: true, dir: gameFolder, namespace: 'ns-modern', artifactId: 'modern', tags: [''], launchCommand: '', launchExecutable: '' }),
      '{cassé',
    ].join('\n'))
    // Le titre n'est pas dans installations.jsonl : il vient du cache de catalogue du launcher.
    const catalogDirectory = path.join(temporaryDirectory, 'Epic', 'EpicGamesLauncher', 'Data', 'Catalog')
    await mkdir(catalogDirectory, { recursive: true })
    await writeFile(
      path.join(catalogDirectory, 'catcache.bin'),
      Buffer.from(JSON.stringify([{ title: 'Jeu Modern', releaseInfo: [{ appId: 'modern' }] }])).toString('base64'),
    )
    vi.stubEnv('ProgramData', temporaryDirectory)
    vi.stubEnv('LOCALAPPDATA', path.join(temporaryDirectory, 'LocalAppData'))

    const result = await scanEpicGames()

    expect(result.detected).toBe(true)
    expect(result.complete).toBe(false)
    expect(result.games.map((game) => game.appId)).toEqual(['modern'])
    expect(result.games[0]).toMatchObject({ title: 'Jeu Modern', namespace: 'ns-modern', source: 'eglv2', launchExecutable: null })
    expect(result.errors).toEqual([expect.stringContaining('1 ligne(s) illisible(s)')])
  })

  it('embellit le nom du dossier quand aucun titre officiel n’est connu et le signale comme déduit', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-epic-title-'))
    const eglv2 = path.join(temporaryDirectory, 'LocalAppData', 'com.epicgames.eglv2')
    await mkdir(eglv2, { recursive: true })
    const folders = ['AmongUs', 'Poppy_Playtime', 'FallGuys']
    for (const name of folders) await mkdir(path.join(temporaryDirectory, 'Library', name), { recursive: true })
    await writeFile(path.join(eglv2, 'installations.jsonl'), folders.map((name) => line({
      installationId: `i-${name}`,
      complete: true,
      dir: path.join(temporaryDirectory, 'Library', name),
      namespace: `ns-${name}`,
      artifactId: name,
      tags: [''],
      launchCommand: '',
      launchExecutable: '',
    })).join('\n'))
    vi.stubEnv('ProgramData', path.join(temporaryDirectory, 'absent'))
    vi.stubEnv('LOCALAPPDATA', path.join(temporaryDirectory, 'LocalAppData'))

    const result = await scanEpicGames()

    expect(result.games.map((game) => [game.title, game.titleIsGuess])).toEqual([
      ['Among Us', true],
      ['Poppy Playtime', true],
      ['Fall Guys', true],
    ])
  })
})

describe('Fortnite', () => {
  it('regroupe Fortnite et ses modes sous une seule fiche', () => {
    const root = {
      appId: 'Fortnite',
      title: 'Fortnite',
      installPath: 'C:\\Epic\\Fortnite',
      launchExecutable: null,
      components: [{ appId: 'Juno', title: null, installPath: null, tags: ['GFP_JunoRoot'] }],
    }
    const saveTheWorld = { appId: 'stw', title: 'Fortnite : Sauver le monde', installPath: 'C:\\Epic\\Fortnite', launchExecutable: null }
    const rocketLeague = { appId: 'Sugar', title: 'Rocket League', installPath: 'C:\\Epic\\RL', launchExecutable: null }

    const result = groupFortniteGames([root, saveTheWorld, rocketLeague])

    expect(result.games.map((game) => game.appId)).toEqual(['Fortnite', 'Sugar'])
    expect(result.grouped).toEqual(['stw'])
    expect(result.games[0]?.components?.map((component) => component.appId)).toEqual(['Juno', 'stw'])
    expect(groupFortniteGames([saveTheWorld])).toEqual({ games: [saveTheWorld], grouped: [] })
  })
})
