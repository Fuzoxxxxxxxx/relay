#!/usr/bin/env node
// Prépare et publie une version de Relay en une commande :
//   npm run release -- 0.3.2        (version précise)
//   npm run release -- patch        (0.3.1 → 0.3.2, aussi : minor, major)
//
// Étapes : vérifications (branche, tag libre, entrée du changelog) → typecheck, lint, tests
// → version dans package.json et package-lock.json → commit « vX.Y.Z » → tag annoté « vX.Y.Z ».
// Le push du tag déclenche .github/workflows/release.yml, qui construit et publie l'installateur.
//
// Options :
//   --push        pousse la branche puis le tag (sinon les commandes sont affichées)
//   --dry-run     montre ce qui serait fait, sans rien modifier ni lancer
//   --yes         ne demande pas de confirmation
//   --skip-checks saute typecheck, lint et tests (déconseillé)
//   --any-branch  autorise une autre branche que « main »

import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packagePath = path.join(root, 'package.json')
const lockPath = path.join(root, 'package-lock.json')
const changelogPath = path.join(root, 'src', 'shared', 'changelog.ts')

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith('--')))
const target = args.find((arg) => !arg.startsWith('--'))

function fail(message) {
  console.error(`\n✖ ${message}\n`)
  process.exit(1)
}

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8' }).trim()
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function writeJson(file, data) {
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(value)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

function isNewer(next, current) {
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== current[index]) return next[index] > current[index]
  }
  return false
}

function resolveVersion(current) {
  const parsed = parseVersion(current)
  if (!parsed) fail(`La version actuelle de package.json (« ${current} ») n’est pas de la forme X.Y.Z.`)
  const [major, minor, patch] = parsed
  if (target === 'patch') return `${major}.${minor}.${patch + 1}`
  if (target === 'minor') return `${major}.${minor + 1}.0`
  if (target === 'major') return `${major + 1}.0.0`
  const wanted = target ? parseVersion(target.replace(/^v/, '')) : null
  if (!wanted) fail('Version manquante ou invalide. Exemples : npm run release -- 0.3.2   ou   npm run release -- patch')
  // Version déjà inscrite dans package.json (mise à jour à la main) : acceptée tant que son tag n'existe pas encore.
  if (!isNewer(wanted, parsed) && wanted.join('.') !== current) fail(`La version ${wanted.join('.')} n’est pas plus récente que la version actuelle (${current}).`)
  return wanted.join('.')
}

function run(label, command) {
  console.log(`\n▶ ${label}`)
  const result = spawnSync(command, { cwd: root, stdio: 'inherit', shell: true })
  if (result.status !== 0) fail(`« ${command} » a échoué : rien n’a été modifié, corrigez puis relancez.`)
}

async function confirm(question) {
  if (flags.has('--yes')) return true
  if (!process.stdin.isTTY) fail('Confirmation impossible hors terminal interactif : relancez avec --yes.')
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await rl.question(`${question} (o/N) `)).trim().toLowerCase()
  rl.close()
  return answer === 'o' || answer === 'oui' || answer === 'y'
}

const dryRun = flags.has('--dry-run')
const current = readJson(packagePath).version
const version = resolveVersion(current)
const tag = `v${version}`

// 1. Dépôt git, branche et tag
try {
  git('rev-parse', '--is-inside-work-tree')
} catch {
  fail('Ce dossier n’est pas un dépôt git.')
}
const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
if (branch !== 'main' && !flags.has('--any-branch')) {
  fail(`Vous êtes sur la branche « ${branch} ». Une version se publie depuis « main » (ou ajoutez --any-branch).`)
}
if (git('tag', '--list', tag)) fail(`Le tag ${tag} existe déjà.`)

// 2. Entrée du changelog : la plus récente doit être la version publiée
const changelog = readFileSync(changelogPath, 'utf8')
const latestEntry = /version:\s*'(\d+\.\d+\.\d+)'/.exec(changelog)?.[1]
if (latestEntry !== version) {
  fail(`La première entrée de src/shared/changelog.ts est « ${latestEntry ?? 'introuvable'} », pas ${version}. Ajoutez d’abord l’entrée ${version} en tête du fichier.`)
}

// 3. Ce qui sera commité
const pending = git('status', '--porcelain').split('\n').filter(Boolean)
console.log(`Relay ${current === version ? `${version} (déjà inscrite dans package.json)` : `${current} → ${version}`}  (branche ${branch}, tag ${tag})`)
if (pending.length > 0) {
  console.log('\nFichiers modifiés, inclus dans le commit de version :')
  for (const line of pending) console.log(`  ${line}`)
}

if (dryRun) {
  console.log('\n(simulation) Seraient exécutés : typecheck, lint, tests, mise à jour des versions, commit, tag' + (flags.has('--push') ? ', push.' : '.'))
  process.exit(0)
}

if (!(await confirm(`\nPublier la version ${version} ?`))) fail('Abandon : rien n’a été modifié.')

// 4. Contrôles
if (flags.has('--skip-checks')) {
  console.log('\n⚠ Contrôles sautés (--skip-checks).')
} else {
  run('Vérification des types', 'npm run typecheck')
  run('Analyse du code (lint)', 'npm run lint')
  run('Tests', 'npm test')
}

// 5. Version, commit et tag
const packageJson = readJson(packagePath)
packageJson.version = version
writeJson(packagePath, packageJson)

const lock = readJson(lockPath)
lock.version = version
if (lock.packages?.['']) lock.packages[''].version = version
writeJson(lockPath, lock)

git('add', '-A')
git('commit', '-m', tag, '-m', 'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>')
git('tag', '-a', tag, '-m', `Relay ${version}`)
console.log(`\n✔ Commit « ${tag} » et tag ${tag} créés.`)

// 6. Publication
if (flags.has('--push')) {
  git('push', 'origin', branch)
  git('push', 'origin', tag)
  console.log(`\n✔ Poussé : la publication de ${tag} démarre sur GitHub (onglet Actions).`)
} else {
  console.log(`\nPour publier :\n  git push origin ${branch}\n  git push origin ${tag}`)
}
