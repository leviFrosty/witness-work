import { afterEach, describe, expect, it, vi } from 'vitest'
import { app } from '../app'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))
const apple = vi.hoisted(() => vi.fn<typeof fetch>())
vi.mock('./apple', async (importOriginal) => {
  const original = await importOriginal<typeof import('./apple')>()
  return {
    ...original,
    lookupRelease: (country: string) => original.lookupRelease(country, apple),
  }
})

const listing = {
  trackId: 6469723047,
  bundleId: 'com.leviwilkerson.jwtime',
  kind: 'software',
  version: '1.52.1',
  currentVersionReleaseDate: '2026-12-16T16:47:32Z',
  minimumOsVersion: '16.4',
}
const release = {
  version: '1.52.1',
  releasedAt: '2026-12-16T16:47:32Z',
  minimumOsVersion: '16.4',
}
const request = (query: string, success = true) =>
  app.fetch(
    new Request(`https://api.witnesswork.app/app/v1/ios-release?${query}`),
    { RATE_LIMITER: { limit: async () => ({ success }) } } as never,
    { waitUntil: vi.fn() } as never
  )

afterEach(() => {
  apple.mockReset()
  vi.unstubAllGlobals()
})

describe('GET /app/v1/ios-release', () => {
  it.each([
    '',
    'country=',
    'country=US&country=GB',
    'country=U1',
    'country=ZZ',
    'country=ZZZ',
    'country=US%20',
  ])('rejects %s before lookup', async (query) => {
    const response = await request(query)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'invalid_country' })
    expect(apple).not.toHaveBeenCalled()
  })

  it('limits requests before contacting Apple', async () => {
    expect((await request('country=US', false)).status).toBe(429)
    expect(apple).not.toHaveBeenCalled()
  })

  it('shares a bounded cache by storefront only, including StoreKit aliases', async () => {
    const entries = new Map<string, Response>()
    vi.stubGlobal('caches', {
      default: {
        match: async (key: Request) => entries.get(key.url)?.clone(),
        put: async (key: Request, response: Response) =>
          entries.set(key.url, response),
      },
    })
    apple
      .mockResolvedValueOnce(
        Response.json({ resultCount: 1, results: [listing] })
      )
      .mockResolvedValueOnce(Response.json({ resultCount: 0, results: [] }))
    const response = await request('country=USA&ignored=yes')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('s-maxage=1800')
    expect(await response.json()).toEqual(release)
    expect(await (await request('country=us')).json()).toEqual(release)
    const missing = await request('country=GBR')
    expect(missing.status).toBe(200)
    expect(missing.headers.get('cache-control')).toContain('s-maxage=300')
    expect(await missing.json()).toEqual({ version: null })
    expect(apple.mock.calls.map(([url]) => url)).toEqual([
      'https://itunes.apple.com/lookup?id=6469723047&country=us',
      'https://itunes.apple.com/lookup?id=6469723047&country=gb',
    ])
    expect(apple.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([
    { trackId: 1 },
    { bundleId: 'other' },
    { kind: 'song' },
    { version: 'bad' },
    { minimumOsVersion: null },
    { currentVersionReleaseDate: '2026-02-31T01:00:00Z' },
  ])('rejects invalid listing %j', async (fields) => {
    apple.mockResolvedValueOnce(
      Response.json({ resultCount: 1, results: [{ ...listing, ...fields }] })
    )
    expect((await request('country=US')).status).toBe(502)
  })

  it('returns only a normalized storefront for a device lookup on Worker refusal', async () => {
    apple.mockResolvedValueOnce(new Response(null, { status: 403 }))
    const response = await request('country=CAN')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('s-maxage=300')
    expect(await response.json()).toEqual({ lookupCountry: 'ca' })
  })

  it('does not cache failures or mistake them for missing listings', async () => {
    const put = vi.fn()
    vi.stubGlobal('caches', { default: { match: async () => undefined, put } })
    apple
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response('not JSON'))
      .mockResolvedValueOnce(Response.json({ resultCount: 1, results: [] }))
      .mockResolvedValueOnce(new Response(' '.repeat(131073)))
    for (let attempt = 0; attempt < 6; attempt++) {
      const response = await request('country=US')
      expect(response.status).toBe(502)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toMatchObject({
        code: 'ios_release_unavailable',
      })
    }
    expect(put).not.toHaveBeenCalled()
  })
})
