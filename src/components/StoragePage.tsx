import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, HardDrive, LoaderCircle, RefreshCw } from 'lucide-react'
import type { GameRecord } from '../shared/types'
import { formatBytes, formatRelative, plural } from '../lib/format'
import { platformLabel, platformLogos } from '../lib/platforms'
import './StoragePage.css'

interface StoragePageProps {
  games: GameRecord[]
  onOpenGame: (gameId: string) => void
  onOpenFolder: (game: GameRecord) => void
}

interface SizeEntry {
  bytes: number | null
  state: 'ready' | 'unavailable' | 'error'
  error?: string
}

const emptyEntries: Record<string, SizeEntry> = {}

function volumeOf(installPath: string | null): string {
  if (!installPath) return 'Inconnu'
  const drive = /^([a-z]:)/i.exec(installPath)?.[1]
  if (drive) return drive.toUpperCase()
  const network = /^(\\\\[^\\]+\\[^\\]+)/.exec(installPath)?.[1]
  return network ?? 'Autre'
}

export function StoragePage({ games, onOpenGame, onOpenFolder }: StoragePageProps) {
  const [measurement, setMeasurement] = useState<{ key: string; entries: Record<string, SizeEntry> } | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const forceRefresh = useRef(false)
  const installed = useMemo(() => games.filter((game) => game.installed), [games])
  const scanKey = JSON.stringify([refreshVersion, installed.map(({ id, installPath }) => [id, installPath])])
  const entries = measurement?.key === scanKey ? measurement.entries : emptyEntries
  const completed = installed.filter((game) => !game.installPath || entries[game.id] !== undefined).length
  const refreshing = installed.some((game) => game.installPath && entries[game.id] === undefined)

  useEffect(() => {
    let cancelled = false
    let cursor = 0
    const shouldForceRefresh = forceRefresh.current
    forceRefresh.current = false
    const measurable = installed.filter((game) => game.installPath)

    const worker = async (): Promise<void> => {
      while (!cancelled) {
        const index = cursor
        cursor += 1
        const game = measurable[index]
        if (!game) return
        try {
          const bytes = await window.relay.library.installSize(game.id, shouldForceRefresh)
          if (!cancelled) setMeasurement((current) => {
            const currentEntries = current?.key === scanKey ? current.entries : {}
            return {
              key: scanKey,
              entries: { ...currentEntries, [game.id]: { bytes, state: bytes === null ? 'unavailable' : 'ready' } },
            }
          })
        } catch (error) {
          if (!cancelled) setMeasurement((current) => {
            const currentEntries = current?.key === scanKey ? current.entries : {}
            return {
              key: scanKey,
              entries: {
                ...currentEntries,
                [game.id]: {
                  bytes: null,
                  state: 'error',
                  error: error instanceof Error ? error.message : 'La taille n’a pas pu être calculée.',
                },
              },
            }
          })
        }
      }
    }

    void Promise.all(Array.from({ length: Math.min(2, measurable.length) }, () => worker()))
    return () => {
      cancelled = true
    }
  }, [installed, refreshVersion, scanKey])

  const rows = useMemo(() => [...installed].sort((first, second) => {
    const firstEntry = entries[first.id]
    const secondEntry = entries[second.id]
    if (firstEntry?.state !== 'ready') return secondEntry?.state === 'ready' ? 1 : first.title.localeCompare(second.title, 'fr')
    if (secondEntry?.state !== 'ready') return -1
    return (secondEntry.bytes ?? 0) - (firstEntry.bytes ?? 0) || first.title.localeCompare(second.title, 'fr')
  }), [entries, installed])
  const measured = rows.filter((game) => entries[game.id]?.state === 'ready')
  const totalBytes = measured.reduce((total, game) => total + (entries[game.id]?.bytes ?? 0), 0)
  const unavailable = rows.filter((game) => !game.installPath || ['unavailable', 'error'].includes(entries[game.id]?.state ?? '')).length
  const percent = installed.length > 0 ? Math.round(completed / installed.length * 100) : 100
  const volumeTotals = measured.reduce<Record<string, number>>((totals, game) => {
    const volume = volumeOf(game.installPath)
    totals[volume] = (totals[volume] ?? 0) + (entries[game.id]?.bytes ?? 0)
    return totals
  }, {})
  const volumes = Object.entries(volumeTotals).sort((first, second) => second[1] - first[1])

  return (
    <section className="page storage-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Bibliothèque locale</p>
          <h1>Stockage</h1>
          <p className="page-sub">Espace occupé par les jeux installés sur cet ordinateur.</p>
        </div>
        <button className="btn" disabled={refreshing} onClick={() => {
          forceRefresh.current = true
          setRefreshVersion((version) => version + 1)
        }}>
          {refreshing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}
          {refreshing ? `Analyse… ${completed}/${installed.length}` : 'Actualiser les tailles'}
        </button>
      </header>

      {refreshing && (
        <div className="storage-progress" role="status">
          <div className="progress"><span style={{ width: `${percent}%` }} /></div>
          <small>Analyse locale en cours · {completed} sur {installed.length} jeux</small>
        </div>
      )}

      {installed.length === 0 ? (
        <div className="empty">
          <span className="empty-icon"><HardDrive size={22} /></span>
          <h3>Aucun jeu installé</h3>
          <p>Les jeux détectés comme installés apparaîtront ici avec leur taille sur le disque.</p>
        </div>
      ) : (
        <>
          <div className="storage-stats">
            <article className="storage-stat">
              <span>Espace mesuré</span>
              <strong>{formatBytes(totalBytes)}</strong>
              <small>{plural(measured.length, 'jeu mesuré', 'jeux mesurés')} sur {installed.length}</small>
            </article>
            <article className="storage-stat">
              <span>Plus volumineux</span>
              <strong>{measured[0] ? formatBytes(entries[measured[0].id]?.bytes ?? 0) : '—'}</strong>
              <small>{measured[0]?.title ?? 'En attente de mesure'}</small>
            </article>
            <article className="storage-stat">
              <span>Indisponibles</span>
              <strong>{unavailable}</strong>
              <small>Chemin inaccessible ou mesure impossible</small>
            </article>
          </div>

          {volumes.length > 0 && (
            <section className="panel storage-volumes">
              <h2>Répartition par volume</h2>
              <p className="panel-note">Total des dossiers de jeux mesurés par lecteur. L’espace libre du lecteur n’est pas inclus.</p>
              <div className="storage-volume-list">
                {volumes.map(([volume, bytes]) => (
                  <div className="storage-volume" key={volume}>
                    <strong>{volume}</strong>
                    <div className="storage-volume-track"><span style={{ width: `${Math.max(3, totalBytes > 0 ? bytes / totalBytes * 100 : 0)}%` }} /></div>
                    <span>{formatBytes(bytes)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="panel storage-list">
            <div className="storage-list-head">
              <h2>Jeux installés</h2>
              <span>{plural(installed.length, 'jeu', 'jeux')}</span>
            </div>
            <div className="storage-table-head" aria-hidden="true">
              <span>Jeu</span><span>Volume</span><span>Dernier lancement</span><span>Taille</span><span />
            </div>
            {rows.map((game) => {
              const entry = entries[game.id]
              const sizeText = entry?.state === 'ready'
                ? formatBytes(entry.bytes ?? 0)
                : entry?.state === 'error'
                  ? 'Erreur'
                  : entry?.state === 'unavailable' || !game.installPath
                    ? 'Indisponible'
                    : 'Calcul…'
              return (
                <div className="storage-row" key={game.id}>
                  <button className="storage-game" onClick={() => onOpenGame(game.id)}>
                    <img src={platformLogos[game.platform]} alt="" />
                    <span><strong>{game.title}</strong><small>{platformLabel(game.platform)}</small></span>
                  </button>
                  <span className="storage-volume-label">{volumeOf(game.installPath)}</span>
                  <span className="storage-last-played">{formatRelative(game.lastPlayedAt)}</span>
                  <span className={`storage-size${entry === undefined ? ' is-loading' : ''}`} title={entry?.error}>{sizeText}</span>
                  <button
                    className="icon-btn storage-open-folder"
                    aria-label={`Ouvrir le dossier de ${game.title}`}
                    title="Ouvrir le dossier"
                    disabled={!game.installPath}
                    onClick={() => onOpenFolder(game)}
                  ><FolderOpen size={16} /></button>
                </div>
              )
            })}
          </section>
          <p className="storage-footnote">Les tailles sont calculées localement et conservées en cache pendant 10 minutes. Aucune désinstallation ni suppression de fichiers n’est effectuée depuis cette vue.</p>
        </>
      )}
    </section>
  )
}
