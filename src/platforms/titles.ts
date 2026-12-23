/** « rocket_league », « AmongUs », « Poppy-Playtime » → « Rocket League », « Among Us », « Poppy Playtime ». Dernier recours quand aucun nom officiel n'est connu. */
export function prettifyFolderName(name: string): string {
  const spaced = name
    .replace(/[_.-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  const titled = spaced.replace(/\b([a-z])/g, (letter) => letter.toUpperCase())
  if (!titled) return name
  return titled
    .split(/\s+/)
    .map((word, index) => index > 0 && /^(Of|And|For|In|On|The)$/i.test(word) ? word.toLowerCase() : word)
    .join(' ')
}
