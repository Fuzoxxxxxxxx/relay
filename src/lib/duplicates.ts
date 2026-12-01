import type { GameRecord } from '../shared/types'

/**
 * Clé de comparaison d'un nom de jeu : sans casse, accents, symboles (™ ® ©) ni ponctuation.
 * Volontairement stricte : « The Witcher 3 » et « The Witcher 3 : GOTY » restent deux jeux, Relay ne regroupe jamais sur une ressemblance.
 */
export function duplicateKey(title: string): string {
  return title
    .replace(/[™®©]/g, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]/g, '')
}

/** Pour chaque jeu présent sur plusieurs plateformes : ses autres versions (identifiant du jeu → versions des autres plateformes). */
export type DuplicateIndex = Map<string, GameRecord[]>

/**
 * Repère les jeux au nom identique possédés sur des plateformes différentes. Rien n'est fusionné ni supprimé :
 * l'utilisateur garde la main (ouvrir l'autre fiche, ou masquer la version qu'il ne veut pas voir).
 * Les jeux masqués sont ignorés : masquer une version suffit à sortir d'un doublon.
 */
export function buildDuplicateIndex(games: GameRecord[]): DuplicateIndex {
  const groups = new Map<string, GameRecord[]>()
  for (const game of games) {
    if (game.hidden) continue
    const key = duplicateKey(game.title)
    if (!key) continue
    const group = groups.get(key)
    if (group) group.push(game)
    else groups.set(key, [game])
  }
  const index: DuplicateIndex = new Map()
  for (const group of groups.values()) {
    if (new Set(group.map((game) => game.platform)).size < 2) continue
    for (const game of group) {
      index.set(game.id, group.filter((other) => other.platform !== game.platform))
    }
  }
  return index
}
