import steamLogo from '../assets/platforms/steam.svg'
import epicLogo from '../assets/platforms/epicgames.svg'
import xboxLogo from '../assets/platforms/xbox.svg'
import ubisoftLogo from '../assets/platforms/ubisoft.svg'
import eaLogo from '../assets/platforms/ea.svg'
import gogLogo from '../assets/platforms/gogdotcom.svg'
import battleNetLogo from '../assets/platforms/battlenet.svg'
import riotLogo from '../assets/platforms/riotgames.svg'
import rockstarLogo from '../assets/platforms/rockstar.svg'
import localLogo from '../assets/platforms/local.svg'
import type { ArtworkPlatform, PlatformId } from '../shared/types'

export const platformLogos: Record<PlatformId, string> = {
  steam: steamLogo,
  epic: epicLogo,
  xbox: xboxLogo,
  ubisoft: ubisoftLogo,
  ea: eaLogo,
  gog: gogLogo,
  battlenet: battleNetLogo,
  riot: riotLogo,
  rockstar: rockstarLogo,
  local: localLogo,
}

export interface PlatformEntry {
  id: PlatformId
  label: string
  /** false : simple point d'extension, sans détection ni lancement. */
  supported: boolean
}

export const platforms: PlatformEntry[] = [
  { id: 'steam', label: 'Steam', supported: true },
  { id: 'epic', label: 'Epic Games', supported: true },
  { id: 'riot', label: 'Riot Games', supported: true },
  { id: 'xbox', label: 'Xbox', supported: true },
  { id: 'rockstar', label: 'Rockstar Games', supported: true },
  { id: 'gog', label: 'GOG Galaxy', supported: true },
  { id: 'ea', label: 'EA app', supported: true },
  { id: 'ubisoft', label: 'Ubisoft Connect', supported: true },
  { id: 'battlenet', label: 'Battle.net', supported: true },
  { id: 'local', label: 'Jeux locaux', supported: true },
]

export function platformLabel(id: PlatformId): string {
  return platforms.find((platform) => platform.id === id)?.label ?? id
}

const artworkPlatforms: readonly PlatformId[] = ['steam', 'epic', 'riot', 'xbox', 'rockstar', 'gog', 'ea', 'ubisoft', 'battlenet', 'local']

export function toArtworkPlatform(platform: PlatformId): ArtworkPlatform | null {
  return artworkPlatforms.includes(platform) ? (platform as ArtworkPlatform) : null
}

export function isLaunchable(platform: PlatformId): boolean {
  return toArtworkPlatform(platform) !== null
}
