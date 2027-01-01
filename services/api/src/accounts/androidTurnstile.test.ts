import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { SigningKey, createHarness, TEST_ANDROID_ORIGIN, TEST_DEV_BYPASS, type Harness } from '../test/buddies'
import { accountEnvelope, bearer, requestJson } from '../test/accounts'
import { PasskeyClient } from '../test/passkeys'
import type { AppEnv } from '../types'
import { attestationProviders } from '../attestation/providers'
import { createAccountsRoutes } from './route'
import { SITEVERIFY_URL } from './turnstile'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(public ctx: DurableObjectState, public env: unknown) {}
  },
}))

const app = new Hono<AppEnv>().route('/', createAccountsRoutes()) as never
const host = 'verify.witnesswork.app'
let h: Harness
let key: SigningKey
let challenge: string
const post = (path: string, body: unknown, access?: string) =>
  requestJson(app, h.env, 'POST', path, body, {
    'cf-connecting-ip': '198.18.1.7',
    ...(access ? bearer(access) : {}),
  })
const requestChallenge = (accountPub = key.publicKey) =>
  post('/android/challenge', { accountPub })
const proof = () => ({ provider: 'android-turnstile', challenge, token: 'solution' })
const open = async (signer = key) =>
  post('/sessions', await accountEnvelope('session/open', signer, { attestation: proof() }))
const siteverify = (fields: Record<string, unknown> = {}) => {
  const request = vi.fn(async (url: string) => {
    expect(url).toBe(SITEVERIFY_URL)
    return Response.json({
      success: true, action: 'android-session', hostname: host, cdata: challenge, ...fields,
    })
  })
  vi.stubGlobal('fetch', request)
  return request
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  h = await createHarness()
  h.env.ANDROID_TURNSTILE = 'on'
  h.env.TURNSTILE_HOSTNAMES = host
  h.env.TURNSTILE_SITE_KEY = 'site'
  h.env.TURNSTILE_SECRET_KEY = 'turnstile-service-secret'
  key = await SigningKey.generate()
  siteverify()
  const issued = await requestChallenge()
  expect(issued).toMatchObject({ status: 200, body: { siteKey: 'site' } })
  challenge = (issued.body as { challenge: string }).challenge
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Android without Play services', () => {
  it('requires explicit configuration and respects a pause even after the challenge', async () => {
    expect(attestationProviders(h.env).androidTurnstile).toBe(true)
    delete h.env.ANDROID_TURNSTILE
    expect(attestationProviders(h.env).androidTurnstile).toBeUndefined()
    expect((await requestChallenge()).status).toBe(503)
    h.env.ANDROID_TURNSTILE = 'on'
    await h.kv.put('accounts:android-turnstile', 'off')
    expect((await open()).status).toBe(503)
  })

  it('binds an opaque challenge to the signed key and rejects expiration before Siteverify', async () => {
    const verify = siteverify()
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{1,255}$/)
    expect(challenge).not.toContain(key.publicKey)
    expect((await requestChallenge('invalid')).status).toBe(400)
    expect((await open(await SigningKey.generate())).status).toBe(403)
    vi.setSystemTime(Date.now() + 300_001)
    expect((await open()).status).toBe(403)
    expect(verify).not.toHaveBeenCalled()
  })

  it('verifies the signature of the account before accepting a solve', async () => {
    const verify = siteverify()
    const other = await SigningKey.generate()
    const envelope = await accountEnvelope('session/open', key, { attestation: proof() }, other)
    expect(await post('/sessions', envelope)).toMatchObject({
      status: 401, body: { error: 'bad_signature' },
    })
    expect(verify).not.toHaveBeenCalled()
  })

  it('refuses a Siteverify outage and creates no session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unavailable')))
    expect(await open()).toMatchObject({ status: 503, body: { error: 'unavailable' } })
    expect(h.accountsDb!.db.prepare('SELECT * FROM account_sessions').all()).toHaveLength(0)
  })

  it.each([
    { action: 'web-signup' }, { hostname: 'example.com' }, { cdata: 'other' }, { success: false },
  ])('checks Siteverify before creating the account: %j', async (fields) => {
    siteverify(fields)
    expect(await open()).toMatchObject({ status: 403, body: { error: 'turnstile_failed' } })
    expect(h.accountsDb!.db.prepare('SELECT * FROM accounts').all()).toHaveLength(0)
  })

  it('never grants trusted phone privileges on open or rotation, even after a second solve', async () => {
    const opened = await open()
    expect(opened).toMatchObject({ status: 201, body: { platform: 'android' } })
    const { accessToken, refreshToken, sessionId } = opened.body as Record<string, string>
    expect(await open()).toMatchObject({ status: 403, body: { reason: 'timeout-or-duplicate' } })
    const rotated = await post('/sessions/refresh', { refreshToken })
    expect(rotated.status).toBe(200)
    for (const token of [accessToken, (rotated.body as { accessToken: string }).accessToken]) {
      expect(await requestJson(app, h.env, 'GET', '/sessions', undefined, bearer(token)))
        .toMatchObject({ status: 200, body: {
          sessions: [{ sessionId, platform: 'android', method: 'android-turnstile' }],
          stepUpUntil: Date.now() + 300_000,
        } })
      for (const path of ['/handoff/open', '/approval/send'])
        expect(await post(path, {}, token)).toMatchObject({ status: 403, body: { error: 'forbidden' } })
      expect(await post('/account/rekey', {}, token))
        .toMatchObject({ status: 403, body: { error: 'session_too_new' } })
    }
  })

  it('gives a fresh signed open the web recovery window, never extended by refresh', async () => {
    const client = new PasskeyClient((method, path, body, headers) =>
      requestJson(app, h.env, method, path, body, headers)
    )
    const session = { ...(await open()).body, key }
    const ceremony = { origin: TEST_ANDROID_ORIGIN }
    const { added, passkey } = await client.register(session, { ceremony })
    expect(added.status).toBe(200)
    vi.setSystemTime(Date.now() + 300_001)
    const rotated = await post('/sessions/refresh', { refreshToken: session.refreshToken })
    session.accessToken = rotated.body.accessToken
    expect((await client.register(session, { ceremony })).added.body.error).toBe('step_up_required')
    expect((await client.stepUp(session, passkey, { ceremony })).assert.status).toBe(200)
    expect((await client.register(session, { ceremony })).added.status).toBe(200)
    expect((await post('/approval/send', {}, session.accessToken)).status).toBe(403)
  })

  it('renews only within the same assurance level, requiring a fresh challenge', async () => {
    const { accessToken, sessionId } = (await open()).body as Record<string, string>
    const renew = async (attestation: unknown, headers: Record<string, string>) =>
      requestJson(app, h.env, 'POST', '/sessions', await accountEnvelope('session/open', key, {
        attestation, renews: sessionId,
      }), { ...bearer(accessToken), ...headers })
    expect((await renew(proof(), {})).status).toBe(403)
    // Even a valid dev attestation cannot silently replace this session.
    expect((await renew(null, { 'x-ww-dev-bypass': TEST_DEV_BYPASS })).status).toBe(401)
    challenge = ((await requestChallenge()).body as { challenge: string }).challenge
    const renewed = await renew(proof(), {})
    expect(renewed.status).toBe(201)
    const token = (renewed.body as { accessToken: string }).accessToken
    expect(await requestJson(app, h.env, 'GET', '/sessions', undefined, bearer(token)))
      .toMatchObject({ status: 200, body: { stepUpUntil: null } })
    expect(await post('/approval/claim', {}, token))
      .toMatchObject({ status: 403, body: { error: 'forbidden' } })
  })

  it('shares the web sign-up budget and counts existing accounts as recoveries', async () => {
    h.env.WEB_SIGNUP_PER_IP_DAY = '1'
    h.env.WEB_RECOVERY_PER_IP_DAY = '1'
    expect((await open()).status).toBe(201)
    expect((await post('/web/signup/options', { turnstileToken: 'solution' })).status).toBe(429)
    for (const expected of [201, 429]) {
      challenge = ((await requestChallenge()).body as { challenge: string }).challenge
      expect((await open()).status).toBe(expected)
    }
  })
})
