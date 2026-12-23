import { describe, expect, it } from 'vitest'
import { prettifyFolderName } from './titles'

describe('prettifyFolderName', () => {
  it('sépare les mots composés en CamelCase', () => {
    expect(prettifyFolderName('RedDeadRedemption')).toBe('Red Dead Redemption')
    expect(prettifyFolderName('Poppy_Playtime')).toBe('Poppy Playtime')
  })

  it('sépare les chiffres des noms voisins', () => {
    expect(prettifyFolderName('Cyberpunk2077')).toBe('Cyberpunk 2077')
    expect(prettifyFolderName('HaloInfinite')).toBe('Halo Infinite')
  })

  it('évite les majuscules incorrectes sur les mots grammaticaux', () => {
    expect(prettifyFolderName('CallOfDuty')).toBe('Call of Duty')
    expect(prettifyFolderName('TheWitcher')).toBe('The Witcher')
  })
})
