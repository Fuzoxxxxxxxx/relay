import { compareVersions } from './version'

/**
 * Nouveautés présentées à l'utilisateur après une mise à jour.
 * À chaque publication : ajouter une entrée EN TÊTE de la liste, avec la même version que `package.json`.
 * Sans entrée pour une version, Relay n'affiche rien (aucun message générique).
 */
export interface ChangelogEntry {
  version: string
  /** Date de publication, au format AAAA-MM-JJ. */
  date: string
  title: string
  /** Une phrase qui résume la version, affichée sous le titre. */
  summary?: string
  /** Affiche la fenêtre de nouveautés même pour une mise à jour corrective (X.Y.Z). */
  highlight?: boolean
  added?: string[]
  improved?: string[]
  fixed?: string[]
}

export const changelog: ChangelogEntry[] = [
  {
    version: '0.2.0',
    date: '2026-11-29',
    title: 'Xbox, Rockstar Games et suivi des jeux en cours',
    summary: 'Relay détecte désormais vos jeux Xbox et Rockstar Games, et sait quand vous jouez.',
    added: [
      'Détection des jeux Xbox, Game Pass et Microsoft Store, avec le Minecraft Launcher.',
      'Détection des jeux du Rockstar Games Launcher (Grand Theft Auto, Red Dead Redemption…).',
      'Badge « En cours » sur les jeux lancés, avec le temps de jeu mesuré par Relay.',
      'Tri par temps de jeu et rangée « Les plus joués » sur l’accueil.',
      'Nouveau lanceur Epic Games pris en charge, en plus de l’ancien système.',
      'Écran de démarrage animé, désactivable dans Réglages → Général.',
      'Fenêtre de mise à jour : progression réelle, taille téléchargée, notes de version et bouton pour redémarrer et installer.',
      'Nouvel installateur aux couleurs de Relay, avec choix du dossier et des raccourcis.',
    ],
    improved: [
      'Les jeux Epic ont maintenant des noms lisibles (« Rocket League »).',
      'Fortnite et ses modes sont regroupés sous une seule fiche.',
      'Logo Xbox officiel.',
      'À la désinstallation, vous choisissez de conserver ou de supprimer vos données.',
    ],
    fixed: [
      'Rocket League, Valorant et Minecraft Bedrock sont reconnus comme « En cours ».',
    ],
  },
]

/**
 * Entrées à présenter pour passer de `from` à `to`, de la plus récente à la plus ancienne.
 * `from` = null (version précédente inconnue) : uniquement l'entrée de la version `to`.
 */
export function entriesBetween(from: string | null, to: string): ChangelogEntry[] {
  return changelog.filter((entry) => {
    const upToTarget = compareVersions(entry.version, to)
    if (upToTarget === null || upToTarget > 0) return false
    if (from === null) return upToTarget === 0
    const afterSource = compareVersions(entry.version, from)
    return afterSource !== null && afterSource > 0
  })
}

/** Vrai si au moins une entrée demande la fenêtre complète, même pour un correctif. */
export function hasHighlight(entries: ChangelogEntry[]): boolean {
  return entries.some((entry) => entry.highlight === true)
}
