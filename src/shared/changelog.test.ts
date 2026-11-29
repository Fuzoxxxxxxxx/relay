import { describe, expect, it } from 'vitest'
import { changelog, entriesBetween, hasHighlight } from './changelog'
import { parseVersion } from './version'

describe('changelog', () => {
  it('liste uniquement des versions valides, de la plus récente à la plus ancienne, sans doublon', () => {
    const versions = changelog.map((entry) => entry.version)
    expect(versions.every((version) => parseVersion(version) !== null)).toBe(true)
    expect(new Set(versions).size).toBe(versions.length)
    const sorted = [...versions].sort((first, second) => {
      const a = parseVersion(first)
      const b = parseVersion(second)
      return b && a ? b.major - a.major || b.minor - a.minor || b.patch - a.patch : 0
    })
    expect(versions).toEqual(sorted)
  })

  it('sélectionne les entrées entre deux versions, bornes : exclue puis incluse', () => {
    const latest = changelog[0]?.version ?? '0.0.0'
    expect(entriesBetween('0.0.1', latest).map((entry) => entry.version)).toContain(latest)
    expect(entriesBetween(latest, latest)).toEqual([])
    expect(entriesBetween('0.0.1', '0.0.2')).toEqual([])
  })

  it('présente uniquement la version courante quand la précédente est inconnue', () => {
    const latest = changelog[0]?.version ?? '0.0.0'
    expect(entriesBetween(null, latest).map((entry) => entry.version)).toEqual([latest])
    expect(entriesBetween(null, '0.0.1')).toEqual([])
  })

  it('détecte une entrée mise en avant', () => {
    expect(hasHighlight([{ version: '1.0.1', date: '2026-01-01', title: 'x', highlight: true }])).toBe(true)
    expect(hasHighlight([{ version: '1.0.1', date: '2026-01-01', title: 'x' }])).toBe(false)
  })
})
