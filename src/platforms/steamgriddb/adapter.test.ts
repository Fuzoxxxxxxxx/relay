import { describe, expect, it, vi } from 'vitest'
import { SteamGridDbClient } from './adapter'

describe('SteamGridDbClient', () => {
  it('récupère les jaquettes même sans correspondance exacte de dimensions', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL) =>
      new Response(JSON.stringify({
        success: true,
        data: [{
          url: 'https://cdn2.steamgriddb.com/grid/123456.png',
          score: 10,
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    ))
    const client = new SteamGridDbClient(async () => 'ABCDEFGHIJKLMNOP')

    const images = await client.listImages(730, 'cover')

    expect(images).toEqual(['https://cdn2.steamgriddb.com/grid/123456.png'])
  })
})
