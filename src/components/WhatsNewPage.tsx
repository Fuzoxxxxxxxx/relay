import { useEffect, useRef } from 'react'
import type { CSSProperties } from 'react'
import { ArrowRight, ArrowUp, Calendar, Check, ExternalLink, History, Plus, Sparkles, TrendingUp, Wrench } from 'lucide-react'
import './LaunchPages.css'
import type { ChangelogEntry } from '../shared/changelog'

interface WhatsNewPageProps {
  /** Entrées à présenter, de la plus récente à la plus ancienne (plusieurs si des versions ont été sautées). */
  entries: ChangelogEntry[]
  /** Version précédemment utilisée, si elle est connue. */
  fromVersion: string | null
  onOpenReleases: () => void
  /** Ferme la page. */
  onContinue: () => void
}

const sections = [
  { key: 'added', label: 'Nouveautés', icon: Sparkles, bullet: Plus, tone: 'added' },
  { key: 'improved', label: 'Améliorations', icon: TrendingUp, bullet: ArrowUp, tone: 'improved' },
  { key: 'fixed', label: 'Corrections', icon: Wrench, bullet: Check, tone: 'fixed' },
] as const

/** Ordre d'apparition des éléments (animation d'entrée échelonnée). */
const rise = (index: number): CSSProperties => ({ '--i': index }) as CSSProperties

function formatDate(value: string): string {
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count > 1 ? many : one}`
}

/** Cartes Nouveautés / Améliorations / Corrections d'une version. « Nouveautés » occupe toute la largeur ; une carte seule aussi. */
function SectionCards({ entry, offset }: { entry: ChangelogEntry; offset: number }) {
  const present = sections.filter(({ key }) => (entry[key]?.length ?? 0) > 0)
  const secondary = present.filter(({ tone }) => tone !== 'added').length
  return (
    <div className="launch-sections">
      {present.map(({ key, label, icon: Icon, bullet: Bullet, tone }, index) => {
        const items = entry[key] ?? []
        const wide = tone === 'added' || secondary === 1
        return (
          <section key={key} className="launch-card launch-section launch-rise" data-tone={tone} data-wide={wide} style={rise(offset + index + 1)}>
            <h3>
              <span className="launch-card-icon"><Icon size={18} /></span>
              {label}
              <span className="launch-count">{items.length}</span>
            </h3>
            <ul>
              {items.map((item) => (
                <li key={item}>
                  <span className="launch-bullet" aria-hidden="true"><Bullet size={12} strokeWidth={3} /></span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/** Page plein écran des nouveautés, affichée une seule fois après l'installation d'une nouvelle version. */
export function WhatsNewPage({ entries, fromVersion, onOpenReleases, onContinue }: WhatsNewPageProps) {
  const continueButton = useRef<HTMLButtonElement>(null)
  const latest = entries[0]
  const older = entries.slice(1)

  useEffect(() => {
    continueButton.current?.focus()
  }, [])

  if (!latest) return null

  const total = (latest.added?.length ?? 0) + (latest.improved?.length ?? 0) + (latest.fixed?.length ?? 0)

  return (
    <main className="launch-page" aria-labelledby="whats-new-title">
      <div className="launch-scroll">
        <div className="launch-page-inner">
          <header className="launch-hero">
            <span className="launch-badge launch-rise" style={rise(0)}>
              <span className="launch-badge-glow" aria-hidden="true" />
              <Sparkles size={30} />
            </span>
            <span className="eyebrow launch-rise" style={rise(1)}>Mise à jour installée</span>
            <h1 id="whats-new-title" className="launch-rise" style={rise(2)}>{latest.title}</h1>
            {latest.summary && <p className="launch-lead launch-rise" style={rise(3)}>{latest.summary}</p>}
            <div className="launch-meta launch-rise" style={rise(4)}>
              <span className="launch-version">Relay {latest.version}</span>
              <span><Calendar size={14} />{formatDate(latest.date)}</span>
              {fromVersion && fromVersion !== '0.0.0' && <span><History size={14} />depuis la version {fromVersion}</span>}
              <span>{plural(total, 'changement', 'changements')}</span>
            </div>
          </header>

          <SectionCards entry={latest} offset={4} />

          {older.length > 0 && (
            <section className="launch-older" aria-label="Versions intermédiaires">
              <h2 className="launch-heading">Versions intermédiaires</h2>
              {older.map((entry) => (
                <details key={entry.version} className="launch-details">
                  <summary>
                    <strong>Version {entry.version}</strong>
                    <span>{entry.title}</span>
                    <small>{formatDate(entry.date)}</small>
                  </summary>
                  <SectionCards entry={entry} offset={0} />
                </details>
              ))}
            </section>
          )}
        </div>
      </div>

      <footer className="launch-bar">
        <button className="btn" onClick={onOpenReleases}><ExternalLink size={15} />Toutes les versions</button>
        <div className="launch-bar-actions">
          <button ref={continueButton} className="btn btn-primary btn-lg" onClick={onContinue}>
            Continuer<ArrowRight size={17} />
          </button>
        </div>
      </footer>
    </main>
  )
}
