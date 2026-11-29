import { describe, expect, it } from 'vitest'
import { formatPlayTime } from './format'

describe('formatPlayTime', () => {
  it('affiche les durées courtes en minutes', () => {
    expect(formatPlayTime(0)).toBe('0 min')
    expect(formatPlayTime(-5)).toBe('0 min')
    expect(formatPlayTime(Number.NaN)).toBe('0 min')
    expect(formatPlayTime(30)).toBe('Moins d’1 min')
    expect(formatPlayTime(60)).toBe('1 min')
    expect(formatPlayTime(59 * 60 + 59)).toBe('59 min')
  })

  it('affiche les heures avec des minutes sur deux chiffres', () => {
    expect(formatPlayTime(3600)).toBe('1 h 00')
    expect(formatPlayTime(3 * 3600 + 5 * 60)).toBe('3 h 05')
    expect(formatPlayTime(99 * 3600 + 59 * 60)).toBe('99 h 59')
  })

  it('retire les minutes à partir de 100 h', () => {
    expect(formatPlayTime(100 * 3600 + 59 * 60)).toBe('100 h')
    expect(formatPlayTime(128 * 3600)).toBe('128 h')
  })
})
