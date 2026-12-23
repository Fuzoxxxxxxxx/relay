import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EgDataClient, egDataImages, parseEgDataWebPage } from '../platforms/egdata/adapter'
import { IgdbClient } from '../platforms/igdb/adapter'
import { GameArtworkService } from './artwork'
import { GameMetadataService } from './metadata'
import { clearSteamStoreCache } from './steamStore'

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0xff, 0xd9])
const imageResponse = () => new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } })
const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const notFound = () => new Response('', { status: 404 })

let directory: string

function createService(epicNamespace?: (appId: string) => Promise<string | null>) {
  const metadata = new GameMetadataService(async () => directory, {
    igdb: new IgdbClient(async () => null),
    egdata: new EgDataClient(),
    epicNamespace,
  })
  return new GameArtworkService(async () => directory, { metadata })
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'relay-artwork-'))
  clearSteamStoreCache()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(directory, { recursive: true, force: true })
})

describe('GameArtworkService', () => {
  it('lit une offre egdata depuis la page publique lorsque l’ancienne API est retirée', async () => {
    const offer = parseEgDataWebPage(
      '<title>Fortnite | egdata.app</title><a href="/sandboxes/fn">fn</a><a href="/offers/d69e49517f0f4e49a39253f7b106dc27">Store</a><img src="https://cdn1.epicgames.com/offer/fn/cover.jpg">',
      'd69e49517f0f4e49a39253f7b106dc27',
    )

    expect(offer).toMatchObject({
      id: 'd69e49517f0f4e49a39253f7b106dc27',
      namespace: 'fn',
      title: 'Fortnite',
    })
    expect(offer?.images[0].url).toBe('https://cdn1.epicgames.com/offer/fn/cover.jpg')
  })

  it('retourne des candidats egdata dans la recherche manuelle', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://egdata.app/search?title=Fortnite') {
        return new Response('<html>egw_test.key</html>', { headers: { 'content-type': 'text/html' } })
      }
      if (url.startsWith('https://api.egdata.app/v1/multisearch/offers')) {
        expect(new Headers(init?.headers).get('X-API-Key')).toBe('egw_test.key')
        return jsonResponse({
          data: [{
            id: 'd69e49517f0f4e49a39253f7b106dc27',
            namespace: 'fn',
            title: 'Fortnite',
            description: 'Fortnite',
            offerType: 'BASE_GAME',
            releaseDate: '2017-07-21T09:00:00.000Z',
            keyImages: [{ type: 'DieselGameBoxTall', url: 'https://cdn1.epicgames.com/offer/fn/cover.jpg' }],
          }],
        })
      }
      return notFound()
    }))

    const metadata = new GameMetadataService(async () => directory, {
      igdb: new IgdbClient(async () => null),
      egdata: new EgDataClient(),
      epicNamespace: async () => 'fn',
    })
    const candidates = await metadata.searchCandidates('Fortnite', 'epic')

    expect(candidates.some((candidate) => candidate.source === 'egdata' && candidate.id === 'd69e49517f0f4e49a39253f7b106dc27')).toBe(true)
  })

  it('retrouve automatiquement un titre Epic attaché via la recherche egdata v1', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === 'https://egdata.app/search?title=RocketLeague') {
        return new Response('<html>egw_test.key</html>', { headers: { 'content-type': 'text/html' } })
      }
      if (url.startsWith('https://api.egdata.app/v1/multisearch/offers')) {
        return jsonResponse({
          data: [{
            id: 'rocketleague1',
            namespace: 'Sugar',
            title: 'Rocket League',
            offerType: 'BASE_GAME',
            keyImages: [],
          }],
        })
      }
      return notFound()
    }))
    const client = new EgDataClient()

    const offer = await client.findByTitle('RocketLeague', (first, second) =>
      first.toLowerCase().replace(/[^a-z0-9]/g, '') === second.toLowerCase().replace(/[^a-z0-9]/g, ''),
    )

    expect(offer).toMatchObject({ title: 'Rocket League', namespace: 'Sugar' })
  })

  it('charge les vrais détails egdata après sélection, dont la description et les jaquettes', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://egdata.app/offers/d69e49517f0f4e49a39253f7b106dc27') {
        return new Response('<html><title>Fortnite | egdata.app</title>egw_test.key</html>', {
          headers: { 'content-type': 'text/html' },
        })
      }
      if (url === 'https://api.egdata.app/v1/offers/d69e49517f0f4e49a39253f7b106dc27') {
        const headers = new Headers(init?.headers)
        expect(headers.get('X-API-Key')).toBe('egw_test.key')
        expect(headers.get('Origin')).toBe('https://egdata.app')
        return jsonResponse({
          data: {
            id: 'd69e49517f0f4e49a39253f7b106dc27',
            namespace: 'fn',
            title: 'Fortnite',
            description: 'Everything you love about Fortnite.',
            offerType: 'BASE_GAME',
            keyImages: [
              { type: 'DieselGameBoxTall', url: 'https://cdn1.epicgames.com/offer/fn/cover.jpg' },
              { type: 'DieselGameBox', url: 'https://cdn1.epicgames.com/offer/fn/hero.jpg' },
            ],
          },
        })
      }
      return notFound()
    }))

    const offer = await new EgDataClient().getById('d69e49517f0f4e49a39253f7b106dc27', 'Fortnite')

    if (!offer) throw new Error('L’offre egdata sélectionnée doit être récupérée.')
    expect(offer?.description).toBe('Everything you love about Fortnite.')
    expect(egDataImages(offer, 'cover')).toContain('https://cdn1.epicgames.com/offer/fn/cover.jpg')
    expect(egDataImages(offer, 'hero')).toContain('https://cdn1.epicgames.com/offer/fn/hero.jpg')
  })

  it('télécharge le visuel bibliothèque officiel d’un jeu Steam puis le relit depuis le cache', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('library_600x900') ? imageResponse() : notFound())
    vi.stubGlobal('fetch', fetchMock)
    const service = createService()

    const first = await service.get('steam', '730', 'Counter-Strike 2', 'cover')
    const second = await service.get('steam', '730', 'Counter-Strike 2', 'cover')

    expect(first).toMatch(/^data:image\/jpeg;base64,/)
    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('supprime les images des anciennes versions, potentiellement erronées', async () => {
    const legacy = path.join(directory, 'local-' + 'a'.repeat(64) + '-cover.jpg')
    await writeFile(legacy, jpeg)
    vi.stubGlobal('fetch', vi.fn(async () => notFound()))

    await createService().get('steam', '10', 'Counter-Strike', 'cover')

    expect(await readdir(directory)).not.toContain(path.basename(legacy))
  })

  it('utilise egdata et le namespace du manifeste pour un jeu Epic, sans deviner par titre', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('https://api.egdata.app/sandboxes/ns-test/offers')) {
        return jsonResponse({
          elements: [{
            id: 'offer1',
            namespace: 'ns-test',
            title: 'Test Game',
            description: 'Un jeu de test.',
            offerType: 'BASE_GAME',
            keyImages: [{ type: 'DieselGameBoxTall', url: 'https://cdn1.epicgames.com/offer/cover.jpg' }],
          }],
        })
      }
      return url === 'https://cdn1.epicgames.com/offer/cover.jpg' ? imageResponse() : notFound()
    })
    vi.stubGlobal('fetch', fetchMock)

    const url = await createService(async () => 'ns-test').get('epic', 'TestGameApp', 'Test Game', 'cover')

    expect(url).toMatch(/^data:image\/jpeg;base64,/)
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain('https://cdn1.epicgames.com/offer/cover.jpg')
  })

  it('ne télécharge rien quand aucune correspondance fiable n’existe et ne réinterroge pas pendant 10 minutes', async () => {
    const fetchMock = vi.fn(async () => notFound())
    vi.stubGlobal('fetch', fetchMock)
    const service = createService()

    expect(await service.get('local', 'b'.repeat(64), 'Jeu Inconnu 123', 'cover')).toBeNull()
    const calls = fetchMock.mock.calls.length
    expect(await service.get('local', 'b'.repeat(64), 'Jeu Inconnu 123', 'cover')).toBeNull()
    expect(fetchMock.mock.calls.length).toBe(calls)
  })

  it('priorise une image personnalisée sur toute source automatique', async () => {
    const fetchMock = vi.fn(async () => notFound())
    vi.stubGlobal('fetch', fetchMock)
    const source = path.join(directory, 'mine.jpg')
    await writeFile(source, jpeg)
    const service = createService()

    await service.setCustom('steam', '730', 'cover', source)

    expect(await service.get('steam', '730', 'Counter-Strike 2', 'cover')).toMatch(/^data:image\/jpeg;base64,/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuse un fichier qui n’est pas une image', async () => {
    const source = path.join(directory, 'fake.jpg')
    await writeFile(source, 'pas une image')

    await expect(createService().setCustom('steam', '730', 'cover', source)).rejects.toThrow('Format d’image')
  })
})
