import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  Check,
  Copy,
  Database,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Info,
  KeyRound,
  Library,
  LoaderCircle,
  Monitor,
  Palette,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { AccentColor, AfterLaunch, AppSettings, Density, ExternalLinkId, MotionMode, SortMode, UpdatableSettings, ViewMode } from '../shared/types'
import { UpdatePanel } from './UpdatePanel'
import { BrandMark } from './BrandMark'
import { useUpdateState } from '../lib/useUpdateState'
import { thirdPartyLicenses } from '../shared/licenses'

interface SettingsPageProps {
  settings: AppSettings
  onSettingsChange: (next: AppSettings) => void
  onUpdateSetting: <K extends keyof UpdatableSettings>(key: K, value: UpdatableSettings[K]) => Promise<void>
  onToast: (message: string) => void
  onError: (message: string) => void
  /** Vide le cache d'images de l'interface et force leur rechargement. */
  onArtworkReset: () => void
}

type CategoryId = 'general' | 'appearance' | 'library' | 'artwork' | 'accounts' | 'updates' | 'data' | 'about'

const categories: Array<{ id: CategoryId; label: string; icon: LucideIcon; intro: string }> = [
  { id: 'general', label: 'Général', icon: SlidersHorizontal, intro: 'Démarrage de Relay et comportement au lancement d’un jeu.' },
  { id: 'appearance', label: 'Apparence', icon: Palette, intro: 'Couleurs, espacements et animations de l’interface.' },
  { id: 'library', label: 'Bibliothèque', icon: Library, intro: 'Affichage de vos jeux et contenu de la page d’accueil.' },
  { id: 'artwork', label: 'Illustrations', icon: ImageIcon, intro: 'Cache des images et actualisation des jaquettes.' },
  { id: 'accounts', label: 'Comptes et API', icon: KeyRound, intro: 'Clés facultatives pour Steam, IGDB, SteamGridDB et DeepL, chiffrées sur votre PC.' },
  { id: 'updates', label: 'Mises à jour', icon: Download, intro: 'Version installée et recherche des nouvelles versions.' },
  { id: 'data', label: 'Données', icon: Database, intro: 'Dossier des données, export de la bibliothèque et réinitialisation.' },
  { id: 'about', label: 'À propos', icon: Info, intro: 'Version de Relay, liens utiles, informations techniques et sources utilisées.' },
]

const accents: Array<{ id: AccentColor; label: string; color: string }> = [
  { id: 'violet', label: 'Violet', color: '#8b6bff' },
  { id: 'cyan', label: 'Cyan', color: '#0b93a6' },
  { id: 'green', label: 'Vert', color: '#138a5c' },
  { id: 'rose', label: 'Rose', color: '#d63a6f' },
  { id: 'orange', label: 'Orange', color: '#d9480f' },
]

const categoryStorageKey = 'relay.settings.category'

/** Services dont Relay se sert pour les jeux, les images et les descriptions (affichés dans « À propos »). */
const sources: Array<{ name: string; role: string; link?: ExternalLinkId }> = [
  { name: 'Steam', role: 'Import des jeux possédés, visuels et descriptions françaises' },
  { name: 'egdata', role: 'Identification des jeux Epic Games, images et descriptions', link: 'egdata' },
  { name: 'Riot Games', role: 'Visuels officiels des jeux Riot' },
  { name: 'IGDB', role: 'Correspondance, descriptions et images', link: 'igdb' },
  { name: 'SteamGridDB', role: 'Jaquettes et bannières de la communauté', link: 'steamgriddb' },
  { name: 'DeepL', role: 'Traduction française des descriptions', link: 'deepl' },
]

function userAgentVersion(name: string): string {
  const match = new RegExp(`${name}/([\\d.]+)`).exec(window.navigator.userAgent)
  return match ? match[1] : 'Inconnue'
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

function readStoredCategory(): CategoryId {
  try {
    const stored = window.localStorage.getItem(categoryStorageKey)
    return categories.some((category) => category.id === stored) ? (stored as CategoryId) : 'general'
  } catch {
    return 'general'
  }
}

interface SwitchSettingProps {
  title: string
  description: string
  checked: boolean
  onChange: (value: boolean) => void
}

function SwitchSetting({ title, description, checked, onChange }: SwitchSettingProps) {
  return (
    <div className="setting">
      <div><strong>{title}</strong><small>{description}</small></div>
      <button className="switch" role="switch" aria-checked={checked} aria-label={title} onClick={() => onChange(!checked)}><span /></button>
    </div>
  )
}

export function SettingsPage({ settings, onSettingsChange, onUpdateSetting, onToast, onError, onArtworkReset }: SettingsPageProps) {
  const [category, setCategory] = useState<CategoryId>(readStoredCategory)
  const updateState = useUpdateState()
  const [steamId, setSteamId] = useState(settings.steamId)
  const [apiKey, setApiKey] = useState('')
  const [igdbClientId, setIgdbClientId] = useState('')
  const [igdbSecret, setIgdbSecret] = useState('')
  const [savingSteam, setSavingSteam] = useState(false)
  const [savingIgdb, setSavingIgdb] = useState(false)
  const [sgdbKey, setSgdbKey] = useState('')
  const [savingSgdb, setSavingSgdb] = useState(false)
  const [deepLKey, setDeepLKey] = useState('')
  const [savingDeepL, setSavingDeepL] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [showLicenses, setShowLicenses] = useState(false)

  useEffect(() => {
    setSteamId(settings.steamId)
  }, [settings.steamId])

  function chooseCategory(next: CategoryId): void {
    setCategory(next)
    setConfirmReset(false)
    try {
      window.localStorage.setItem(categoryStorageKey, next)
    } catch {
      // Le stockage local est facultatif : la catégorie ne sera simplement pas mémorisée.
    }
  }

  const update = <K extends keyof UpdatableSettings>(key: K, value: UpdatableSettings[K]): void => {
    void onUpdateSetting(key, value)
  }

  async function saveSteam(): Promise<void> {
    setSavingSteam(true)
    try {
      onSettingsChange(await window.relay.settings.saveSteamCredentials(steamId.trim(), apiKey.trim()))
      setApiKey('')
      onToast('Accès Steam Web API enregistré de manière chiffrée')
    } catch (error) {
      onError(messageOf(error, 'Les identifiants Steam n’ont pas pu être enregistrés.'))
    } finally {
      setSavingSteam(false)
    }
  }

  async function clearSteam(): Promise<void> {
    try {
      onSettingsChange(await window.relay.settings.clearSteamCredentials())
      setApiKey('')
      onToast('Identifiants Steam supprimés')
    } catch (error) {
      onError(messageOf(error, 'Les identifiants Steam n’ont pas pu être supprimés.'))
    }
  }

  async function saveIgdb(): Promise<void> {
    setSavingIgdb(true)
    try {
      onSettingsChange(await window.relay.settings.saveIgdbCredentials(igdbClientId.trim(), igdbSecret.trim()))
      setIgdbSecret('')
      onArtworkReset()
      onToast('Identifiants IGDB vérifiés et enregistrés de manière chiffrée')
    } catch (error) {
      onError(messageOf(error, 'Les identifiants IGDB n’ont pas pu être vérifiés.'))
    } finally {
      setSavingIgdb(false)
    }
  }

  async function clearIgdb(): Promise<void> {
    try {
      onSettingsChange(await window.relay.settings.clearIgdbCredentials())
      setIgdbSecret('')
      onArtworkReset()
      onToast('Identifiants IGDB supprimés')
    } catch (error) {
      onError(messageOf(error, 'Les identifiants IGDB n’ont pas pu être supprimés.'))
    }
  }

  async function saveSteamGridDb(): Promise<void> {
    setSavingSgdb(true)
    try {
      onSettingsChange(await window.relay.settings.saveSteamGridDbKey(sgdbKey.trim()))
      setSgdbKey('')
      onArtworkReset()
      onToast('Clé SteamGridDB vérifiée et enregistrée de manière chiffrée')
    } catch (error) {
      onError(messageOf(error, 'La clé SteamGridDB n’a pas pu être vérifiée.'))
    } finally {
      setSavingSgdb(false)
    }
  }

  async function clearSteamGridDb(): Promise<void> {
    try {
      onSettingsChange(await window.relay.settings.clearSteamGridDbKey())
      setSgdbKey('')
      onArtworkReset()
      onToast('Clé SteamGridDB supprimée')
    } catch (error) {
      onError(messageOf(error, 'La clé SteamGridDB n’a pas pu être supprimée.'))
    }
  }

  async function saveDeepL(): Promise<void> {
    setSavingDeepL(true)
    try {
      onSettingsChange(await window.relay.settings.saveDeepLKey(deepLKey.trim()))
      setDeepLKey('')
      onToast('Clé DeepL vérifiée et enregistrée de manière chiffrée')
    } catch (error) {
      onError(messageOf(error, 'La clé DeepL n’a pas pu être vérifiée.'))
    } finally {
      setSavingDeepL(false)
    }
  }

  async function clearDeepL(): Promise<void> {
    try {
      onSettingsChange(await window.relay.settings.clearDeepLKey())
      setDeepLKey('')
      onToast('Clé DeepL supprimée')
    } catch (error) {
      onError(messageOf(error, 'La clé DeepL n’a pas pu être supprimée.'))
    }
  }

  async function chooseCacheDirectory(): Promise<void> {
    try {
      onSettingsChange(await window.relay.settings.chooseCacheDirectory())
      onToast('Dossier de cache mis à jour')
    } catch (error) {
      onError(messageOf(error, 'Le dossier de cache n’a pas pu être modifié.'))
    }
  }

  async function refreshAllArtwork(): Promise<void> {
    setRefreshing(true)
    try {
      const count = await window.relay.artwork.refreshAll()
      onArtworkReset()
      onToast(`Illustrations réinitialisées pour ${count} jeu${count > 1 ? 'x' : ''} (vos images personnalisées sont conservées)`)
    } catch (error) {
      onError(messageOf(error, 'Les illustrations n’ont pas pu être actualisées.'))
    } finally {
      setRefreshing(false)
    }
  }

  async function openLink(id: ExternalLinkId): Promise<void> {
    try {
      await window.relay.app.openLink(id)
    } catch (error) {
      onError(messageOf(error, 'Le lien n’a pas pu être ouvert.'))
    }
  }

  async function copyDiagnostics(): Promise<void> {
    const text = [
      `Relay ${updateState?.currentVersion ?? 'version inconnue'}`,
      `Electron ${userAgentVersion('Electron')}`,
      `Chromium ${userAgentVersion('Chrome')}`,
    ].join('\n')
    try {
      await window.navigator.clipboard.writeText(text)
      onToast('Informations copiées dans le presse-papiers')
    } catch (error) {
      onError(messageOf(error, 'Les informations n’ont pas pu être copiées.'))
    }
  }

  async function openDataDirectory(): Promise<void> {
    try {
      await window.relay.settings.openDataDirectory()
    } catch (error) {
      onError(messageOf(error, 'Le dossier des données n’a pas pu être ouvert.'))
    }
  }

  async function exportLibrary(): Promise<void> {
    setExporting(true)
    try {
      const result = await window.relay.library.exportLibrary()
      if (result.saved) onToast(`Bibliothèque exportée (${result.count} jeu${result.count > 1 ? 'x' : ''})`)
    } catch (error) {
      onError(messageOf(error, 'La bibliothèque n’a pas pu être exportée.'))
    } finally {
      setExporting(false)
    }
  }

  async function resetSettings(): Promise<void> {
    setResetting(true)
    try {
      onSettingsChange(await window.relay.settings.reset())
      setConfirmReset(false)
      onToast('Paramètres réinitialisés')
    } catch (error) {
      onError(messageOf(error, 'Les paramètres n’ont pas pu être réinitialisés.'))
    } finally {
      setResetting(false)
    }
  }

  const current = categories.find((item) => item.id === category) ?? categories[0]

  return (
    <section className="page settings-page">
      <header className="page-head">
        <div>
          <p className="eyebrow">Personnalisation</p>
          <h1>Paramètres</h1>
          <p className="page-sub">Ajustez Relay par catégorie : démarrage, apparence, bibliothèque, illustrations, comptes, données et informations sur l’application.</p>
        </div>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Catégories de paramètres">
          {categories.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              className={`settings-nav-item${category === id ? ' is-active' : ''}`}
              aria-current={category === id ? 'page' : undefined}
              onClick={() => chooseCategory(id)}
            >
              <Icon size={17} />{label}
            </button>
          ))}
        </nav>

        <div className="settings-content" key={category}>
          <p className="settings-section-intro">{current.intro}</p>

          {category === 'general' && (
            <>
              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Power size={18} /></span><div><h2>Démarrage</h2><p>Ouverture de Relay avec Windows</p></div></div>
                <SwitchSetting
                  title="Lancer au démarrage de Windows"
                  description="Relay s’ouvre automatiquement à l’ouverture de votre session"
                  checked={settings.launchAtStartup}
                  onChange={(value) => update('launchAtStartup', value)}
                />
                <SwitchSetting
                  title="Démarrer réduit"
                  description="Relay s’ouvre réduit dans la barre des tâches"
                  checked={settings.startMinimized}
                  onChange={(value) => update('startMinimized', value)}
                />
                <SwitchSetting
                  title="Animation de démarrage"
                  description="Écran animé à chaque ouverture de Relay. Pris en compte au prochain démarrage, et ignoré avec « Démarrer réduit »."
                  checked={settings.splashAnimation}
                  onChange={(value) => update('splashAnimation', value)}
                />
                <SwitchSetting
                  title="Synchroniser au démarrage"
                  description="Détecte les jeux installés à chaque ouverture de Relay"
                  checked={settings.syncOnStartup}
                  onChange={(value) => update('syncOnStartup', value)}
                />
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Play size={18} /></span><div><h2>Lancement des jeux</h2><p>Comportement de Relay après un lancement</p></div></div>
                <div className="setting">
                  <div><strong>Après le lancement d’un jeu</strong><small>S’applique aux jeux installés lancés depuis Relay</small></div>
                  <select className="select" value={settings.afterLaunch} aria-label="Après le lancement d’un jeu" onChange={(event) => update('afterLaunch', event.target.value as AfterLaunch)}>
                    <option value="nothing">Ne rien faire</option>
                    <option value="minimize">Réduire Relay</option>
                    <option value="close">Fermer Relay</option>
                  </select>
                </div>
              </section>
            </>
          )}

          {category === 'appearance' && (
            <section className="panel">
              <div className="panel-head"><span className="panel-icon"><Palette size={18} /></span><div><h2>Thème</h2><p>Couleur, espacements et animations</p></div></div>
              <div className="setting">
                <div><strong>Couleur d’accentuation</strong><small>Boutons, sélections et surbrillances</small></div>
                <div className="swatches" role="group" aria-label="Couleur d’accentuation">
                  {accents.map(({ id, label, color }) => (
                    <button
                      key={id}
                      className={`swatch${settings.accent === id ? ' is-on' : ''}`}
                      style={{ '--swatch': color } as CSSProperties}
                      aria-label={label}
                      aria-pressed={settings.accent === id}
                      title={label}
                      onClick={() => update('accent', id)}
                    />
                  ))}
                </div>
              </div>
              <div className="setting">
                <div><strong>Densité de l’interface</strong><small>Espacement des cartes, des listes et des panneaux</small></div>
                <select className="select" value={settings.density} aria-label="Densité de l’interface" onChange={(event) => update('density', event.target.value as Density)}>
                  <option value="compact">Compacte</option>
                  <option value="comfortable">Confortable</option>
                  <option value="spacious">Spacieuse</option>
                </select>
              </div>
              <div className="setting">
                <div><strong>Animations</strong><small>Transitions de page et apparition des cartes. « Selon le système » suit le réglage de Windows.</small></div>
                <select className="select" value={settings.motion} aria-label="Animations" onChange={(event) => update('motion', event.target.value as MotionMode)}>
                  <option value="system">Selon le système</option>
                  <option value="full">Activées</option>
                  <option value="reduced">Réduites</option>
                </select>
              </div>
              <SwitchSetting
                title="Fond ambiant"
                description="Image floue du jeu affiché derrière les pages"
                checked={settings.ambientBackground}
                onChange={(value) => update('ambientBackground', value)}
              />
              <SwitchSetting
                title="Logo de la plateforme sur les jaquettes"
                description="Petit badge de la plateforme (Steam, Epic Games, Xbox, GOG, EA, Ubisoft, Battle.net, Riot, Rockstar ou jeux locaux) en bas de chaque carte"
                checked={settings.platformBadges}
                onChange={(value) => update('platformBadges', value)}
              />
            </section>
          )}

          {category === 'library' && (
            <>
              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Library size={18} /></span><div><h2>Affichage de la bibliothèque</h2><p>Vue, tri et taille des jaquettes</p></div></div>
                <div className="setting">
                  <div><strong>Taille des jaquettes</strong><small>Densité de la grille</small></div>
                  <div className="setting-control">
                    <input type="range" min="120" max="256" step="8" value={settings.cardSize} aria-label="Taille des jaquettes" onChange={(event) => update('cardSize', Number(event.target.value))} />
                    <output>{settings.cardSize}px</output>
                  </div>
                </div>
                <div className="setting">
                  <div><strong>Vue par défaut</strong><small>Grille visuelle ou liste détaillée</small></div>
                  <select className="select" value={settings.viewMode} aria-label="Vue par défaut" onChange={(event) => update('viewMode', event.target.value as ViewMode)}>
                    <option value="grid">Grille</option>
                    <option value="list">Liste</option>
                  </select>
                </div>
                <div className="setting">
                  <div><strong>Tri par défaut</strong><small>Ordre d’affichage des jeux</small></div>
                  <select className="select" value={settings.sortMode} aria-label="Tri par défaut" onChange={(event) => update('sortMode', event.target.value as SortMode)}>
                    <option value="lastPlayed">Dernière utilisation</option>
                    <option value="playCount">Plus lancés</option>
                    <option value="playTime">Temps de jeu</option>
                    <option value="title">Nom du jeu</option>
                    <option value="added">Date d’ajout</option>
                  </select>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Monitor size={18} /></span><div><h2>Page d’accueil</h2><p>Sections affichées au démarrage</p></div></div>
                <SwitchSetting
                  title="Jeu à la une"
                  description="Grande bannière du dernier jeu lancé, avec sa description"
                  checked={settings.homeHero}
                  onChange={(value) => update('homeHero', value)}
                />
                <SwitchSetting
                  title="Favoris"
                  description="Rangée de vos jeux favoris"
                  checked={settings.homeFavorites}
                  onChange={(value) => update('homeFavorites', value)}
                />
                <SwitchSetting
                  title="Les plus joués"
                  description="Rangée des jeux auxquels vous avez le plus joué, d’après le temps de jeu mesuré par Relay"
                  checked={settings.homeMostPlayed}
                  onChange={(value) => update('homeMostPlayed', value)}
                />
                <SwitchSetting
                  title="Ajoutés récemment"
                  description="Rangée des derniers jeux détectés ou ajoutés"
                  checked={settings.homeRecentlyAdded}
                  onChange={(value) => update('homeRecentlyAdded', value)}
                />
                <p className="panel-note">La rangée « Reprendre » (vos derniers lancements) s’affiche toujours dès qu’un jeu a été lancé.</p>
              </section>
            </>
          )}

          {category === 'artwork' && (
            <section className="panel">
              <div className="panel-head"><span className="panel-icon"><ImageIcon size={18} /></span><div><h2>Illustrations</h2><p>Cache et actualisation des images</p></div></div>
              <div className="cache-box">
                <span>Dossier de cache</span>
                <code>{settings.cacheDirectory || 'Chargement…'}</code>
                <button className="btn" onClick={() => void chooseCacheDirectory()}><FolderOpen size={15} />Choisir un dossier</button>
              </div>
              <div className="setting">
                <div><strong>Actualiser toutes les illustrations</strong><small>Relance la recherche d’images pour chaque jeu. Vos images personnalisées sont conservées.</small></div>
                <button className="btn" disabled={refreshing} onClick={() => void refreshAllArtwork()}>
                  {refreshing ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}Actualiser
                </button>
              </div>
              <p className="panel-note">Les images sont téléchargées à la demande, au fil du défilement, sans bloquer le démarrage. Depuis la fiche d’un jeu, vous pouvez aussi choisir votre propre jaquette ou bannière.</p>
            </section>
          )}

          {category === 'accounts' && (
            <>
              <section className="panel">
                <div className="panel-head"><span className="panel-icon steam"><Monitor size={18} /></span><div><h2>Steam</h2><p>Import des jeux possédés via l’API officielle</p></div></div>
                <div className="notice"><ShieldCheck size={16} /><span>La clé API est chiffrée avec le stockage sécurisé de Windows et n’est jamais exposée à l’interface.</span></div>
                <label className="field"><span>Steam ID 64</span><input value={steamId} onChange={(event) => setSteamId(event.target.value)} inputMode="numeric" placeholder="7656119… (17 chiffres)" maxLength={17} /></label>
                <label className="field"><span>Clé Steam Web API</span><input value={apiKey} onChange={(event) => setApiKey(event.target.value)} type="password" autoComplete="new-password" placeholder={settings.hasSteamApiKey ? 'Clé enregistrée — saisir pour remplacer' : '32 caractères hexadécimaux'} maxLength={32} /></label>
                <div className="panel-actions">
                  <button className="btn btn-primary" disabled={savingSteam || !steamId || !apiKey} onClick={() => void saveSteam()}>
                    {savingSteam ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{settings.hasSteamApiKey ? 'Mettre à jour' : 'Enregistrer'}
                  </button>
                  {settings.hasSteamApiKey && <button className="btn" onClick={() => void clearSteam()}>Supprimer la clé</button>}
                </div>
                <p className="panel-note">Créez une clé sur steamcommunity.com/dev/apikey. Un profil privé ne permet pas l’import des jeux possédés.</p>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon igdb"><KeyRound size={18} /></span><div><h2>IGDB</h2><p>Correspondance, description et images (jeux locaux, Epic, Riot, Xbox, GOG…)</p></div></div>
                <div className="notice"><ShieldCheck size={16} /><span>Le Client Secret est vérifié auprès de Twitch avant d’être chiffré localement.</span></div>
                <label className="field"><span>Client ID Twitch</span><input value={igdbClientId} onChange={(event) => setIgdbClientId(event.target.value)} autoComplete="off" placeholder="Client ID de votre application Twitch" maxLength={128} /></label>
                <label className="field"><span>Client Secret Twitch</span><input value={igdbSecret} onChange={(event) => setIgdbSecret(event.target.value)} type="password" autoComplete="new-password" placeholder={settings.hasIgdbCredentials ? 'Secret enregistré — saisir pour remplacer' : 'Client Secret de votre application Twitch'} maxLength={128} /></label>
                <div className="panel-actions">
                  <button className="btn btn-primary" disabled={savingIgdb || !igdbClientId || !igdbSecret} onClick={() => void saveIgdb()}>
                    {savingIgdb ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{settings.hasIgdbCredentials ? 'Vérifier et remplacer' : 'Vérifier et enregistrer'}
                  </button>
                  {settings.hasIgdbCredentials && <button className="btn" onClick={() => void clearIgdb()}>Supprimer les identifiants</button>}
                </div>
                <p className="panel-note">Créez une application de type Confidential sur dev.twitch.tv/console/apps (redirection : localhost). L’API IGDB est gratuite pour un usage non commercial.</p>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon sgdb"><ImageIcon size={18} /></span><div><h2>SteamGridDB</h2><p>Jaquettes et bannières de la communauté</p></div></div>
                <div className="notice"><ShieldCheck size={16} /><span>La clé est vérifiée puis chiffrée avec le stockage sécurisé de Windows. Relay n’accepte que des images sans contenu adulte ni humoristique.</span></div>
                <label className="field"><span>Clé d’API SteamGridDB</span><input value={sgdbKey} onChange={(event) => setSgdbKey(event.target.value)} type="password" autoComplete="new-password" placeholder={settings.hasSteamGridDbKey ? 'Clé enregistrée — saisir pour remplacer' : 'Clé de votre profil SteamGridDB'} maxLength={64} /></label>
                <div className="panel-actions">
                  <button className="btn btn-primary" disabled={savingSgdb || !sgdbKey} onClick={() => void saveSteamGridDb()}>
                    {savingSgdb ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{settings.hasSteamGridDbKey ? 'Vérifier et remplacer' : 'Vérifier et enregistrer'}
                  </button>
                  {settings.hasSteamGridDbKey && <button className="btn" onClick={() => void clearSteamGridDb()}>Supprimer la clé</button>}
                </div>
                <p className="panel-note">Clé gratuite dans votre profil sur steamgriddb.com (Préférences → API). Elle sert de source d’images pour les jeux Steam et pour tous les jeux qui ne viennent pas d’Epic (jamais pour les jeux Epic, qui n’utilisent qu’egdata).</p>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon igdb"><KeyRound size={18} /></span><div><h2>DeepL</h2><p>Traduction française des descriptions</p></div></div>
                <div className="notice"><ShieldCheck size={16} /><span>Les descriptions egdata et IGDB sont en anglais : elles sont traduites une seule fois puis conservées sur le disque. Sans clé, seules les descriptions déjà en français (Steam) s’affichent.</span></div>
                <label className="field"><span>Clé d’API DeepL</span><input value={deepLKey} onChange={(event) => setDeepLKey(event.target.value)} type="password" autoComplete="new-password" placeholder={settings.hasDeepLKey ? 'Clé enregistrée — saisir pour remplacer' : 'Clé DeepL API Free (se termine par :fx)'} maxLength={80} /></label>
                <div className="panel-actions">
                  <button className="btn btn-primary" disabled={savingDeepL || !deepLKey} onClick={() => void saveDeepL()}>
                    {savingDeepL ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />}{settings.hasDeepLKey ? 'Vérifier et remplacer' : 'Vérifier et enregistrer'}
                  </button>
                  {settings.hasDeepLKey && <button className="btn" onClick={() => void clearDeepL()}>Supprimer la clé</button>}
                </div>
                <p className="panel-note">Clé gratuite (500 000 caractères par mois) sur deepl.com/pro-api.</p>
              </section>

              <section className="panel integrations">
                <h2>Comment Relay trouve images et descriptions</h2>
                <p>Chaque plateforme a ses propres sources. <strong>Steam</strong> : identifiant officiel (visuels de la bibliothèque Steam, description française du magasin), puis <strong>SteamGridDB</strong> et <strong>IGDB</strong> en complément. <strong>Epic</strong> : namespace identifié via <strong>egdata</strong> uniquement (images et description). <strong>Riot</strong> : visuel officiel, puis <strong>egdata</strong>, puis IGDB / SteamGridDB. <strong>Jeux locaux et autres launchers</strong> (Xbox, Rockstar, GOG, EA, Ubisoft, Battle.net) : IGDB, Steam et SteamGridDB par nom identique. Si rien n’est sûr, rien n’est deviné et vous pouvez choisir le bon jeu depuis sa fiche. Toutes les descriptions sont affichées en français (traduction DeepL si besoin).</p>
              </section>
            </>
          )}

          {category === 'updates' && (
            <>
              <UpdatePanel onToast={onToast} onError={onError} autoCheck={settings.autoCheckUpdates} />
              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><RefreshCw size={18} /></span><div><h2>Options de mise à jour</h2><p>Fréquence et type de versions</p></div></div>
                <SwitchSetting
                  title="Rechercher automatiquement"
                  description="Vérifie au démarrage puis toutes les 4 heures. La recherche manuelle reste toujours possible."
                  checked={settings.autoCheckUpdates}
                  onChange={(value) => update('autoCheckUpdates', value)}
                />
                <SwitchSetting
                  title="Recevoir les pré-versions"
                  description="Versions de test publiées sur GitHub avant leur sortie officielle. Elles peuvent être moins stables."
                  checked={settings.includePrereleases}
                  onChange={(value) => update('includePrereleases', value)}
                />
              </section>
            </>
          )}

          {category === 'about' && (
            <>
              <section className="panel about-hero">
                <span className="about-logo"><BrandMark /></span>
                <div className="about-copy">
                  <div className="about-title">
                    <h2>Relay</h2>
                    <span className="chip chip-soft">Version {updateState?.currentVersion ?? '…'}</span>
                  </div>
                  <p>Votre bibliothèque de jeux Steam, Epic Games, Xbox, GOG, EA, Ubisoft, Battle.net, Rockstar, Riot et locaux, réunie dans un seul launcher, avec ses images et ses descriptions en français.</p>
                  <div className="about-actions">
                    <button className="btn btn-primary" onClick={() => void openLink('website')}><ExternalLink size={15} />Site de Relay</button>
                    <button className="btn" onClick={() => void openLink('github')}><ExternalLink size={15} />Projet GitHub</button>
                    <button className="btn" onClick={() => void openLink('releases')}><ExternalLink size={15} />Notes de version</button>
                    <button className="btn" onClick={() => void openLink('issues')}><ExternalLink size={15} />Signaler un problème</button>
                  </div>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Info size={18} /></span><div><h2>Informations techniques</h2><p>Utiles pour signaler un problème</p></div></div>
                <div className="setting">
                  <div><strong>Relay</strong><small>Version installée sur ce PC</small></div>
                  <code>{updateState?.currentVersion ?? '…'}</code>
                </div>
                <div className="setting">
                  <div><strong>Electron</strong><small>Environnement d’exécution de l’application</small></div>
                  <code>{userAgentVersion('Electron')}</code>
                </div>
                <div className="setting">
                  <div><strong>Chromium</strong><small>Moteur d’affichage de l’interface</small></div>
                  <code>{userAgentVersion('Chrome')}</code>
                </div>
                <div className="panel-actions">
                  <button className="btn" onClick={() => void copyDiagnostics()}><Copy size={15} />Copier les informations</button>
                  <button className="btn" onClick={() => chooseCategory('updates')}><RefreshCw size={15} />Rechercher une mise à jour</button>
                </div>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Library size={18} /></span><div><h2>Sources et crédits</h2><p>Services utilisés pour les jeux, images et descriptions</p></div></div>
                {sources.map(({ name, role, link }) => (
                  <div className="setting" key={name}>
                    <div><strong>{name}</strong><small>{role}</small></div>
                    {link && (
                      <button className="icon-btn" aria-label={`Ouvrir ${name}`} title={`Ouvrir ${name}`} onClick={() => void openLink(link)}><ExternalLink size={16} /></button>
                    )}
                  </div>
                ))}
                <p className="panel-note">Les noms, jaquettes et visuels des jeux appartiennent à leurs éditeurs et aux plateformes d’origine. Steam, Epic Games, Xbox, GOG, EA, Ubisoft, Battle.net, Rockstar et Riot sont des marques de leurs propriétaires respectifs : Relay n’est affilié à aucun de ces services, ni approuvé par eux.</p>
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><ShieldCheck size={18} /></span><div><h2>Licence et logiciels libres</h2><p>Propriété de Relay et composants tiers</p></div></div>
                <p className="panel-note">Relay est un logiciel propriétaire, © 2026 Fuzoxx. Tous droits réservés : sauf autorisation écrite de son auteur, il est interdit de le copier, le modifier, le redistribuer ou le vendre. Vous pouvez l’installer et l’utiliser pour un usage personnel et non commercial. Le texte complet est dans le fichier LICENSE.txt installé avec Relay.</p>
                <div className="setting">
                  <div><strong>Logiciels libres inclus</strong><small>Relay s’appuie sur {thirdPartyLicenses.length} composants libres (React, Electron, sql.js…), soumis à leurs propres licences. Leur texte complet est dans THIRD_PARTY_LICENSES.txt.</small></div>
                  <button className="btn" aria-expanded={showLicenses} onClick={() => setShowLicenses((value) => !value)}>{showLicenses ? 'Masquer la liste' : 'Afficher la liste'}</button>
                </div>
                {showLicenses && thirdPartyLicenses.map(({ name, version, license }) => (
                  <div className="setting" key={name}>
                    <div><strong>{name}</strong><small>Licence {license}</small></div>
                    {version && <code>{version}</code>}
                  </div>
                ))}
              </section>

              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><ShieldCheck size={18} /></span><div><h2>Confidentialité</h2><p>Où vont vos données</p></div></div>
                <p className="panel-note">Votre bibliothèque, vos préférences et vos clés API (chiffrées) restent sur cet ordinateur. Relay n’envoie des requêtes qu’aux services ci-dessus pour récupérer images, descriptions et mises à jour.</p>
              </section>
            </>
          )}

          {category === 'data' && (
            <>
              <section className="panel">
                <div className="panel-head"><span className="panel-icon"><Database size={18} /></span><div><h2>Vos données</h2><p>Stockées sur cet ordinateur uniquement</p></div></div>
                <div className="data-path">
                  <span>Dossier des données (bibliothèque, préférences, clés chiffrées)</span>
                  <code>{settings.dataDirectory || 'Chargement…'}</code>
                  <button className="btn" style={{ justifySelf: 'start' }} onClick={() => void openDataDirectory()}><FolderOpen size={15} />Ouvrir le dossier</button>
                </div>
                <div className="setting">
                  <div><strong>Exporter la bibliothèque</strong><small>Fichier JSON : jeux, plateformes, favoris, jeux masqués, temps de jeu et nombre de lancements. Les chemins d’installation ne sont pas inclus.</small></div>
                  <button className="btn" disabled={exporting} onClick={() => void exportLibrary()}>
                    {exporting ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}Exporter
                  </button>
                </div>
              </section>

              <section className="panel panel-danger">
                <div className="panel-head"><span className="panel-icon"><RotateCcw size={18} /></span><div><h2>Réinitialisation</h2><p>Retour aux réglages d’origine</p></div></div>
                <div className="setting">
                  <div><strong>Réinitialiser les paramètres</strong><small>Remet apparence, accueil, démarrage et mises à jour à leurs valeurs par défaut. Votre bibliothèque, vos clés API et le dossier de cache sont conservés.</small></div>
                  {confirmReset ? (
                    <div className="panel-actions" style={{ margin: 0 }}>
                      <button className="btn btn-danger" disabled={resetting} onClick={() => void resetSettings()}>
                        {resetting ? <LoaderCircle size={15} className="spin" /> : <RotateCcw size={15} />}Confirmer
                      </button>
                      <button className="btn" disabled={resetting} onClick={() => setConfirmReset(false)}>Annuler</button>
                    </div>
                  ) : (
                    <button className="btn btn-danger" onClick={() => setConfirmReset(true)}><RotateCcw size={15} />Réinitialiser</button>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
