import { describe, expect, it } from 'vitest'
import { computeLaunchContext, type LaunchState } from './launchContext'

const empty: LaunchState = { firstRunAt: null, welcomeDismissedAt: null, lastSeenVersion: null, hasUserData: false }

describe('computeLaunchContext', () => {
  it('affiche la bienvenue à un nouvel utilisateur (rien de mémorisé, aucune donnée)', () => {
    expect(computeLaunchContext('0.2.0', empty)).toEqual({ currentVersion: '0.2.0', welcome: true, whatsNew: null })
  })

  it('continue d\u2019afficher la bienvenue tant qu\u2019elle n\u2019a pas \u00e9t\u00e9 ferm\u00e9e, m\u00eame si des donn\u00e9es existent', () => {
    const state = { ...empty, firstRunAt: '2026-11-28T10:00:00.000Z', hasUserData: true }
    expect(computeLaunchContext('0.2.0', state).welcome).toBe(true)
  })

  it('ne r\u00e9affiche pas la bienvenue une fois ferm\u00e9e, ni les nouveaut\u00e9s de la m\u00eame version', () => {
    const state: LaunchState = {
      firstRunAt: '2026-11-28T10:00:00.000Z',
      welcomeDismissedAt: '2026-11-28T10:05:00.000Z',
      lastSeenVersion: '0.2.0',
      hasUserData: true,
    }
    expect(computeLaunchContext('0.2.0', state)).toEqual({ currentVersion: '0.2.0', welcome: false, whatsNew: null })
  })

  it('traite un utilisateur existant (donn\u00e9es, aucun marqueur) comme une mise \u00e0 jour, sans bienvenue', () => {
    const context = computeLaunchContext('0.2.0', { ...empty, hasUserData: true })
    expect(context.welcome).toBe(false)
    expect(context.whatsNew).toEqual({ from: null, to: '0.2.0', change: 'minor' })
  })

  it('distingue correctif, mineure et majeure', () => {
    const seen = (version: string): LaunchState => ({ ...empty, welcomeDismissedAt: 'x', lastSeenVersion: version, hasUserData: true })
    expect(computeLaunchContext('0.1.2', seen('0.1.1')).whatsNew).toEqual({ from: '0.1.1', to: '0.1.2', change: 'patch' })
    expect(computeLaunchContext('0.2.0', seen('0.1.9')).whatsNew?.change).toBe('minor')
    expect(computeLaunchContext('1.0.0', seen('0.9.0')).whatsNew?.change).toBe('major')
  })

  it('pr\u00e9sente une seule fois les nouveaut\u00e9s cumul\u00e9es d\u2019un saut de plusieurs versions', () => {
    const state: LaunchState = { ...empty, welcomeDismissedAt: 'x', lastSeenVersion: '0.1.1', hasUserData: true }
    expect(computeLaunchContext('0.3.2', state).whatsNew).toEqual({ from: '0.1.1', to: '0.3.2', change: 'minor' })
  })

  it('ne pr\u00e9sente rien apr\u00e8s une r\u00e9trogradation ou avec une version invalide', () => {
    const state: LaunchState = { ...empty, welcomeDismissedAt: 'x', lastSeenVersion: '0.3.0', hasUserData: true }
    expect(computeLaunchContext('0.2.0', state).whatsNew).toBeNull()
    expect(computeLaunchContext('pas-une-version', state)).toEqual({ currentVersion: 'pas-une-version', welcome: false, whatsNew: null })
  })

  it('ignore une derni\u00e8re version m\u00e9moris\u00e9e illisible', () => {
    const state: LaunchState = { ...empty, welcomeDismissedAt: 'x', lastSeenVersion: 'abc', hasUserData: true }
    expect(computeLaunchContext('0.2.0', state).whatsNew).toEqual({ from: null, to: '0.2.0', change: 'minor' })
  })
})
