import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RegionalWeather } from './forecastDO'
import { HOUR, hourlyWeather } from './forecast'

const upstream = vi.hoisted(() => {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
})
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(readonly ctx: DurableObjectState) {}
  },
}))

const start = Date.UTC(2026, 11, 28, 11)
const at = (hours: number) => new Date(start + hours * HOUR)
const body = (...symbols: string[]) => ({
  geometry: { coordinates: [1, 2, 3] },
  properties: {
    timeseries: symbols.map((symbol_code, index) => ({
      time: at(index).toISOString(),
      data: {
        instant: { details: { wind_speed: index === 6 ? 18 : 2 } },
        next_1_hours: { summary: { symbol_code } },
      },
    })),
  },
})

const cache = new Map<string, unknown>()
const instance = () =>
  new RegionalWeather(
    {
      storage: {
        kv: {
          get: (key: string) => structuredClone(cache.get(key)),
          put: (key: string, value: unknown) =>
            cache.set(key, structuredClone(value)),
        },
      },
    } as never,
    {} as never
  )

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(start)
  upstream.mockReset()
  cache.clear()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('regional forecast', () => {
  it('maps only recognized hourly symbols to effects, including blowing snow', () => {
    const hours = hourlyWeather(
      body(
        'fair_day',
        'partlycloudy_night',
        'fog',
        'lightrainshowers_polartwilight',
        'sleetandthunder',
        'snow',
        'heavysnow',
        'unknown'
      )
    )
    expect(Object.values(hours)).toEqual([
      'clear',
      'cloudy',
      'fog',
      'rain',
      'thunder',
      'snow',
      'blizzard',
    ])
  })

  it('sends only the grid and fixed headers and never caches raw forecasts', async () => {
    upstream.mockResolvedValueOnce(Response.json(body('cloudy')))
    expect(await instance().current(45.8, 33)).toBeNull()
    expect(await instance().current(46, 33)).toBe('cloudy')
    expect(upstream).toHaveBeenCalledTimes(1)
    const [url, options] = upstream.mock.calls[0]
    expect(String(url)).toBe(
      'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=46&lon=33'
    )
    expect(options?.headers).toEqual({
      'User-Agent': 'WitnessWork/1.0 https://witnesswork.app',
      'Accept-Encoding': 'gzip',
      'CF-Connecting-IP': '0.0.0.0',
    })
    expect([...cache.keys()]).toEqual([
      'requests',
      expect.stringMatching(/^[a-f0-9]{64}$/),
    ])
    expect([...cache.values()][1]).toEqual({
      refreshAfter: start + 3 * HOUR,
      hours: { [start]: 'cloudy' },
    })
  })

  it('reserves a grid before I/O, honors Expires across restarts and selects the current hour after 304', async () => {
    const modified = at(-1).toUTCString()
    upstream
      .mockResolvedValueOnce(
        Response.json(body('rain', 'fair', 'fog', 'snow', 'cloudy'), {
          headers: { Expires: at(4).toUTCString(), 'Last-Modified': modified },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
    const forecasts = instance()
    await Promise.all([forecasts.current(1, 2), forecasts.current(1, 2)])
    vi.setSystemTime(at(3))
    expect(await instance().current(1, 2)).toBe('snow')
    expect(upstream).toHaveBeenCalledTimes(1)
    vi.setSystemTime(at(4))
    expect(await forecasts.current(1, 2)).toBe('cloudy')
    expect(upstream.mock.calls[1][1]?.headers).toMatchObject({
      'If-Modified-Since': modified,
    })
    vi.setSystemTime(at(5))
    expect(await forecasts.current(1, 2)).toBeNull()
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it('shares a rolling budget across all grids and counts redirects', async () => {
    upstream
      .mockResolvedValueOnce(Response.redirect('https://api.met.no/new'))
      .mockImplementation(async () => Response.json(body('fog')))
    for (let longitude = 1; longitude <= 8; longitude++)
      await instance().current(3, longitude)
    expect(upstream).toHaveBeenCalledTimes(6)
    expect(String(upstream.mock.calls[1][0])).toBe(
      'https://api.met.no/new?lat=3&lon=1'
    )
    vi.setSystemTime(start + 1000)
    expect(await instance().current(3, 8)).toBe('fog')
  })

  it('pauses every grid on 429 and does not retry the same grid within three hours', async () => {
    upstream
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
      )
      .mockResolvedValueOnce(Response.json(body('fog')))
    expect(await instance().current(3, 4)).toBeNull()
    vi.setSystemTime(start + 90_000)
    expect(await instance().current(3, 5)).toBeNull()
    vi.setSystemTime(start + 120_000)
    expect(await instance().current(3, 4)).toBeNull()
    expect(await instance().current(3, 5)).toBe('fog')
    expect(upstream).toHaveBeenCalledTimes(2)
  })

  it('fails closed on provider errors, unknown hosts and invalid data', async () => {
    upstream
      .mockRejectedValueOnce(new Error('private error'))
      .mockResolvedValueOnce(Response.redirect('https://example.org/'))
      .mockResolvedValueOnce(Response.json({ error: 'unexpected body' }))
    for (const longitude of [1, 2, 3])
      expect(await instance().current(0, longitude)).toBeNull()
    expect(upstream).toHaveBeenCalledTimes(3)
  })
})
