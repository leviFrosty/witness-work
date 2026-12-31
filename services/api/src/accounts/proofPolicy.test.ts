import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHarness, randomId, TEST_DEV_BYPASS, type Harness } from '../test/buddies'
import { accountEnvelope, bearer, liveTicket, openTestSession, postJson, requestJson } from '../test/accounts'
import { reserveProof } from '../test/proofGuard'
import { issueTicket } from './passkeyTokens'
import { createAccountsRoutes } from './route'
import { admitLiveTicket } from './liveTickets'
import { accountProofs } from './schema'
import { accountsDb, changes } from './store'
import { createSession, isSessionLive, prepareSession } from './sessionStore'
import { ACCESS_TOKEN_SECONDS, IAT_SKEW_SECONDS, accessTokenKeys, verifyAccessToken } from './tokens'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(public ctx: DurableObjectState, public env: unknown) {}
  },
}))

const app = createAccountsRoutes() as never
let h: Harness
beforeEach(async () => { h = await createHarness() })

const post = (path: string, body: unknown, headers?: Record<string, string>) =>
  postJson(app, h.env, path, body, headers)
const info = (token: string) => requestJson(app, h.env, 'GET', '/account', undefined, bearer(token))

// Simulate a committed credential directly in the test database. No public
// operation is allowed to create this state yet.
const credential = { generation: 1, publicKey: 'test-public-key' }
const commit = (accountId: string) =>
  accountsDb(h.env.ACCOUNTS_DB!).insert(accountProofs).values({
    ...credential, accountId, minimumVersion: 2, keyEpoch: 0, committedAt: new Date(),
  }).run()

describe('committed account proof version', () => {
  it('drains unguarded tokens before commit and guards refreshes during staging', async () => {
    const a = await openTestSession(app, h.env)
    const keys = (await accessTokenKeys(h.env))!
    expect((await verifyAccessToken(keys, a.accessToken))?.proofGuard).toBeUndefined()
    await expect(commit(a.accountId)).rejects.toThrow()
    const advance = reserveProof(h, a.accountId)
    const renewed = await post('/sessions/refresh', { refreshToken: a.refreshToken })
    const { accessToken } = renewed.body as { accessToken: string }
    expect(await verifyAccessToken(keys, accessToken)).toMatchObject({ proofGuard: true })
    expect((await post('/backup/list', {}, bearer(accessToken))).status).toBe(200)
    const boundary = advance(ACCESS_TOKEN_SECONDS + 2 * IAT_SKEW_SECONDS)
    await expect(commit(a.accountId)).rejects.toThrow()
    expect(await verifyAccessToken(keys, a.accessToken, boundary)).toBeNull()
    advance(1)
    await commit(a.accountId)
    expect((await post('/backup/list', {}, bearer(accessToken))).status).toBe(426)
  })

  it('refuses the old key, existing bearer, refresh and outstanding ticket for that account only', async () => {
    const original = await openTestSession(app, h.env)
    const advance = reserveProof(h, original.accountId)
    const a = await openTestSession(app, h.env, original.key)
    const b = await openTestSession(app, h.env)
    const ticket = await liveTicket(app, h.env, a, 'sync', randomId().slice(0, 16))
    const sessions = () => h.accountsDb!.db.prepare('SELECT * FROM account_sessions ORDER BY id').all()
    const before = sessions()
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    expect(await isSessionLive(db, a.accountId, a.sessionId)).toBe(true)
    await expect(commit(a.accountId)).rejects.toThrow()
    advance()
    await commit(a.accountId)
    expect(await isSessionLive(db, a.accountId, a.sessionId)).toBe(false)
    await h.kv.put('auth:legacy', 'on')
    const signed = await accountEnvelope('session/open', a.key, { capabilities: ['pq-v2'] })
    const responses = [
      await info(a.accessToken),
      await post('/backup/list', {}, bearer(a.accessToken)),
      await post('/backup/list', await accountEnvelope('backup/list', a.key)),
      await post('/sessions', signed, { 'x-ww-dev-bypass': TEST_DEV_BYPASS }),
      await post('/sessions/refresh', { refreshToken: a.refreshToken, capabilities: ['pq-v2'] }),
    ]
    for (const response of responses) {
      expect(response.status).toBe(426)
      expect(response.body).toMatchObject({ code: 'upgrade_required' })
    }
    const admitted = await admitLiveTicket(h.env, ticket, 'sync')
    expect(admitted).toMatchObject({ ok: false, response: { status: 426 } })
    expect(sessions()).toEqual(before)
    expect((await info(b.accessToken)).status).toBe(200)
    expect((await post('/sessions/refresh', { refreshToken: b.refreshToken })).status).toBe(200)
  })

  it('checks the credential inside the insert and retains the verified version on refresh', async () => {
    const a = await openTestSession(app, h.env)
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const keys = (await accessTokenKeys(h.env))!
    const input = {
      accountId: a.accountId, accountPub: a.key.publicKey, keyEpoch: 0,
      platform: 'dev', method: 'dev', device: null,
    } as const
    reserveProof(h, a.accountId)()
    const stale = await prepareSession(db, keys.current, input)
    await commit(a.accountId)
    expect(changes((await db.batch(stale.statements))[0])).toBe(0)
    expect(await createSession(db, keys.current, {
      ...input, verifiedProof: { ...credential, generation: 2 },
    })).toBeNull()
    const issued = await createSession(db, keys.current, { ...input, verifiedProof: credential })
    const refreshed = await post('/sessions/refresh', { refreshToken: issued!.refreshToken, capabilities: [] })
    expect(refreshed.status).toBe(200)
    const { accessToken } = refreshed.body as { accessToken: string }
    expect(await verifyAccessToken(keys, accessToken)).toMatchObject({ proofVersion: 2, keyEpoch: 0 })
    expect((await info(accessToken)).status).toBe(200)
    const exported = await requestJson(app, h.env, 'GET', '/account/export', undefined, bearer(accessToken))
    expect(exported.body).toMatchObject({
      account: { proof: { minimumVersion: 2, generation: 1 } },
      sessions: expect.arrayContaining([expect.objectContaining({ proofVersion: 2 })]),
    })
    expect(JSON.stringify(exported.body)).not.toContain(credential.publicKey)
    const ticket = await liveTicket(app, h.env, { accessToken }, 'sync', randomId().slice(0, 16))
    expect(await admitLiveTicket(h.env, ticket, 'sync')).toMatchObject({
      ok: true, claims: { account: { proofVersion: 2 } },
    })
  })

  it('refuses a deleted v2 session and ticket without a sticky upgrade error', async () => {
    const a = await openTestSession(app, h.env)
    reserveProof(h, a.accountId)()
    await commit(a.accountId)
    const issued = await createSession(accountsDb(h.env.ACCOUNTS_DB!), (await accessTokenKeys(h.env))!.current, {
      accountId: a.accountId, accountPub: a.key.publicKey, keyEpoch: 0,
      platform: 'dev', method: 'dev', device: null, verifiedProof: credential,
    })
    const refreshed = await post('/sessions/refresh', { refreshToken: issued!.refreshToken })
    const { accessToken } = refreshed.body as { accessToken: string }
    const ticket = await liveTicket(app, h.env, { accessToken }, 'sync', randomId().slice(0, 16))
    h.accountsDb!.db.prepare('DELETE FROM accounts WHERE id = ?').run(a.accountId)
    expect((await info(accessToken)).status).toBe(401)
    expect((await post('/backup/list', {}, bearer(accessToken))).status).toBe(401)
    expect(await admitLiveTicket(h.env, ticket, 'sync')).toMatchObject({
      ok: false, response: { status: 401 },
    })
  })

  it.each([false, true])('prevents a legacy open racing commit (ticket %s)', async (web) => {
    const a = await openTestSession(app, h.env)
    reserveProof(h, a.accountId)()
    const ticket = web ? await issueTicket(h.env, { kind: 'recovery', accountId: a.accountId }) : null
    const signed = await accountEnvelope('session/open', a.key, ticket ? { ticket: ticket.ticket } : {})
    const d1 = h.env.ACCOUNTS_DB!
    const batch = d1.batch.bind(d1)
    const spy = vi.spyOn(d1, 'batch').mockImplementationOnce(async (statements) => {
      await commit(a.accountId)
      return batch(statements)
    })
    const response = await post('/sessions', signed, { 'x-ww-dev-bypass': TEST_DEV_BYPASS })
    spy.mockRestore()
    expect(response.status).toBe(426)
    expect(h.accountsDb!.db.prepare('SELECT id FROM account_sessions').all()).toEqual([{ id: a.sessionId }])
    if (ticket)
      expect(h.accountsDb!.db.prepare('SELECT id FROM used_token_ids WHERE id = ?').get(ticket.claims.id)).toBeUndefined()
  })

  it('never treats an invalid or unsupported version as a legacy open', async () => {
    const a = await openTestSession(app, h.env)
    const signed = await accountEnvelope('session/open', a.key)
    for (const extra of [{ proof: null }, { protocolVersion: 2 }, { protocolVersion: 3 }]) {
      const result = await post('/sessions', { ...signed, ...extra }, { 'x-ww-dev-bypass': TEST_DEV_BYPASS })
      expect(result.status).toBe(400)
    }
  })
})
