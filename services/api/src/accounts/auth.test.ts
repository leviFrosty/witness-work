import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../types'
import { createHarness, type Harness } from '../test/buddies'
import { bearer, openTestSession, postJson } from '../test/accounts'
import { makeMemoryKv } from '../test/memoryKv'
import {
  accountOf,
  bearerOrLegacy,
  bearerToken,
  requireAccount,
  resetAccountStatusCache,
} from './auth'
import { isLegacyAuthEnabled } from './legacySwitch'
import { accountsDb, setAccountStatus } from './store'
import { createAccountsRoutes } from './route'
import { accountProofs } from './schema'
import { createSession } from './sessionStore'
import { accessTokenKeys, signAccessToken } from './tokens'
import { reserveProof } from '../test/proofGuard'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: DurableObjectState
    env: unknown
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

const START = Date.UTC(2026, 9, 15, 12)
const accounts = createAccountsRoutes() as never

/** A route group the way a later feature would gate itself. */
const probe = new Hono<AppEnv>()
probe.post('/bearer', requireAccount(), (c) => c.json(accountOf(c)))
probe.post('/live', requireAccount({ requireLiveSession: true }), (c) =>
  c.json(accountOf(c))
)
probe.post('/active', requireAccount({ requireActive: true }), (c) =>
  c.json(accountOf(c))
)
probe.post('/either', async (c) =>
  bearerOrLegacy(c, {
    bearer: async (account) => c.json({ via: 'bearer', ...account }),
    legacy: async () => c.json({ via: 'legacy' }),
  })
)

let h: Harness

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
  resetAccountStatusCache()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const call = (path: string, headers: Record<string, string> = {}) =>
  postJson(probe as never, h.env, path, {}, headers)

describe('requireAccount', () => {
  it('hands the route the token’s account and session', async () => {
    const session = await openTestSession(accounts, h.env)
    const response = await call('/bearer', bearer(session.accessToken))
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      accountId: session.accountId,
      sessionId: session.sessionId,
      platform: 'dev',
      keyEpoch: 0,
      // The session sent none; the token says so (`cap`).
      capabilities: [],
    })
  })

  it('refuses a missing, malformed, or expired token with 401', async () => {
    const session = await openTestSession(accounts, h.env)
    for (const headers of [
      {},
      { authorization: '' },
      { authorization: session.accessToken },
      { authorization: `Basic ${session.accessToken}` },
      { authorization: `Bearer ${session.accessToken}x` },
      { authorization: 'Bearer' },
    ]) {
      const response = await call('/bearer', headers)
      expect(response.status, JSON.stringify(headers)).toBe(401)
      expect(response.body).toEqual({
        ok: false,
        error: 'unauthorized',
        code: 'unauthorized',
      })
      expect(response.headers.get('www-authenticate')).toBe(
        'Bearer error="invalid_token"'
      )
    }
    vi.setSystemTime(START + 15 * 60_000)
    expect((await call('/bearer', bearer(session.accessToken))).status).toBe(401)
  })

  it('refuses a suspended account only when the route asks', async () => {
    const session = await openTestSession(accounts, h.env)
    expect((await call('/active', bearer(session.accessToken))).status).toBe(200)
    await setAccountStatus(
      accountsDb(h.env.ACCOUNTS_DB!),
      session.accountId,
      'suspended',
      'report'
    )
    // Cached for 30 seconds per isolate.
    expect((await call('/active', bearer(session.accessToken))).status).toBe(200)
    vi.setSystemTime(START + 30_000)
    const refused = await call('/active', bearer(session.accessToken))
    expect(refused.status).toBe(403)
    expect(refused.body.code).toBe('suspended')
    // A suspended account still gets through routes that don't ask.
    expect((await call('/bearer', bearer(session.accessToken))).status).toBe(200)
  })

  it('keeps ordinary bearer requests stateless before reservation', async () => {
    const session = await openTestSession(accounts, h.env)
    const queries = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')
    expect((await call('/bearer', bearer(session.accessToken))).status).toBe(200)
    expect(queries).not.toHaveBeenCalled()
  })

  it('keeps committed v2 bearer requests stateless while checking pg:true v1 tokens', async () => {
    const v1 = await openTestSession(accounts, h.env)
    const advance = reserveProof(h, v1.accountId)
    const guarded = await openTestSession(accounts, h.env, v1.key)
    const queries = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')

    // Guarded v1 token (pg:true) checks D1 before commit -> 200 (1 D1 read).
    expect((await call('/bearer', bearer(guarded.accessToken))).status).toBe(200)
    expect(queries).toHaveBeenCalledTimes(1)

    advance()
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const keys = (await accessTokenKeys(h.env))!
    const credential = { generation: 1, publicKey: 'auth-test-v2-key' }
    await db
      .insert(accountProofs)
      .values({
        ...credential,
        accountId: v1.accountId,
        minimumVersion: 2,
        keyEpoch: 0,
        committedAt: new Date(),
      })
      .run()

    // Guarded v1 token (pg:true) checks D1 after commit -> 426.
    queries.mockClear()
    expect((await call('/bearer', bearer(guarded.accessToken))).status).toBe(426)
    expect(queries).toHaveBeenCalledTimes(1)

    // Committed v2 token stays stateless (0 D1 reads) on ordinary bearer routes.
    const issued = await createSession(db, keys.current, {
      accountId: v1.accountId,
      accountPub: v1.key.publicKey,
      keyEpoch: 0,
      platform: 'dev',
      method: 'dev',
      device: null,
      verifiedProof: credential,
    })
    const v2 = await signAccessToken(keys, {
      accountId: v1.accountId,
      sessionId: issued!.session.id,
      platform: 'dev',
      keyEpoch: 0,
      proofVersion: 2,
    })
    queries.mockClear()
    expect((await call('/bearer', bearer(v2.accessToken))).status).toBe(200)
    expect(queries).not.toHaveBeenCalled()

    // Live-session route checks D1 authoritatively for v2 (1 uncached read per call).
    for (const count of [1, 2]) {
      expect((await call('/live', bearer(v2.accessToken))).status).toBe(200)
      expect(queries).toHaveBeenCalledTimes(count)
    }

    // Token/session version mismatch returns 401 (never a sticky 426).
    const mismatchedClaim = await signAccessToken(keys, {
      accountId: v1.accountId,
      sessionId: v1.sessionId,
      platform: 'dev',
      keyEpoch: 0,
      proofVersion: 2,
    })
    expect((await call('/live', bearer(mismatchedClaim.accessToken))).status).toBe(401)
    const downgradedClaim = await signAccessToken(keys, {
      accountId: v1.accountId,
      sessionId: issued!.session.id,
      platform: 'dev',
      keyEpoch: 0,
    })
    expect((await call('/live', bearer(downgradedClaim.accessToken))).status).toBe(401)

    // Rotated proof key epoch refuses stale v2 tokens on live routes with key_changed.
    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET key_epoch = 1 WHERE account_id = ?')
      .run(v1.accountId)
    const rotated = await call('/live', bearer(v2.accessToken))
    expect(rotated.status).toBe(401)
    expect(rotated.body).toMatchObject({ code: 'unauthorized', reason: 'key_changed' })

    // Missing committed proof row on a v2 session returns 401 (never sticky 426).
    h.accountsDb!.db
      .prepare('DELETE FROM account_proofs WHERE account_id = ?')
      .run(v1.accountId)
    expect((await call('/live', bearer(v2.accessToken))).status).toBe(401)
  })

  it('checks a live session and its proof minimum in one uncached read', async () => {
    const session = await openTestSession(accounts, h.env)
    const queries = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')
    for (const count of [1, 2]) {
      expect((await call('/live', bearer(session.accessToken))).status).toBe(200)
      expect(queries).toHaveBeenCalledTimes(count)
    }
  })

  it('reads the token from the header only', () => {
    expect(bearerToken('Bearer a.b.c')).toBe('a.b.c')
    expect(bearerToken('bearer  a.b.c ')).toBe('a.b.c')
    expect(bearerToken('Bearer a b')).toBeNull()
    expect(bearerToken(undefined)).toBeNull()
  })
})

describe('bearerOrLegacy', () => {
  it('takes a request with Authorization as bearer, never as legacy', async () => {
    const session = await openTestSession(accounts, h.env)
    const ok = await call('/either', bearer(session.accessToken))
    expect(ok.body).toMatchObject({ via: 'bearer', accountId: session.accountId })
    const bad = await call('/either', bearer('not-a-token'))
    expect(bad.status).toBe(401)
    const empty = await call('/either', { authorization: '' })
    expect(empty.status).toBe(401)
  })

  it('serves a legacy request while the switch is on, and 426 once it’s off', async () => {
    expect((await call('/either')).body).toEqual({ via: 'legacy' })
    await h.kv.put('auth:legacy', 'off')
    const refused = await call('/either')
    expect(refused.status).toBe(426)
    expect(refused.body).toEqual({
      ok: false,
      error: 'upgrade_required',
      code: 'upgrade_required',
    })
    expect(refused.headers.get('retry-after')).toBeNull()
    // Bearer requests don't care.
    const session = await openTestSession(accounts, h.env)
    expect((await call('/either', bearer(session.accessToken))).status).toBe(200)
  })
})

describe('the legacy switch', () => {
  const read = async (kv: string | null, AUTH_LEGACY?: string) => {
    const store = makeMemoryKv()
    if (kv != null) await store.put('auth:legacy', kv)
    return isLegacyAuthEnabled({ NOTES_KV: store, AUTH_LEGACY })
  }

  it('is on unless KV or the var says off', async () => {
    expect(await read(null)).toBe(true)
    expect(await read('off')).toBe(false)
    expect(await read(' OFF ')).toBe(false)
    expect(await read('false')).toBe(false)
    expect(await read('on', 'off')).toBe(true)
    expect(await read(null, 'off')).toBe(false)
    expect(await read('garbage', 'off')).toBe(false)
    expect(await read('garbage')).toBe(true)
    expect(await read(null, 'on')).toBe(true)
  })

  it('counts a failed KV read as off, whatever the var says (ADR 0038 §11)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failing = {
      get: async () => {
        throw new Error('kv down')
      },
    }
    expect(await isLegacyAuthEnabled({ NOTES_KV: failing, AUTH_LEGACY: 'off' })).toBe(false)
    expect(await isLegacyAuthEnabled({ NOTES_KV: failing, AUTH_LEGACY: 'on' })).toBe(false)
    expect(await isLegacyAuthEnabled({ NOTES_KV: failing })).toBe(false)
  })
})
