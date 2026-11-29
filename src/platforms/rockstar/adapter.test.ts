import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  inspectRockstarInstalls,
  parseRockstarRegistry,
  rockstarCandidates,
  rockstarGameId,
  rockstarTitle,
} from './adapter'

let temporaryDirectory = ''

afterEach(async () => {
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
  temporaryDirectory = ''
})

describe('Rockstar Games', () => {
  it('lit la sortie PowerShell, avec une ou plusieurs entrées', () => {
    expect(parseRockstarRegistry([])).toEqual({ found: false, entries: [] })
    expect(parseRockstarRegistry([{ Found: true, Entries: { Key: 'Max Payne 3', InstallFolder: 'C:\\Games\\MP3' } }])).toEqual({
      found: true,
      entries: [{ key: 'Max Payne 3', installFolder: 'C:\\Games\\MP3' }],
    })
    expect(parseRockstarRegistry([{
      Found: true,
      Entries: [{ Key: 'Launcher', InstallFolder: '' }, { Key: '', InstallFolder: 'C:\\x' }, { Key: 'GTAV', InstallFolder: ' C:\\Games\\GTAV ' }],
    }]).entries).toEqual([
      { key: 'Launcher', installFolder: null },
      { key: 'GTAV', installFolder: 'C:\\Games\\GTAV' },
    ])
  })

  it('crée un identifiant stable et un nom propre', () => {
    expect(rockstarGameId('Grand Theft Auto V')).toBe('grand-theft-auto-v')
    expect(rockstarGameId('L.A. Noire')).toBe('l-a-noire')
    expect(rockstarTitle('GTAV')).toBe('Grand Theft Auto V')
    expect(rockstarTitle('GTAV Enhanced')).toBe('Grand Theft Auto V Enhanced')
    expect(rockstarTitle('RDR2')).toBe('Red Dead Redemption 2')
    expect(rockstarTitle('Un Jeu Inconnu')).toBe('Un Jeu Inconnu')
  })

  it('ignore le launcher, le Social Club, les clés sans dossier et les doublons', () => {
    const candidates = rockstarCandidates([
      { key: 'Launcher', installFolder: 'C:\\Program Files\\Rockstar Games\\Launcher' },
      { key: 'Rockstar Games Social Club', installFolder: 'C:\\Program Files\\Rockstar Games\\Social Club' },
      { key: 'Red Dead Redemption 2', installFolder: 'D:\\Rockstar\\RDR2' },
      { key: 'Red Dead Redemption 2', installFolder: 'D:\\Rockstar\\RDR2' },
      { key: 'Max Payne 3', installFolder: null },
      { key: 'Bully Scholarship Edition', installFolder: 'relatif\\Bully' },
    ])
    expect(candidates).toEqual([
      { appId: 'red-dead-redemption-2', title: 'Red Dead Redemption 2', installPath: path.resolve('D:\\Rockstar\\RDR2') },
    ])
  })

  it('vérifie les dossiers et choisit le programme qui passe par le launcher', async () => {
    temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'relay-rockstar-'))
    const gtaFolder = path.join(temporaryDirectory, 'Grand Theft Auto V')
    await mkdir(gtaFolder, { recursive: true })
    await writeFile(path.join(gtaFolder, 'GTA5.exe'), '')
    await writeFile(path.join(gtaFolder, 'PlayGTAV.exe'), '')

    const { games, errors } = await inspectRockstarInstalls([
      { key: 'Grand Theft Auto V', installFolder: gtaFolder },
      { key: 'Max Payne 3', installFolder: path.join(temporaryDirectory, 'absent') },
    ])

    expect(errors).toEqual([])
    expect(games).toEqual([
      {
        appId: 'grand-theft-auto-v',
        title: 'Grand Theft Auto V',
        installPath: gtaFolder,
        launchExecutable: path.join(gtaFolder, 'PlayGTAV.exe'),
      },
    ])
  })
})
