import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APP_CONFIG_MIN_INTERVAL_MS,
  createAppConfigCheck,
  fetchAppConfig,
  requireUpdateFromServer,
  useUpdateRequired,
} from '@/lib/appUpdate/updateRequired'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/http/online', () => ({ isKnownOffline: () => false }))

beforeEach(() => {
  useUpdateRequired.setState({ required: null })
})

function setup(minAppVersion: string | null = null) {
  const clock = { now: 1_000_000 }
  const config = { minAppVersion, fail: false }
  const fetchConfig = vi.fn(async () => {
    if (config.fail) throw new Error('offline')
    return { minAppVersion: config.minAppVersion }
  })
  const check = createAppConfigCheck({
    fetchConfig,
    currentVersion: () => '1.40.0',
    now: () => clock.now,
  })
  return { clock, config, fetchConfig, check }
}

describe('the app config check', () => {
  it('blocks below the minimum version, and lifts when it comes down', async () => {
    const { clock, config, check } = setup('1.42.0')
    await check()
    expect(useUpdateRequired.getState().required).toEqual({
      source: 'config',
      currentVersion: '1.40.0',
      minVersion: '1.42.0',
    })
    config.minAppVersion = '1.39.0'
    clock.now += APP_CONFIG_MIN_INTERVAL_MS
    await check()
    expect(useUpdateRequired.getState().required).toBeNull()
  })

  it('asks at most once a minute, sharing a request in flight', async () => {
    const { clock, fetchConfig, check } = setup()
    await Promise.all([check(), check()])
    await check()
    expect(fetchConfig).toHaveBeenCalledTimes(1)
    clock.now += APP_CONFIG_MIN_INTERVAL_MS - 1
    await check()
    expect(fetchConfig).toHaveBeenCalledTimes(1)
    await check({ force: true })
    expect(fetchConfig).toHaveBeenCalledTimes(2)
  })

  it('changes nothing when the config can’t be read', async () => {
    const { clock, config, check } = setup('1.42.0')
    await check()
    config.fail = true
    clock.now += APP_CONFIG_MIN_INTERVAL_MS
    await expect(check()).resolves.toBeUndefined()
    expect(useUpdateRequired.getState().required?.source).toBe('config')

    useUpdateRequired.setState({ required: null })
    clock.now += APP_CONFIG_MIN_INTERVAL_MS
    await check()
    expect(useUpdateRequired.getState().required).toBeNull()
  })

  it('asks again right after a read that failed', async () => {
    const { config, fetchConfig, check } = setup('1.42.0')
    config.fail = true
    await check()
    expect(useUpdateRequired.getState().required).toBeNull()

    config.fail = false
    await check()
    expect(fetchConfig).toHaveBeenCalledTimes(2)
    expect(useUpdateRequired.getState().required?.source).toBe('config')
  })

  it('never lifts a block from a 426', async () => {
    const { check } = setup(null)
    requireUpdateFromServer('1.40.0')
    await check()
    expect(useUpdateRequired.getState().required).toEqual({
      source: 'server',
      currentVersion: '1.40.0',
      minVersion: null,
    })
  })

  it('keeps the minimum version the config named when a 426 follows', async () => {
    const { check } = setup('1.42.0')
    await check()
    requireUpdateFromServer('1.40.0')
    expect(useUpdateRequired.getState().required).toEqual({
      source: 'server',
      currentVersion: '1.40.0',
      minVersion: '1.42.0',
    })
  })
})

describe('fetchAppConfig', () => {
  it('reads whether iCloud and Google Drive folders may start sealing', async () => {
    const read = (body: unknown) =>
      fetchAppConfig(
        'https://api.example/app/v1/config',
        answer(body) as unknown as typeof fetch
      )
    await expect(
      read({ ok: true, platformSync: { sealing: true } })
    ).resolves.toMatchObject({ platformSealing: true })
    await expect(
      read({ ok: true, platformSync: { sealing: false } })
    ).resolves.toMatchObject({ platformSealing: false })
    expect(await read({ ok: true })).not.toHaveProperty('platformSealing')
  })

  const answer = (body: unknown, status = 200) =>
    vi.fn(async () => Response.json(body, { status }))

  it('reads minAppVersion, or none', async () => {
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({ ok: true, minAppVersion: '1.42.0' }) as unknown as typeof fetch
      )
    ).resolves.toEqual({ minAppVersion: '1.42.0', sync: null })
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({ ok: true }) as unknown as typeof fetch
      )
    ).resolves.toEqual({ minAppVersion: null, sync: null })
  })

  it.each([true, false, 'true', null])(
    'only enables regional weather on explicit true (%s)',
    async (regionalWeather) => {
      const config = await fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({ ok: true, regionalWeather }) as unknown as typeof fetch
      )
      expect(config.regionalWeather).toBe(
        regionalWeather === true ? true : undefined
      )
    }
  )

  it("reads Cloud Sync's switches", async () => {
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({
          ok: true,
          sync: { enabled: true, entitlement: 'everyone', changes: true },
        }) as unknown as typeof fetch
      )
    ).resolves.toEqual({
      minAppVersion: null,
      sync: { enabled: true, entitlement: 'everyone', changes: true },
    })
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({
          ok: true,
          sync: { enabled: false, entitlement: 'odd' },
        }) as unknown as typeof fetch
      )
    ).resolves.toEqual({
      minAppVersion: null,
      sync: { enabled: false, entitlement: 'supporter', changes: false },
    })
  })

  it("reads web sign-up's switch and Turnstile's site key", async () => {
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({
          ok: true,
          webSignup: {
            enabled: true,
            turnstileSiteKey: '1x00000000000000000000AA',
          },
        }) as unknown as typeof fetch
      )
    ).resolves.toEqual({
      minAppVersion: null,
      sync: null,
      webSignup: {
        enabled: true,
        turnstileSiteKey: '1x00000000000000000000AA',
      },
    })
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({
          ok: true,
          webSignup: { enabled: false, turnstileSiteKey: '' },
        }) as unknown as typeof fetch
      )
    ).resolves.toEqual({
      minAppVersion: null,
      sync: null,
      webSignup: { enabled: false, turnstileSiteKey: null },
    })
  })

  it("reads Buddies' caps, and skips caps that aren't counts", async () => {
    const read = (buddies: unknown) =>
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({ ok: true, buddies }) as unknown as typeof fetch
      ).then((config) => config.buddies)
    await expect(read({ maxBuddies: 50, maxOpenInvites: 5 })).resolves.toEqual({
      maxBuddies: 50,
      maxOpenInvites: 5,
    })
    for (const buddies of [
      null,
      { maxBuddies: 50 },
      { maxBuddies: 0, maxOpenInvites: 5 },
      { maxBuddies: 50, maxOpenInvites: 2.5 },
      { maxBuddies: '50', maxOpenInvites: 5 },
    ])
      await expect(read(buddies)).resolves.toBeUndefined()
  })

  it('passes Buddies’ caps on to the app', async () => {
    const onConfig = vi.fn()
    const buddies = { maxBuddies: 20, maxOpenInvites: 3 }
    await createAppConfigCheck({
      fetchConfig: async () => ({ minAppVersion: null, buddies }),
      currentVersion: () => '1.40.0',
      now: () => 0,
      onConfig,
    })()
    expect(onConfig).toHaveBeenCalledWith({
      minAppVersion: null,
      sync: null,
      buddies,
    })
  })

  it("reads the visitor's country and region", async () => {
    const read = (body: Record<string, unknown>) =>
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({ ok: true, ...body }) as unknown as typeof fetch
      ).then((config) => config.location)
    await expect(read({ country: 'CA', regionCode: 'MB' })).resolves.toEqual({
      country: 'CA',
      regionCode: 'MB',
    })
    await expect(read({ country: 'us', regionCode: 'tx' })).resolves.toEqual({
      country: 'US',
      regionCode: 'TX',
    })
    await expect(read({ country: 'CA', regionCode: null })).resolves.toEqual({
      country: 'CA',
      regionCode: null,
    })

    for (const country of [null, 'XX', 'T1', 'CAN', 7]) {
      await expect(read({ country, regionCode: 'MB' })).resolves.toEqual({
        country: null,
        regionCode: null,
      })
    }
    await expect(read({ country: 'CA', regionCode: 'M B' })).resolves.toEqual({
      country: 'CA',
      regionCode: null,
    })

    await expect(read({})).resolves.toBeUndefined()
  })

  it('asks for Cloud Sync for everyone', async () => {
    const fetchImpl = answer({ ok: true })
    await fetchAppConfig(
      'https://api.test/app/v1/config',
      fetchImpl as unknown as typeof fetch
    )
    expect((fetchImpl.mock.calls[0] as unknown[])[0]).toBe(
      'https://api.test/app/v1/config?capabilities=sync-everyone'
    )
  })

  it('throws on an answer that isn’t the config', async () => {
    await expect(
      fetchAppConfig(
        'https://api.test/app/v1/config',
        answer({ minAppVersion: '9.0.0' }) as unknown as typeof fetch
      )
    ).rejects.toThrow()
  })
})
