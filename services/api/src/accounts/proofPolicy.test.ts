import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHarness, randomId, TEST_DEV_BYPASS, type Harness } from '../test/buddies'
import { accountEnvelope, bearer, liveTicket, openTestSession, postJson, requestJson } from '../test/accounts'
import { reserveProof } from '../test/proofGuard'
import { signSessionAccess } from './proofPolicy'
import { issueTicket } from './passkeyTokens'
import { createAccountsRoutes } from './route'
import { admitLiveTicket } from './liveTickets'
import { accountProofs } from './schema'
import { accountsDb, changes } from './store'
import {
  createSession,
  isSessionLive,
  listLiveSessions,
  prepareSession,
  revokeSession,
  sessionStates,
} from './sessionStore'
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
    const queries = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')
    expect((await post('/backup/list', {}, bearer(accessToken))).status).toBe(200)
    expect(await admitLiveTicket(h.env, ticket, 'sync')).toMatchObject({
      ok: true, claims: { account: { proofVersion: 2 } },
    })
    expect(queries).not.toHaveBeenCalled()
  })

  it('preserves 0 D1 reads for unguarded v2 bearers and tickets while keeping pg:true v1 checks', async () => {
    const a = await openTestSession(app, h.env)
    const advance = reserveProof(h, a.accountId)
    const guarded = await openTestSession(app, h.env, a.key)
    const guardedTicket = await liveTicket(app, h.env, guarded, 'sync', randomId().slice(0, 16))
    const queries = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')

    // Guarded v1 bearer and live ticket check D1 (1 read each) before commit.
    expect((await post('/backup/list', {}, bearer(guarded.accessToken))).status).toBe(200)
    expect(queries).toHaveBeenCalledTimes(1)
    expect(await admitLiveTicket(h.env, guardedTicket, 'sync')).toMatchObject({ ok: true })
    expect(queries).toHaveBeenCalledTimes(2)

    advance()
    await commit(a.accountId)

    // Guarded v1 bearer and live ticket still hit D1 and fail closed (426) after commit.
    queries.mockClear()
    expect((await post('/backup/list', {}, bearer(guarded.accessToken))).status).toBe(426)
    expect(queries).toHaveBeenCalledTimes(1)
    expect(await admitLiveTicket(h.env, guardedTicket, 'sync')).toMatchObject({
      ok: false, response: { status: 426 },
    })
    expect(queries).toHaveBeenCalledTimes(2)

    // Committed v2 bearer and live ticket stay unguarded (0 D1 reads).
    const issued = await createSession(accountsDb(h.env.ACCOUNTS_DB!), (await accessTokenKeys(h.env))!.current, {
      accountId: a.accountId, accountPub: a.key.publicKey, keyEpoch: 0,
      platform: 'dev', method: 'dev', device: null, verifiedProof: credential,
    })
    const refreshed = await post('/sessions/refresh', { refreshToken: issued!.refreshToken })
    const { accessToken } = refreshed.body as { accessToken: string }
    const v2Ticket = await liveTicket(app, h.env, { accessToken }, 'sync', randomId().slice(0, 16))

    queries.mockClear()
    expect((await post('/backup/list', {}, bearer(accessToken))).status).toBe(200)
    expect(await admitLiveTicket(h.env, v2Ticket, 'sync')).toMatchObject({
      ok: true, claims: { account: { proofVersion: 2 } },
    })
    expect(queries).not.toHaveBeenCalled()
  })

  it('enforces post-deletion semantics: authoritative 401 on live routes and pg:true v1, stateless 0 D1 on unguarded v2', async () => {
    const a = await openTestSession(app, h.env)
    const advance = reserveProof(h, a.accountId)
    const guarded = await openTestSession(app, h.env, a.key)
    const guardedTicket = await liveTicket(app, h.env, guarded, 'sync', randomId().slice(0, 16))
    advance()
    await commit(a.accountId)
    const issued = await createSession(accountsDb(h.env.ACCOUNTS_DB!), (await accessTokenKeys(h.env))!.current, {
      accountId: a.accountId, accountPub: a.key.publicKey, keyEpoch: 0,
      platform: 'dev', method: 'dev', device: null, verifiedProof: credential,
    })
    const refreshed = await post('/sessions/refresh', { refreshToken: issued!.refreshToken })
    const { accessToken, refreshToken } = refreshed.body as { accessToken: string; refreshToken: string }
    const v2Ticket = await liveTicket(app, h.env, { accessToken }, 'sync', randomId().slice(0, 16))

    h.accountsDb!.db.prepare('DELETE FROM accounts WHERE id = ?').run(a.accountId)

    // Authoritative live routes and refresh immediately return 401 (never sticky 426).
    expect((await info(accessToken)).status).toBe(401)
    expect((await post('/live/ticket', { socket: 'sync', id: randomId().slice(0, 16) }, bearer(accessToken))).status).toBe(401)
    expect((await post('/sessions/refresh', { refreshToken })).status).toBe(401)
    // Guarded v1 tokens and tickets hit D1 and return 401 (never sticky 426).
    expect((await post('/backup/list', {}, bearer(guarded.accessToken))).status).toBe(401)
    expect(await admitLiveTicket(h.env, guardedTicket, 'sync')).toMatchObject({
      ok: false, response: { status: 401 },
    })

    // Unguarded v2 bearer on stateless routes and existing 30s ticket keep 0 D1 reads (ADR 0027 parity).
    const queries = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')
    const listed = await post('/backup/list', {}, bearer(accessToken))
    expect(listed.status).toBe(200)
    expect(listed.body).toEqual({ ok: true, slots: [] })
    expect(await admitLiveTicket(h.env, v2Ticket, 'sync')).toMatchObject({
      ok: true, claims: { account: { proofVersion: 2 } },
    })
    expect(queries).not.toHaveBeenCalled()
  })

  it('excludes stale v1 and stale-epoch sessions from listLiveSessions and sessionStates', async () => {
    const v1 = await openTestSession(app, h.env)
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const keys = (await accessTokenKeys(h.env))!

    expect((await listLiveSessions(db, v1.accountId)).map((s) => s.sessionId)).toEqual([v1.sessionId])
    expect((await sessionStates(db, v1.accountId, [v1.sessionId])).get(v1.sessionId)).toEqual({
      platform: 'dev',
      live: true,
    })

    reserveProof(h, v1.accountId)()
    await commit(v1.accountId)
    const v2 = await createSession(db, keys.current, {
      accountId: v1.accountId,
      accountPub: v1.key.publicKey,
      keyEpoch: 0,
      platform: 'dev',
      method: 'dev',
      device: null,
      verifiedProof: credential,
    })
    const refreshed = await post('/sessions/refresh', { refreshToken: v2!.refreshToken })
    const { accessToken, refreshToken } = refreshed.body as { accessToken: string; refreshToken: string }

    // listLiveSessions and GET /sessions omit the stale v1 session.
    expect((await listLiveSessions(db, v1.accountId)).map((s) => s.sessionId)).toEqual([v2!.session.id])
    const listed = await requestJson(app, h.env, 'GET', '/sessions', undefined, bearer(accessToken))
    expect(listed.status).toBe(200)
    expect((listed.body.sessions as Array<{ sessionId: string }>).map((s) => s.sessionId)).toEqual([
      v2!.session.id,
    ])

    // sessionStates marks the stale v1 session as live:false and v2 as live:true.
    const states = await sessionStates(db, v1.accountId, [v1.sessionId, v2!.session.id])
    expect(states.get(v1.sessionId)).toEqual({ platform: 'dev', live: false })
    expect(states.get(v2!.session.id)).toEqual({ platform: 'dev', live: true })

    // Rotating account_proofs.key_epoch also marks prior-epoch v2 sessions non-live and refuses refresh.
    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET key_epoch = 1 WHERE account_id = ?')
      .run(v1.accountId)
    expect(await listLiveSessions(db, v1.accountId)).toEqual([])
    expect((await sessionStates(db, v1.accountId, [v2!.session.id])).get(v2!.session.id)).toEqual({
      platform: 'dev',
      live: false,
    })
    expect(await isSessionLive(db, v1.accountId, v2!.session.id)).toBe(false)
    const refusedRefresh = await post('/sessions/refresh', { refreshToken })
    expect(refusedRefresh.status).toBe(401)
    expect(refusedRefresh.body).toMatchObject({ code: 'unauthorized', reason: 'key_changed' })
  })

  it('preserves ended reasons and prevents stale v2 actors revoking another session', async () => {
    const a = await openTestSession(app, h.env)
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const keys = (await accessTokenKeys(h.env))!
    reserveProof(h, a.accountId)()
    await commit(a.accountId)
    const open = () => createSession(db, keys.current, {
      accountId: a.accountId, accountPub: a.key.publicKey, keyEpoch: 0,
      platform: 'dev', method: 'dev', device: null, verifiedProof: credential,
    })
    const actor = (await open())!
    const other = (await open())!
    const sql = h.accountsDb!.db
    sql.prepare('UPDATE account_proofs SET key_epoch = 1 WHERE account_id = ?').run(a.accountId)
    expect(await revokeSession(db, {
      accountId: a.accountId, bySessionId: actor.session.id, sessionId: other.session.id,
    })).toBe('caller_ended')
    expect(sql.prepare('SELECT revoked_at FROM account_sessions WHERE id = ?')
      .get(other.session.id)).toMatchObject({ revoked_at: null })
    const changedAt = Date.now() - 100
    const end = sql.prepare('UPDATE account_sessions SET ended_reason = ?, revoked_at = ? WHERE id = ?')
    end.run('key_changed', changedAt, actor.session.id)
    end.run('revoked', changedAt, other.session.id)
    const changed = await post('/sessions/refresh', { refreshToken: actor.refreshToken })
    expect(changed.status).toBe(401)
    expect(changed.body).toMatchObject({ reason: 'key_changed', changedAt })
    const revoked = await post('/sessions/refresh', { refreshToken: other.refreshToken })
    expect(revoked.status).toBe(401)
    expect(revoked.body).toMatchObject({ reason: 'revoked' })
  })

  it('exports committed proof metadata even when the reservation guard row is absent', async () => {
    const a = await openTestSession(app, h.env)
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const keys = (await accessTokenKeys(h.env))!

    // Untouched v1 account omits proof metadata.
    const initialExport = await requestJson(app, h.env, 'GET', '/account/export', undefined, bearer(a.accessToken))
    expect(initialExport.status).toBe(200)
    expect((initialExport.body.account as Record<string, unknown>).proof).toBeUndefined()

    // Reserved-only account exports reservedAt with minimumVersion 1.
    const advance = reserveProof(h, a.accountId)
    const reservedExport = await requestJson(app, h.env, 'GET', '/account/export', undefined, bearer(a.accessToken))
    expect(reservedExport.status).toBe(200)
    expect(reservedExport.body).toMatchObject({
      account: {
        proof: {
          reservedAt: expect.any(Number),
          minimumVersion: 1,
          generation: null,
          committedAt: null,
        },
      },
    })

    // Committed account with guard row removed still exports committed proof metadata without publicKey.
    advance()
    await commit(a.accountId)
    h.accountsDb!.db
      .prepare('DELETE FROM account_proof_guards WHERE account_id = ?')
      .run(a.accountId)
    const late = await signSessionAccess(h.env.ACCOUNTS_DB!, keys, {
      accountId: a.accountId, sessionId: a.sessionId, platform: 'dev', keyEpoch: 0,
    })
    expect(await verifyAccessToken(keys, late.accessToken)).toMatchObject({ proofGuard: true })
    expect((await post('/backup/list', {}, bearer(late.accessToken))).status).toBe(426)
    const v2 = await createSession(db, keys.current, {
      accountId: a.accountId,
      accountPub: a.key.publicKey,
      keyEpoch: 0,
      platform: 'dev',
      method: 'dev',
      device: null,
      verifiedProof: credential,
    })
    const refreshed = await post('/sessions/refresh', { refreshToken: v2!.refreshToken })
    const { accessToken } = refreshed.body as { accessToken: string }
    const exported = await requestJson(app, h.env, 'GET', '/account/export', undefined, bearer(accessToken))
    expect(exported.status).toBe(200)
    expect(exported.body).toMatchObject({
      account: {
        proof: {
          reservedAt: null,
          minimumVersion: 2,
          generation: 1,
          committedAt: expect.any(Number),
        },
      },
    })
    expect(JSON.stringify(exported.body)).not.toContain(credential.publicKey)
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
