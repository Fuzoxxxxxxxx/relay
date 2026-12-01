import { describe, expect, it } from 'vitest'
import { buildDuplicateIndex, duplicateKey } from './duplicates'
import type { GameRecord, PlatformId } from '../shared/types'

function game(id: string, title: string, platform: PlatformId, extra: Partial<GameRecord> = {}): GameRecord {
  return {
    id,
    title,
    originalTitle: title,
    platform,
    platformLabel: platform,
    externalId: id,
    installed: true,
    installPath: null,
    launchPath: null,
    favorite: false,
    addedAt: '2026-01-01T00:00:00.000Z',
    lastPlayedAt: null,
    developer: null,
    publisher: null,
    hidden: false,
    launchCount: 0,
    playTimeSeconds: 0,
    ...extra,
  }
}

describe('duplicateKey', () => {
  it('ignore la casse, les accents, la ponctuation et les symboles', () => {
    expect(duplicateKey('Pokémon™ Légendes')).toBe(duplicateKey('POKEMON Legendes'))
    expect(duplicateKey('Half-Life 2')).toBe(duplicateKey('half life 2'))
    expect(duplicateKey('Tom & Jerry')).toBe(duplicateKey('Tom and Jerry'))
  })

  it('ne regroupe pas des éditions différentes', () => {
    expect(duplicateKey('The Witcher 3: Wild Hunt')).not.toBe(duplicateKey('The Witcher 3: Wild Hunt - Game of the Year Edition'))
  })
})

describe('buildDuplicateIndex', () => {
  it('relie un même jeu possédé sur deux plateformes', () => {
    const steam = game('steam:1', 'Hades', 'steam')
    const epic = game('epic:1', 'HADES', 'epic')
    const other = game('steam:2', 'Celeste', 'steam')
    const index = buildDuplicateIndex([steam, epic, other])
    expect(index.get('steam:1')).toEqual([epic])
    expect(index.get('epic:1')).toEqual([steam])
    expect(index.has('steam:2')).toBe(false)
  })

  it('ignore deux entrées de la même plateforme', () => {
    const index = buildDuplicateIndex([game('a', 'Doom', 'steam'), game('b', 'Doom', 'steam')])
    expect(index.size).toBe(0)
  })

  it('un jeu masqué sort du doublon', () => {
    const index = buildDuplicateIndex([game('a', 'Doom', 'steam'), game('b', 'Doom', 'epic', { hidden: true })])
    expect(index.size).toBe(0)
  })

  it('liste toutes les autres plateformes', () => {
    const steam = game('a', 'Control', 'steam')
    const epic = game('b', 'Control', 'epic')
    const gog = game('c', 'Control', 'gog')
    expect(buildDuplicateIndex([steam, epic, gog]).get('a')).toEqual([epic, gog])
  })
})
