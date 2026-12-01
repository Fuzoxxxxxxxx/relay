#!/usr/bin/env node
// Génère la liste des logiciels libres embarqués dans Relay :
//   - src/shared/licenses.ts        → affichée dans « Paramètres › À propos »
//   - THIRD_PARTY_LICENSES.txt      → texte complet des licences, livré avec l'application
//
// Seules les dépendances de production (et Electron, qui est embarqué) sont listées : celles
// marquées « dev » dans package-lock.json (Vite, TypeScript, Vitest…) ne sont pas distribuées.
// Lancer après `npm ci` ou `npm install` : npm run licenses

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'))

const NODE_MODULES = 'node_modules/'
const names = new Map() // nom du paquet → dossier

for (const [key, meta] of Object.entries(lock.packages ?? {})) {
  const index = key.lastIndexOf(NODE_MODULES)
  if (index === -1 || meta.dev || meta.devOptional) continue
  const name = key.slice(index + NODE_MODULES.length)
  if (!names.has(name)) names.set(name, path.join(root, key))
}
// Electron est un devDependency, mais il est embarqué dans l'application.
const electronDirectory = path.join(root, 'node_modules', 'electron')
if (existsSync(electronDirectory)) names.set('electron', electronDirectory)

function licenseName(pkg) {
  if (typeof pkg.license === 'string') return pkg.license
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((item) => item.type ?? item).join(' OR ')
  return 'Inconnue'
}

function cleanUrl(value) {
  if (!value || typeof value !== 'string') return undefined
  const url = value.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://')
  return /^https:\/\//.test(url) ? url : undefined
}

function licenseText(directory) {
  const file = readdirSync(directory).find((entry) => /^(licen[sc]e|copying)(\.|$)/i.test(entry))
  return file ? readFileSync(path.join(directory, file), 'utf8').trim() : null
}

const entries = []
for (const [name, directory] of [...names].sort(([a], [b]) => a.localeCompare(b))) {
  const manifest = path.join(directory, 'package.json')
  if (!existsSync(manifest)) continue // paquet optionnel non installé sur cette machine
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  entries.push({
    name,
    version: pkg.version ?? '',
    license: licenseName(pkg),
    url: cleanUrl(typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) ?? cleanUrl(pkg.homepage),
    text: licenseText(directory),
  })
}

// Module TypeScript pour l'interface
const items = entries.map(({ name, version, license, url }) => {
  const fields = [`name: ${JSON.stringify(name)}`, `version: ${JSON.stringify(version)}`, `license: ${JSON.stringify(license)}`]
  if (url) fields.push(`url: ${JSON.stringify(url)}`)
  return `  { ${fields.join(', ')} },`
})
writeFileSync(
  path.join(root, 'src', 'shared', 'licenses.ts'),
  `// Fichier généré par scripts/make-licenses.mjs (npm run licenses) : ne pas modifier à la main.
export interface ThirdPartyLicense {
  name: string
  version: string
  license: string
  url?: string
}

export const thirdPartyLicenses: ThirdPartyLicense[] = [
${items.join('\n')}
]
`,
)

// Texte complet, livré avec l'application
const separator = '='.repeat(78)
const sections = entries.map(({ name, version, license, url, text }) =>
  [separator, `${name} ${version} — ${license}`, url ?? '', separator, text ?? '(Ce paquet ne fournit pas de fichier de licence : voir l\'adresse ci-dessus.)'].filter((line, index) => line !== '' || index !== 2).join('\n'),
)
writeFileSync(
  path.join(root, 'THIRD_PARTY_LICENSES.txt'),
  `Relay inclut les logiciels libres suivants, soumis à leurs propres licences.\nLa licence de Relay lui-même est dans le fichier LICENSE.\n\n${sections.join('\n\n')}\n`,
)

console.log(`✔ ${entries.length} paquets listés : src/shared/licenses.ts et THIRD_PARTY_LICENSES.txt`)
