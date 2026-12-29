import { describe, expect, it, vi } from 'vitest'
import { accessTokenKeys, signAccessToken } from '../accounts/tokens'
import { app } from '../app'
import { TEST_TOKEN_SECRET } from '../test/buddies'
import { randomId } from '../test/buddiesClient'
import { makeMemoryKv } from '../test/memoryKv'
import type { Environment } from '../types'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const fixture = async (enabled = 'true') => {
  const current = vi.fn().mockResolvedValue('snow')
  const idFromName = vi.fn((name: string) => name)
  const env = {
    ACCOUNT_TOKEN_SECRET: TEST_TOKEN_SECRET,
    APP_ATTEST_ENVIRONMENT: 'production',
    REGIONAL_WEATHER_ENABLED: enabled,
    REGIONAL_WEATHER: { idFromName, get: () => ({ current }) },
    NOTES_KV: makeMemoryKv(),
    RATE_LIMITER: { limit: async () => ({ success: true }) },
  } as unknown as Environment
  const { accessToken } = await signAccessToken((await accessTokenKeys(env))!, {
    accountId: randomId(),
    sessionId: randomId(),
    platform: 'ios',
  })
  const request = (cf?: unknown, auth = true) => {
    const raw = new Request(
      'https://api.witnesswork.app/app/v1/weather?lat=10&lon=20',
      {
        headers: {
          ...(auth && { authorization: `Bearer ${accessToken}` }),
          'cf-connecting-ip': '192.0.2.1',
          'cf-iplatitude': '10',
          'cf-iplongitude': '20',
        },
      }
    )
    return app.fetch(Object.assign(raw, { cf }), env)
  }
  const config = async () =>
    (await app.request('/app/v1/config', {}, env)).json()
  return { current, idFromName, env, request, config }
}

const location = {
  latitude: '48.72561',
  longitude: '-123.10483',
  country: 'CA',
}

describe('GET /app/v1/weather', () => {
  it('requires a bearer session before looking up weather', async () => {
    const { current, request } = await fixture()
    expect((await request(location, false)).status).toBe(401)
    expect(current).not.toHaveBeenCalled()
  })

  it('only advertises and serves weather when explicitly enabled outside dev', async () => {
    const { request, current, config, env } = await fixture('false')
    expect(await config()).not.toHaveProperty('regionalWeather')
    expect(await (await request(location)).json()).toEqual({ weather: null })
    env.REGIONAL_WEATHER_ENABLED = 'true'
    expect(await config()).toHaveProperty('regionalWeather', true)
    env.APP_ATTEST_ENVIRONMENT = 'development'
    expect(await config()).not.toHaveProperty('regionalWeather')
    expect(current).not.toHaveBeenCalled()
  })

  it('passes only whole degrees from cf to one shared object, not the caller or query', async () => {
    const { current, idFromName, request } = await fixture()
    const result = await request(location)
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(await result.json()).toEqual({ weather: 'snow' })
    expect(current).toHaveBeenCalledWith(49, -123)
    expect(idFromName).toHaveBeenCalledWith('locationforecast')
    current.mockRejectedValueOnce(new Error('unavailable'))
    expect(await (await request(location)).json()).toEqual({ weather: null })
  })

  it('does not use client-supplied coordinates for missing or invalid locations', async () => {
    const { request, current } = await fixture()
    for (const cf of [
      undefined,
      { ...location, country: 'T1' },
      { ...location, latitude: '90.01' },
      { ...location, longitude: '-181' },
      { ...location, latitude: ' ' },
      { ...location, longitude: '12junk' },
    ]) {
      expect(await (await request(cf)).json()).toEqual({ weather: null })
    }
    expect(current).not.toHaveBeenCalled()
  })
})
