import { describe, expect, it } from 'vitest'
import { compareVersions, parseVersion, versionChange } from './version'

describe('version', () => {
  it('lit une version sémantique, avec préfixe v, préversion et métadonnées', () => {
    expect(parseVersion('0.1.1')).toEqual({ major: 0, minor: 1, patch: 1, prerelease: [] })
    expect(parseVersion('v1.2.3-beta.4+build.5')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: ['beta', '4'] })
    expect(parseVersion('1.2')).toBeNull()
    expect(parseVersion('abc')).toBeNull()
  })

  it('compare numériquement et non par ordre alphabétique', () => {
    expect(compareVersions('0.1.9', '0.1.10')).toBeLessThan(0)
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0', '1.0.0')).toBeNull()
  })

  it('classe une préversion avant sa version stable', () => {
    expect(compareVersions('0.2.0-beta.1', '0.2.0')).toBeLessThan(0)
    expect(compareVersions('0.2.0-beta.2', '0.2.0-beta.10')).toBeLessThan(0)
    expect(compareVersions('0.2.0-alpha', '0.2.0-beta')).toBeLessThan(0)
    expect(compareVersions('0.2.0-1', '0.2.0-alpha')).toBeLessThan(0)
  })

  it('qualifie le passage d’une version à l’autre', () => {
    expect(versionChange('0.1.1', '0.1.2')).toBe('patch')
    expect(versionChange('0.1.1', '0.2.0')).toBe('minor')
    expect(versionChange('0.9.0', '1.0.0')).toBe('major')
    expect(versionChange('0.2.0-beta.1', '0.2.0')).toBe('patch')
    expect(versionChange('0.2.0', '0.2.0')).toBeNull()
    expect(versionChange('0.3.0', '0.2.0')).toBeNull()
    expect(versionChange('x', '0.2.0')).toBeNull()
  })
})
