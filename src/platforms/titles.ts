/** « rocket_league », « AmongUs », « Poppy-Playtime » → « Rocket League », « Among Us », « Poppy Playtime ». Dernier recours quand aucun nom officiel n'est connu. */
export function prettifyFolderName(name: string): string {
  const spaced = name
    .replace(/[_.-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  const titled = spaced.replace(/(^|\s)([a-z])/g, (_match, space: string, letter: string) => `${space}${letter.toUpperCase()}`)
  return titled || name
}
