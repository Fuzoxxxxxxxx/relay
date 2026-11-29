import { Download, LoaderCircle, MoreHorizontal, Play, Star } from 'lucide-react'
import { Artwork } from './Artwork'
import { formatPlayTime, formatRelative } from '../lib/format'
import { isLaunchable, platformLogos } from '../lib/platforms'
import type { GameRecord, ViewMode } from '../shared/types'

interface GameCardProps {
  game: GameRecord
  view: ViewMode
  /** wide : vignette paysage (rangées de l'accueil). */
  variant?: 'poster' | 'wide'
  version: number
  launching: boolean
  /** Le jeu tourne actuellement (suivi des processus). */
  running?: boolean
  onOpen: (game: GameRecord) => void
  onFavorite: (game: GameRecord) => void
  onLaunch: (game: GameRecord) => void
  onMenu: (game: GameRecord, x: number, y: number) => void
}

export function GameCard({ game, view, variant = 'poster', version, launching, running = false, onOpen, onFavorite, onLaunch, onMenu }: GameCardProps) {
  const launchable = isLaunchable(game.platform)
  const isRunning = running && game.installed
  const launchLabel = game.installed ? `Jouer à ${game.title}` : `Installer ${game.title}`
  const launchIcon = launching
    ? <LoaderCircle size={18} className="spin" />
    : game.installed ? <Play size={18} fill="currentColor" /> : <Download size={18} />
  const lastPlayed = game.lastPlayedAt ? formatRelative(game.lastPlayedAt).toLocaleLowerCase('fr') : null
  const metaLine = game.playTimeSeconds >= 60
    ? `${formatPlayTime(game.playTimeSeconds)} de jeu${lastPlayed ? ` · ${lastPlayed}` : ''}`
    : lastPlayed ? `Joué · ${lastPlayed}` : game.developer || game.platformLabel

  return (
    <article
      className={`card${view === 'list' ? ' card-list' : ''}${variant === 'wide' ? ' card-wide' : ''}${game.hidden ? ' is-hidden' : ''}`}
      tabIndex={0}
      aria-label={`${game.title}, ${game.platformLabel}`}
      onClick={() => onOpen(game)}
      onContextMenu={(event) => {
        event.preventDefault()
        onMenu(game, event.clientX, event.clientY)
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen(game)
        }
      }}
    >
      <div className="card-cover">
        <Artwork game={game} kind={variant === 'wide' ? 'hero' : 'cover'} alt={`Visuel de ${game.title}`} version={version} />
        <div className="card-scrim" />
        {!game.installed && <span className="card-flag">Non installé</span>}
        {isRunning && <span className="card-running"><span className="run-dot" aria-hidden="true" />En cours</span>}
        <button
          className={`card-fav${game.favorite ? ' is-on' : ''}`}
          aria-label={game.favorite ? `Retirer ${game.title} des favoris` : `Ajouter ${game.title} aux favoris`}
          aria-pressed={game.favorite}
          onClick={(event) => {
            event.stopPropagation()
            onFavorite(game)
          }}
        >
          <Star size={16} fill={game.favorite ? 'currentColor' : 'none'} />
        </button>
        <button
          className="card-more"
          aria-label={`Plus d’actions pour ${game.title}`}
          onClick={(event) => {
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            onMenu(game, rect.left, rect.bottom + 4)
          }}
        >
          <MoreHorizontal size={16} />
        </button>
        {launchable && !isRunning && (
          <button
            className="card-play"
            aria-label={launchLabel}
            disabled={launching}
            onClick={(event) => {
              event.stopPropagation()
              onLaunch(game)
            }}
          >
            {launchIcon}
          </button>
        )}
        <span className="card-platform" title={game.platformLabel}><img src={platformLogos[game.platform]} alt="" /></span>
      </div>

      <div className="card-meta">
        <strong title={game.title}>{game.title}</strong>
        <span title={metaLine}>{metaLine}</span>
      </div>

      {view === 'list' && (
        <>
          <span className="card-col card-col-platform"><img src={platformLogos[game.platform]} alt="" />{game.platformLabel}</span>
          <span className={`card-col card-col-state${isRunning ? ' is-running' : game.installed ? ' is-installed' : ''}`}>{isRunning ? 'En cours' : game.installed ? 'Installé' : 'Non installé'}</span>
          <span className="card-col card-col-played">{formatRelative(game.lastPlayedAt)}</span>
          <span className="card-col card-col-playtime">{game.playTimeSeconds > 0 ? formatPlayTime(game.playTimeSeconds) : '—'}</span>
          <span className="card-col card-col-count">{game.launchCount}</span>
          <span className="card-actions">
            {launchable && (
              <button
                className="btn btn-sm"
                disabled={launching || isRunning}
                onClick={(event) => {
                  event.stopPropagation()
                  onLaunch(game)
                }}
              >
                {isRunning ? 'En cours' : game.installed ? 'Jouer' : 'Installer'}
              </button>
            )}
            <button
              className="icon-btn"
              aria-label={`Plus d’actions pour ${game.title}`}
              onClick={(event) => {
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                onMenu(game, rect.left, rect.bottom + 4)
              }}
            >
              <MoreHorizontal size={17} />
            </button>
          </span>
        </>
      )}
    </article>
  )
}
