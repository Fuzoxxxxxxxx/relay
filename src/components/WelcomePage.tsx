import { useEffect, useRef } from 'react'
import type { CSSProperties } from 'react'
import { ArrowRight, Clock, FolderOpen, Library, RefreshCw, Settings, ShieldCheck } from 'lucide-react'
import './LaunchPages.css'
import { platformLabel, platformLogos } from '../lib/platforms'
import type { PlatformId } from '../shared/types'

interface WelcomePageProps {
  /** Version de Relay, affichée en pastille. */
  version: string
  /** Ferme la page et lance la détection des jeux. */
  onSync: () => void
  /** Ferme la page et ouvre les réglages. */
  onSettings: () => void
  /** Ferme la page sans rien lancer. */
  onContinue: () => void
}

const supportedPlatforms: PlatformId[] = ['steam', 'epic', 'riot', 'xbox', 'rockstar', 'gog', 'ea', 'ubisoft', 'battlenet', 'local']

const highlights = [
  { icon: Library, title: 'Une seule bibliothèque', text: 'Vos jeux de toutes les plateformes, au même endroit, avec leurs vraies images.' },
  { icon: Clock, title: 'Temps de jeu suivi', text: 'Relay voit quand un jeu tourne et compte le temps passé dessus.' },
  { icon: ShieldCheck, title: 'Lecture locale', text: 'Aucun mot de passe, aucun compte à connecter : seul ce qui est installé est lu.' },
] as const

const steps = [
  { icon: RefreshCw, title: 'Détecter vos jeux', text: 'Relay repère les jeux installés, retrouve leurs jaquettes et leurs descriptions.' },
  { icon: FolderOpen, title: 'Ajouter un jeu local', text: 'Glissez un fichier .exe n’importe où dans la fenêtre, ou utilisez « Ajouter » dans le menu.' },
  { icon: Settings, title: 'Personnaliser', text: 'Clés Steam, IGDB et SteamGridDB pour de meilleures illustrations, thème et démarrage.' },
] as const

/** Ordre d'apparition des éléments (animation d'entrée échelonnée). */
const rise = (index: number): CSSProperties => ({ '--i': index }) as CSSProperties

/** Page d'accueil plein écran, affichée une seule fois à la première utilisation de Relay. */
export function WelcomePage({ version, onSync, onSettings, onContinue }: WelcomePageProps) {
  const syncButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    syncButton.current?.focus()
  }, [])

  return (
    <main className="launch-page" aria-labelledby="welcome-title">
      <div className="launch-scroll">
        <div className="launch-page-inner">
          <header className="launch-hero">
            <span className="launch-badge launch-rise" style={rise(0)}>
              <span className="launch-badge-glow" aria-hidden="true" />
              <Library size={30} />
            </span>
            <span className="eyebrow launch-rise" style={rise(1)}>Première utilisation · Relay {version}</span>
            <h1 id="welcome-title" className="launch-rise" style={rise(2)}>
              Bienvenue dans <span className="launch-gradient">Relay</span>
            </h1>
            <p className="launch-lead launch-rise" style={rise(3)}>
              Le lanceur qui réunit tous vos jeux. Deux minutes suffisent pour retrouver votre bibliothèque.
            </p>
            <ul className="launch-platforms launch-rise" style={rise(4)} aria-label="Plateformes prises en charge">
              {supportedPlatforms.map((id) => (
                <li key={id}>
                  <img src={platformLogos[id]} alt="" />
                  <span>{platformLabel(id)}</span>
                </li>
              ))}
            </ul>
          </header>

          <section className="launch-highlights" aria-label="Ce que fait Relay">
            {highlights.map(({ icon: Icon, title, text }, index) => (
              <article key={title} className="launch-highlight launch-rise" style={rise(5 + index)}>
                <Icon size={20} />
                <div><strong>{title}</strong><span>{text}</span></div>
              </article>
            ))}
          </section>

          <section aria-labelledby="welcome-steps">
            <h2 id="welcome-steps" className="launch-heading">Pour bien commencer</h2>
            <ol className="launch-steps">
              {steps.map(({ icon: Icon, title, text }, index) => (
                <li key={title} className="launch-step launch-rise" style={rise(8 + index)}>
                  <span className="launch-step-number" aria-hidden="true">{index + 1}</span>
                  <span className="launch-card-icon"><Icon size={20} /></span>
                  <div><h3>{title}</h3><p>{text}</p></div>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>

      <footer className="launch-bar">
        <button className="btn launch-skip" onClick={onContinue}>Passer pour l’instant</button>
        <div className="launch-bar-actions">
          <button className="btn btn-lg" onClick={onSettings}><Settings size={16} />Ouvrir les réglages</button>
          <button ref={syncButton} className="btn btn-primary btn-lg" onClick={onSync}>
            Détecter mes jeux<ArrowRight size={17} />
          </button>
        </div>
      </footer>
    </main>
  )
}
