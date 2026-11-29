import type { LaunchContext } from '../shared/types'
import { parseVersion, versionChange } from '../shared/version'

/** Ce que Relay a mémorisé sur les lancements précédents (table `preferences`, clés `app.*`). */
export interface LaunchState {
  /** Date du premier lancement d'un nouvel utilisateur, tant que la bienvenue n'a pas été fermée. */
  firstRunAt: string | null
  welcomeDismissedAt: string | null
  /** Dernière version dont les nouveautés ont été présentées (la plus haute jamais vue). */
  lastSeenVersion: string | null
  /** Bibliothèque ou réglages déjà présents : l'utilisateur existait avant cette fonctionnalité. */
  hasUserData: boolean
}

/**
 * Décide ce qu'il faut présenter à ce démarrage.
 * - Bienvenue : nouvel utilisateur (rien de mémorisé, aucune donnée) ou bienvenue pas encore fermée.
 * - Nouveautés : version installée plus récente que la dernière présentée. Version précédente inconnue
 *   (utilisateur antérieur à la fonctionnalité) : on présente la version courante une seule fois.
 * - Rien si la version est identique ou plus ancienne (rétrogradation).
 */
export function computeLaunchContext(currentVersion: string, state: LaunchState): LaunchContext {
  const nothing: LaunchContext = { currentVersion, welcome: false, whatsNew: null }
  if (!parseVersion(currentVersion)) return nothing

  const lastSeen = state.lastSeenVersion !== null && parseVersion(state.lastSeenVersion) ? state.lastSeenVersion : null
  const newcomer = state.firstRunAt !== null || (lastSeen === null && !state.hasUserData)
  if (state.welcomeDismissedAt === null && newcomer) return { ...nothing, welcome: true }

  if (lastSeen === null) return { ...nothing, whatsNew: { from: null, to: currentVersion, change: 'minor' } }
  const change = versionChange(lastSeen, currentVersion)
  return change ? { ...nothing, whatsNew: { from: lastSeen, to: currentVersion, change } } : nothing
}
