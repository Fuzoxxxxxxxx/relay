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
    version: '0.4.0',
    date: '2026-12-23',
    title: 'Vue Stockage et illustrations plus fiables',
    summary: 'Consultez l’espace occupé par vos jeux installés et profitez de meilleures correspondances d’images.',
    added: [
      'Nouvelle vue Stockage : tailles des jeux installés, répartition par lecteur, classement des plus volumineux et accès aux dossiers. Les mesures sont locales; aucun fichier n’est supprimé.',
    ],
    improved: [
      'egdata : recherche automatique et chargement des images et descriptions d’une offre sélectionnée via les nouveaux endpoints.',
      'SteamGridDB : récupération plus tolérante aux formats d’image et aux domaines CDN utilisés par le service.',
      'Les noms déduits des dossiers Epic séparent mieux les mots collés et les chiffres.',
    ],
    fixed: [
      'Les anciennes correspondances egdata négatives ou incomplètes sont recalculées.',
      'Les titres Epic composés comme « RocketLeague » correspondent à « Rocket League ».',
    ],
  },
  {
    version: '0.3.3',
    date: '2026-12-02',
    title: 'Meilleure détection des jeux EA',
    summary: 'Les jeux de l’EA app sont détectés même quand ils ne sont pas inscrits dans le registre Windows.',
    fixed: [
      'EA app : Relay recherche aussi les jeux sur le disque, quel que soit le nom du dossier de la bibliothèque (« EA », « Jeux\\EA »…), et plus seulement dans le registre Windows.',
    ],
  },
  {
    version: '0.3.2',
    date: '2026-12-01',
    title: 'Licence et logiciels libres',
    summary: 'Relay précise sa licence et les logiciels libres qu’il utilise.',
    added: [
      'Nouvelle section « Licence et logiciels libres » dans Paramètres › À propos : droit d’auteur de Relay et liste des composants libres inclus.',
    ],
    improved: [
      'Mention des marques des plateformes (Steam, Epic Games, Xbox, GOG, EA, Ubisoft, Battle.net, Rockstar, Riot) dans À propos.',
      'Le texte de la licence (LICENSE.txt) et celui des licences des composants libres (THIRD_PARTY_LICENSES.txt) sont installés avec Relay.',
    ],
  },
  {
    version: '0.3.1',
    date: '2026-12-01',
    title: 'Doublons entre plateformes',
    summary: 'Relay repère les jeux que vous possédez sur plusieurs plateformes.',
    added: [
      'Filtre « Doublons » dans la bibliothèque et encadré « Aussi dans votre bibliothèque » sur la fiche d’un jeu possédé sur plusieurs plateformes. Rien n’est fusionné : masquez la version que vous ne voulez pas voir.',
    ],
    improved: [
      'Logo Battle.net officiel.',
      'Les textes de l’application citent toutes les plateformes prises en charge, et l’accueil affiche leur état de détection.',
    ],
    fixed: [
      'La barre de progression de la synchronisation affiche le bon total dès le début.',
    ],
  },
  {
    version: '0.3.0',
    date: '2026-11-30',
    title: 'GOG, EA app, Ubisoft Connect et Battle.net',
    summary: 'Relay importe maintenant les jeux installés de quatre launchers de plus.',
    added: [
      'Détection des jeux GOG (GOG Galaxy ou installeur hors ligne).',
      'Détection des jeux de l’EA app (ex-Origin).',
      'Détection des jeux Ubisoft Connect, lancés directement via le launcher.',
      'Détection des jeux Blizzard installés avec Battle.net.',
      'Un jeu déjà détecté par Steam ou Epic dans le même dossier n’est plus ajouté en double.',
    ],
    fixed: [
      'Les jeux du Microsoft Store installés dans WindowsApps (comme Hello Neighbor) sont désormais détectés dans la section Xbox et se lancent correctement.',
    ],
  },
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
