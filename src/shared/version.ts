/** Version sémantique « X.Y.Z » avec préversion facultative (« X.Y.Z-beta.1 »). Les métadonnées de build (+…) sont ignorées. */
export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

export type VersionChange = 'major' | 'minor' | 'patch'

export function parseVersion(value: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

function comparePrerelease(first: string[], second: string[]): number {
  // Une version stable est plus récente que ses préversions.
  if (first.length === 0 || second.length === 0) return first.length === second.length ? 0 : first.length === 0 ? 1 : -1
  const length = Math.max(first.length, second.length)
  for (let index = 0; index < length; index += 1) {
    const left = first[index]
    const right = second[index]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) {
      if (Number(left) !== Number(right)) return Number(left) < Number(right) ? -1 : 1
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1
    } else if (left !== right) {
      return left < right ? -1 : 1
    }
  }
  return 0
}

/** Négatif si `first` est plus ancienne, positif si plus récente, 0 si égales ; null si l'une des versions est invalide. */
export function compareVersions(first: string, second: string): number | null {
  const left = parseVersion(first)
  const right = parseVersion(second)
  if (!left || !right) return null
  if (left.major !== right.major) return left.major < right.major ? -1 : 1
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1
  return comparePrerelease(left.prerelease, right.prerelease)
}

/** Importance du passage de `from` à `to` ; null si `to` n'est pas plus récente ou si une version est invalide. */
export function versionChange(from: string, to: string): VersionChange | null {
  const order = compareVersions(from, to)
  const previous = parseVersion(from)
  const next = parseVersion(to)
  if (order === null || order >= 0 || !previous || !next) return null
  if (previous.major !== next.major) return 'major'
  if (previous.minor !== next.minor) return 'minor'
  return 'patch'
}
