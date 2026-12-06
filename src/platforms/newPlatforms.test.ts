import { describe, expect, it } from 'vitest'
import { battleNetCandidates, parseBattleNetRegistry } from './battlenet/adapter'
import { eaCandidates, parseEaRegistry } from './ea/adapter'
import { gogCandidates, parseGogRegistry } from './gog/adapter'
import { slugId } from './installs'
import { parseUbisoftRegistry, ubisoftCandidates } from './ubisoft/adapter'

describe('GOG', () => {
  it('lit le registre (une ou plusieurs entrées) et ignore les DLC', () => {
    const parsed = parseGogRegistry([{
      Found: true,
      Entries: [
        { Id: '1207658924', Name: 'The Witcher 3', Path: 'C:\\GOG Games\\Witcher 3', Exe: 'C:\\GOG Games\\Witcher 3\\bin\\x64\\witcher3.exe', DependsOn: '' },
        { Id: '1207664643', Name: 'Blood and Wine', Path: 'C:\\GOG Games\\Witcher 3', Exe: '', DependsOn: '1207658924' },
        { Id: 'abc', Name: 'Pas un jeu', Path: 'C:\\x', Exe: '', DependsOn: '' },
      ],
    }])
    expect(parsed.found).toBe(true)
    expect(gogCandidates(parsed.entries)).toEqual([{
      appId: '1207658924',
      title: 'The Witcher 3',
      installPath: 'C:\\GOG Games\\Witcher 3',
      launchExecutable: 'C:\\GOG Games\\Witcher 3\\bin\\x64\\witcher3.exe',
    }])
  })

  it('renvoie « non détecté » sans sortie', () => {
    expect(parseGogRegistry([])).toEqual({ found: false, entries: [] })
  })
})

describe('EA app', () => {
  it('ignore le client et garde les jeux avec leur dossier', () => {
    const parsed = parseEaRegistry([{
      Found: true,
      Entries: [
        { Key: 'EA Desktop', InstallFolder: 'C:\\Program Files\\Electronic Arts\\EA Desktop' },
        { Key: 'Battlefield 4', InstallFolder: 'C:\\Program Files (x86)\\Origin Games\\Battlefield 4\\' },
        { Key: 'Sans dossier', InstallFolder: '' },
      ],
    }])
    expect(eaCandidates(parsed.entries)).toEqual([{
      appId: 'battlefield-4',
      title: 'Battlefield 4',
      installPath: 'C:\\Program Files (x86)\\Origin Games\\Battlefield 4',
    }])
  })

  it('ne garde qu’une fois un jeu vu dans le registre et sur le disque', () => {
    const entries = [
      { key: 'Battlefield 4', installFolder: 'C:\\Program Files (x86)\\Origin Games\\Battlefield 4' },
      { key: 'Battlefield™ 4', installFolder: 'c:\\program files (x86)\\origin games\\battlefield 4\\' },
      { key: 'FIFA 23', installFolder: 'D:\\EA Games\\FIFA 23' },
    ]
    expect(eaCandidates(entries).map((candidate) => candidate.title)).toEqual(['Battlefield 4', 'FIFA 23'])
  })
})

describe('Ubisoft Connect', () => {
  it('prend le nom du dossier et accepte les « / » du registre', () => {
    const parsed = parseUbisoftRegistry([{
      Found: true,
      Entries: { Id: '5059', InstallFolder: 'C:/Program Files (x86)/Ubisoft/Ubisoft Game Launcher/games/Far Cry 6/' },
    }])
    expect(ubisoftCandidates(parsed.entries)).toEqual([{
      appId: '5059',
      title: 'Far Cry 6',
      installPath: 'C:\\Program Files (x86)\\Ubisoft\\Ubisoft Game Launcher\\games\\Far Cry 6',
    }])
    expect(ubisoftCandidates([{ id: 'x', installFolder: 'C:\\Jeux' }])).toEqual([])
  })
})

describe('Battle.net', () => {
  it('garde les jeux Blizzard, pas le client, et lit l’icône comme programme de lancement', () => {
    const parsed = parseBattleNetRegistry([{
      Found: true,
      Entries: [
        { Key: 'Battle.net', Name: 'Battle.net', InstallLocation: 'C:\\Program Files (x86)\\Battle.net', DisplayIcon: '' },
        { Key: 'Diablo IV', Name: 'Diablo IV', InstallLocation: 'C:\\Program Files (x86)\\Diablo IV', DisplayIcon: '"C:\\Program Files (x86)\\Diablo IV\\Diablo IV Launcher.exe",0' },
      ],
    }])
    expect(battleNetCandidates(parsed.entries)).toEqual([{
      appId: 'diablo-iv',
      title: 'Diablo IV',
      installPath: 'C:\\Program Files (x86)\\Diablo IV',
      launchExecutable: 'C:\\Program Files (x86)\\Diablo IV\\Diablo IV Launcher.exe',
    }])
  })
})

describe('identifiants', () => {
  it('slugId produit des identifiants valides', () => {
    expect(slugId('EA SPORTS FC 24')).toBe('ea-sports-fc-24')
    expect(slugId('Pokémon')).toBe('pokemon')
  })
})
