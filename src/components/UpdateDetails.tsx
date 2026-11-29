import { useState } from 'react'
import { Check, Download, LoaderCircle, RefreshCw, TriangleAlert, X } from 'lucide-react'
import './UpdateDetails.css'
import { useUpdateState } from '../lib/useUpdateState'
import type { UpdateState } from '../shared/types'

interface UpdateDetailsProps {
  open: boolean
  onClose: () => void
  onError: (message: string) => void
}

const steps = ['Recherche', 'Téléchargement', 'Vérification', 'Prête'] as const

function stepIndex(status: UpdateState['status']): number {
  if (status === 'checking') return 0
  if (status === 'downloading') return 1
  if (status === 'verifying') return 2
  if (status === 'downloaded') return 3
  return -1
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 Mo'
  const mb = bytes / (1024 * 1024)
  return mb >= 1024 ? `${(mb / 1024).toFixed(2).replace('.', ',')} Go` : `${mb.toFixed(mb >= 100 ? 0 : 1).replace('.', ',')} Mo`
}

function headline(state: UpdateState): string {
  switch (state.status) {
    case 'checking': return 'Recherche d’une mise à jour…'
    case 'downloading': return `Téléchargement de Relay ${state.version ?? ''}`
    case 'verifying': return 'Vérification du fichier…'
    case 'downloaded': return `Relay ${state.version} est prête`
    case 'up-to-date': return 'Relay est à jour'
    case 'error': return 'La mise à jour a rencontré un problème'
    default: return 'Mises à jour de Relay'
  }
}

/** Panneau flottant (non bloquant) : version, notes, progression réelle, état et installation. */
export function UpdateDetails({ open, onClose, onError }: UpdateDetailsProps) {
  const state = useUpdateState()
  const [installing, setInstalling] = useState(false)
  const [retrying, setRetrying] = useState(false)

  if (!open || !state) return null

  const current = stepIndex(state.status)
  const showProgress = state.status === 'downloading' || state.status === 'verifying' || state.status === 'downloaded'
  const sizeKnown = state.total > 0

  async function install(): Promise<void> {
    setInstalling(true)
    try {
      await window.relay.update.install()
    } catch (error) {
      setInstalling(false)
      onError(error instanceof Error ? error.message : 'La mise à jour n’a pas pu être installée.')
    }
  }

  async function retry(): Promise<void> {
    setRetrying(true)
    try {
      await window.relay.update.check()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'La recherche de mise à jour a échoué.')
    } finally {
      setRetrying(false)
    }
  }

  return (
    <aside className="update-sheet" role="dialog" aria-label="Mise à jour de Relay">
      <header className="update-sheet-head">
        <span className={`update-sheet-icon${state.status === 'error' ? ' is-error' : ''}`}>
          {state.status === 'error' ? <TriangleAlert size={18} /> : state.status === 'downloaded' || state.status === 'up-to-date' ? <Check size={18} /> : <Download size={18} />}
        </span>
        <div>
          <h2>{headline(state)}</h2>
          <p>{state.version ? `${state.currentVersion} → ${state.version}` : `Version installée : ${state.currentVersion}`}</p>
        </div>
        <button className="update-sheet-close" aria-label="Fermer" onClick={onClose}><X size={16} /></button>
      </header>

      {current >= 0 && (
        <ol className="update-steps" aria-label="Étapes">
          {steps.map((label, index) => (
            <li key={label} className={index < current || state.status === 'downloaded' ? 'is-done' : index === current ? 'is-current' : ''}>
              <span />{label}
            </li>
          ))}
        </ol>
      )}

      {showProgress && (
        <div className="update-sheet-progress">
          <div className="update-progress"><span style={{ width: `${state.percent}%` }} /></div>
          <div className="update-sheet-numbers">
            <strong>{state.percent} %</strong>
            <span>
              {sizeKnown ? `${formatBytes(state.transferred)} / ${formatBytes(state.total)}` : formatBytes(state.transferred)}
              {state.status === 'downloading' && state.bytesPerSecond > 0 ? ` · ${formatBytes(state.bytesPerSecond)}/s` : ''}
            </span>
          </div>
        </div>
      )}

      {state.status === 'error' && <p className="update-sheet-error">{state.error ?? 'La recherche de mise à jour a échoué.'}</p>}

      {state.releaseNotes && state.version && (
        <section className="update-notes">
          <h3>Nouveautés</h3>
          <p>{state.releaseNotes}</p>
        </section>
      )}

      <p className="update-sheet-hint">
        {state.status === 'downloaded'
          ? 'Relay redémarrera pour terminer l’installation. Sinon, elle s’installera à la fermeture de l’application.'
          : state.status === 'downloading' || state.status === 'verifying'
            ? 'Vous pouvez continuer à utiliser Relay. Si vous quittez avant la fin, le téléchargement reprendra au prochain démarrage.'
            : 'Relay vérifie les mises à jour au démarrage, puis toutes les 4 heures.'}
      </p>

      <footer className="update-sheet-actions">
        {state.status === 'downloaded' ? (
          <>
            <button className="btn" onClick={onClose}>Plus tard</button>
            <button className="btn btn-primary" disabled={installing} onClick={() => void install()}>
              {installing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}Redémarrer et installer
            </button>
          </>
        ) : state.status === 'error' ? (
          <>
            <button className="btn" onClick={onClose}>Fermer</button>
            <button className="btn btn-primary" disabled={retrying} onClick={() => void retry()}>
              {retrying ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}Réessayer
            </button>
          </>
        ) : (
          <button className="btn" onClick={onClose}>Fermer</button>
        )}
      </footer>
    </aside>
  )
}
