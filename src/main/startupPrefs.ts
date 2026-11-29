import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

/**
 * Préférences nécessaires AVANT l'ouverture de la base de données (sql.js, asynchrone) : on les lit en synchrone
 * dans un petit fichier JSON de userData. `splashAnimation` n'existe que ici ; `startMinimized` et `reducedMotion`
 * sont des copies des réglages de la base (réécrites à chaque changement et au démarrage).
 */
export interface StartupPrefs {
  /** Affiche l'écran de démarrage animé à chaque ouverture. */
  splashAnimation: boolean
  /** Copie du réglage « Démarrer réduit » : pas de splash dans ce cas. */
  startMinimized: boolean
  /** Copie du réglage « Animations : réduites » (le réglage Windows est géré par le CSS du splash). */
  reducedMotion: boolean
}

const defaults: StartupPrefs = { splashAnimation: true, startMinimized: false, reducedMotion: false }
const prefsPath = (): string => path.join(app.getPath('userData'), 'startup.json')

export function readStartupPrefs(): StartupPrefs {
  try {
    const json = JSON.parse(readFileSync(prefsPath(), 'utf8')) as Partial<Record<keyof StartupPrefs, unknown>>
    return {
      splashAnimation: typeof json.splashAnimation === 'boolean' ? json.splashAnimation : defaults.splashAnimation,
      startMinimized: typeof json.startMinimized === 'boolean' ? json.startMinimized : defaults.startMinimized,
      reducedMotion: typeof json.reducedMotion === 'boolean' ? json.reducedMotion : defaults.reducedMotion,
    }
  } catch {
    // Fichier absent ou illisible : valeurs par défaut (le splash reste actif).
    return { ...defaults }
  }
}

export function writeStartupPrefs(patch: Partial<StartupPrefs>): void {
  const next = { ...readStartupPrefs(), ...patch }
  try {
    mkdirSync(path.dirname(prefsPath()), { recursive: true })
    writeFileSync(prefsPath(), JSON.stringify(next), 'utf8')
  } catch (error) {
    console.error('Relay — préférences de démarrage non enregistrées :', error)
  }
}
