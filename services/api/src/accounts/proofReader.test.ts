import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signAccountEnvelope, type AccountProofOperation } from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import {
  createHarness,
  SigningKey,
  randomId,
  TEST_DEV_BYPASS,
  type Harness,
} from '../test/buddies'
import {
  accountEnvelope,
  bearer,
  openTestSession,
  postJson,
  requestJson,
} from '../test/accounts'
import { PasskeyClient } from '../test/passkeys'
import { SoftPasskey, fakeWrap } from '../test/webauthn'
import { reserveProof } from '../test/proofGuard'
import { backupObjectKey } from './contracts'
import { issueTicket } from './passkeyTokens'
import { createAccountsRoutes } from './route'
import { AccountSync } from './syncDO'
import { accountProofs } from './schema'
import { accountsDb } from './store'
import { accessTokenKeys, verifyAccessToken } from './tokens'
import { SITEVERIFY_URL } from './turnstile'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: DurableObjectState,
      public env: unknown
    ) {}
  },
}))

const app = createAccountsRoutes() as never
const dev = { 'x-ww-dev-bypass': TEST_DEV_BYPASS }
let h: Harness
beforeEach(async () => {
  h = await createHarness()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const post = (path: string, body: unknown, headers?: Record<string, string>) =>
  postJson(app, h.env, path, body, headers)

async function fixture(commit = true) {
  const a = await openTestSession(app, h.env)
  const ref = { accountId: a.accountId, keyEpoch: 0, keyGeneration: 3 }
  const signer = await derivePqKeypairFromSeed(new Uint8Array(32).fill(4))
  const activateFixture = async () => {
    reserveProof(h, a.accountId)()
    await accountsDb(h.env.ACCOUNTS_DB!)
      .insert(accountProofs)
      .values({
        accountId: a.accountId,
        minimumVersion: 2,
        keyEpoch: 0,
        generation: 3,
        publicKey: signer.publicKey,
        committedAt: new Date(),
      })
      .run()
  }
  if (commit) await activateFixture()
  const sign = (
    fields = {},
    op: AccountProofOperation = 'session/open'
  ) =>
    signAccountEnvelope(
      op,
      ref,
      new TextEncoder().encode(
        JSON.stringify({
          accountPub: a.key.publicKey,
          nonce: randomId(),
          ts: Date.now(),
          ...fields,
        })
      ),
      (ctx) => signProof(ctx, signer)
    )
  return { a, sign, activateFixture, publicKey: signer.publicKey }
}

describe('account session proof dispatch', () => {
  it('requires both the committed proof and attestation, retains replay protection and renews v2', async () => {
    const { a, sign } = await fixture()
    const envelope = await sign()
    expect((await post('/sessions', envelope)).status).toBe(400)
    const first = await post('/sessions', envelope, dev)
    expect(first).toMatchObject({
      status: 201,
      body: { accountId: a.accountId, platform: 'dev' },
    })
    expect(await post('/sessions', envelope, dev)).toMatchObject({
      status: 409,
      body: { code: 'replay' },
    })
    expect((await post('/sessions', envelope)).status).toBe(409)
    const { sessionId, accessToken } = first.body as {
      sessionId: string
      accessToken: string
    }
    const renewed = await post('/sessions', await sign({ renews: sessionId }), {
      ...dev,
      ...bearer(accessToken),
    })
    expect(renewed.status).toBe(201)
    const refreshed = await post('/sessions/refresh', {
      refreshToken: (renewed.body as { refreshToken: string }).refreshToken,
    })
    expect(refreshed.status).toBe(200)
    const token = (refreshed.body as { accessToken: string }).accessToken
    expect(
      await verifyAccessToken((await accessTokenKeys(h.env))!, token)
    ).toMatchObject({
      accountId: a.accountId,
      keyEpoch: 0,
      proofVersion: 2,
    })
    expect(
      (
        await requestJson(
          app,
          h.env,
          'GET',
          '/account',
          undefined,
          bearer(token)
        )
      ).status
    ).toBe(200)
    expect(
      (
        await post(
          '/sessions',
          await accountEnvelope('session/open', a.key),
          dev
        )
      ).status
    ).toBe(426)
  })

  it('refuses unenrolled, mixed, wrong-generation and invalid proofs without creating a session', async () => {
    const { a, sign, activateFixture } = await fixture(false)
    const envelope = await sign()
    expect((await post('/sessions', envelope, dev)).status).toBe(401)
    await activateFixture()
    const legacy = await accountEnvelope('session/open', a.key)
    for (const change of [
      { protocolVersion: 1 },
      { proof: null },
      { signature: legacy.signature },
      { publicKey: 'x' },
      { protocolVersion: undefined },
    ]) {
      expect(
        (await post('/sessions', { ...envelope, ...change }, dev)).status
      ).toBe(400)
    }
    for (const change of [
      { accountId: randomId() },
      { keyGeneration: 4 },
      { keyEpoch: 1 },
      { proof: 'x' },
    ]) {
      expect(
        (await post('/sessions', { ...envelope, ...change }, dev)).status
      ).toBe(401)
    }
    expect(
      h.accountsDb!.db.prepare('SELECT id FROM account_sessions').all()
    ).toEqual([{ id: a.sessionId }])
    expect(h.accountsDb!.db.prepare('SELECT id FROM accounts').all()).toEqual([{ id: a.accountId }])
  })

  it.each([false, true])(
    'a concurrent generation change rolls back a phone or browser open (web %s)',
    async (web) => {
      const { a, sign } = await fixture()
      const ticket = web
        ? await issueTicket(h.env, { kind: 'recovery', accountId: a.accountId })
        : null
      const envelope = await sign(ticket ? { ticket: ticket.ticket } : {})
      const d1 = h.env.ACCOUNTS_DB!
      const batch = d1.batch.bind(d1)
      vi.spyOn(d1, 'batch').mockImplementationOnce(async (statements) => {
        h.accountsDb!.db.prepare(
          'UPDATE account_proofs SET generation = 4 WHERE account_id = ?'
        ).run(a.accountId)
        return batch(statements)
      })
      expect((await post('/sessions', envelope, dev)).status).toBe(
        web ? 403 : 409
      )
      expect(
        h.accountsDb!.db.prepare('SELECT id FROM account_sessions').all()
      ).toEqual([{ id: a.sessionId }])
      expect(
        h.accountsDb!.db.prepare('SELECT id FROM used_token_ids').all()
      ).toEqual([])
    }
  )

  it.each([
    ['commit', 426, 'upgrade_required'],
    ['rekey', 403, 'key_retired'],
    ['delete', 404, 'unknown_account'],
    ['v2-rekey', 403, 'key_retired'],
  ] as const)('classifies a concurrent %s at the recovery nonce write', async (action, status, code) => {
    const migrated = action === 'v2-rekey'
    const { a, sign, publicKey } = await fixture(migrated)
    const replacement = await SigningKey.generate()
    const fields = { turnstileToken: 'synthetic' }
    const recovery = migrated
      ? await sign(fields, 'web/recovery')
      : await accountEnvelope('web/recovery', a.key, fields)
    h.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'
    vi.stubGlobal('fetch', async () => Response.json({
      success: true, hostname: 'example.com', action: '', 'error-codes': [],
    }))
    const d1 = h.accountsDb!
    const db = d1.db
    if (!migrated) reserveProof(h, a.accountId)()
    const prepare = d1.prepare.bind(d1)
    let changed = false
    vi.spyOn(d1, 'prepare').mockImplementation((query: string) => {
      if (!changed && /insert into "used_token_ids"/i.test(query)) {
        changed = true
        if (action === 'commit') {
          db.prepare('INSERT INTO account_proofs VALUES (?, 2, ?, 3, 0, ?)')
            .run(a.accountId, publicKey, Date.now())
        } else if (action === 'delete') {
          db.prepare('DELETE FROM accounts WHERE id = ?').run(a.accountId)
        } else {
          db.prepare('INSERT INTO retired_account_keys VALUES (?, ?, 0, ?)')
            .run(a.key.publicKey, a.accountId, Date.now())
          db.prepare('UPDATE accounts SET account_pub = ?, key_epoch = 1 WHERE id = ?')
            .run(replacement.publicKey, a.accountId)
        }
      }
      return prepare(query)
    })
    expect(await post('/web/recovery', recovery)).toMatchObject({ status, body: { code } })
    expect(changed).toBe(true)
    expect(db.prepare('SELECT id FROM used_token_ids').all()).toEqual([])
  })

  it('does not recover with legacy, mixed or stale proofs after commit', async () => {
    const { a, sign } = await fixture()
    const fields = { turnstileToken: 'synthetic' }
    const legacy = await accountEnvelope('web/recovery', a.key, fields)
    const envelope = await sign(fields, 'web/recovery')
    const send = (body: unknown) => post('/web/recovery', body)
    expect((await send(legacy)).status).toBe(426)
    expect((await send({ ...legacy, proof: envelope.proof })).status).toBe(400)
    expect((await send({ ...envelope, keyGeneration: 4 })).status).toBe(401)
    expect((await send({ ...envelope, keyEpoch: 1 })).status).toBe(401)
    expect((await send({ ...envelope, payload: 'A'.repeat(253953) })).status).toBe(413)
    expect(h.accountsDb!.db.prepare('SELECT id FROM used_token_ids').all()).toEqual([])
  })

  it('reports provider unavailability without issuing recovery credentials', async () => {
    const { sign } = await fixture()
    const recovery = await sign({ turnstileToken: 'synthetic' }, 'web/recovery')
    vi.stubGlobal('crypto', {})
    expect(await post('/web/recovery', recovery)).toMatchObject({
      status: 503, body: { code: 'unavailable' },
    })
    expect(h.accountsDb!.db.prepare('SELECT id FROM used_token_ids').all()).toEqual([])
  })

  it('never reuses a legacy ticket session after commit', async () => {
    const { a, sign, activateFixture } = await fixture(false)
    const { ticket } = await issueTicket(h.env, { kind: 'recovery', accountId: a.accountId })
    const fields = { ticket, nonce: randomId(), ts: Date.now() }
    const legacy = await accountEnvelope('session/open', a.key, fields)
    expect((await post('/sessions', legacy)).status).toBe(201)
    await activateFixture()
    expect((await post('/sessions', legacy)).status).toBe(426)
    expect((await post('/sessions', await sign(fields))).status).toBe(403)
  })

  it('rechecks the credential when reading a repeated ticket session', async () => {
    const { a, sign } = await fixture()
    const { ticket } = await issueTicket(h.env, { kind: 'recovery', accountId: a.accountId })
    const body = await sign({ ticket })
    expect((await post('/sessions', body)).status).toBe(201)
    const d1 = h.accountsDb!
    const prepare = d1.prepare.bind(d1)
    let changed = false
    vi.spyOn(d1, 'prepare').mockImplementation((query: string) => {
      if (!changed && /from "account_sessions" left join "account_proofs"/i.test(query)) {
        changed = true
        d1.db.prepare('UPDATE account_proofs SET generation = 4 WHERE account_id = ?').run(a.accountId)
      }
      return prepare(query)
    })
    expect((await post('/sessions', body)).status).toBe(403)
    expect(changed).toBe(true)
  })

  it('checks the same generation after Siteverify before consuming the recovery nonce', async () => {
    const { a, sign } = await fixture()
    const recovery = await sign({ turnstileToken: 'synthetic' }, 'web/recovery')
    h.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'
    vi.stubGlobal('fetch', async () => {
      h.accountsDb!.db.prepare(
        'UPDATE account_proofs SET generation = 4 WHERE account_id = ?'
      ).run(a.accountId)
      return Response.json({ success: true, hostname: 'example.com', action: '', 'error-codes': [] })
    })
    expect(await post('/web/recovery', recovery)).toMatchObject({
      status: 401,
      body: { code: 'bad_signature' },
    })
    expect(h.accountsDb!.db.prepare('SELECT id FROM used_token_ids').all()).toEqual([])
  })

  it('retains Turnstile, consumes a recovery nonce once and retries the same ticket without a second session', async () => {
    const { a, sign } = await fixture()
    const recovery = await sign({ turnstileToken: 'synthetic' }, 'web/recovery')
    h.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'
    let pass = false
    const fetch = vi.fn(async (url: string) => {
      expect(String(url)).toBe(SITEVERIFY_URL)
      return Response.json({
        success: pass,
        hostname: 'example.com',
        action: '',
        'error-codes': [],
      })
    })
    vi.stubGlobal('fetch', fetch)
    expect((await post('/web/recovery', recovery)).status).toBe(403)
    pass = true
    const answer = await post('/web/recovery', recovery)
    expect(answer).toMatchObject({
      status: 200,
      body: { accountId: a.accountId },
    })
    expect((await post('/web/recovery', recovery)).status).toBe(409)
    expect(fetch).toHaveBeenCalledTimes(2)
    const ticket = (answer.body as { ticket: string }).ticket
    const fields = { ticket, nonce: randomId(), ts: Date.now() }
    const request = await sign(fields)
    const opened = await post('/sessions', request)
    expect(opened).toMatchObject({
      status: 201,
      body: { accountId: a.accountId, platform: 'web' },
    })
    expect((await post('/sessions', await sign({ ...fields, ts: fields.ts + 1 }))).status).toBe(403)
    const repeated = await post('/sessions', await sign(fields))
    expect(repeated).toMatchObject({
      status: 201,
      body: { sessionId: (opened.body as { sessionId: string }).sessionId },
    })
    expect((await post('/sessions', await sign({ ticket }))).status).toBe(403)
  })
})

describe('Cloud Sync switch proofs', () => {
  const open = async () => {
    const f = await fixture()
    const response = await post('/sessions', await f.sign({
      appVersion: '1.47.0', capabilities: ['sync-everyone'],
    }), dev)
    expect(response.status).toBe(201)
    const { accessToken, sessionId } = response.body
    const ask = (fields: object) => post('/sync/request', fields, bearer(accessToken))
    const set = async () => ({ requested: true, ...await f.sign({}, 'sync/request') })
    return { ...f, ask, set, sessionId }
  }

  it('sets only with the current operation and credential, withdraws with a bearer and remembers the nonce', async () => {
    const { a, ask, sign, set } = await open()
    const envelope = await set()
    expect((await ask({ ...envelope, signature: 'legacy' })).status).toBe(400)
    expect((await ask({ ...envelope, keyGeneration: 2 })).status).toBe(401)
    expect((await ask({ requested: true, ...await sign({}, 'backup/delete') })).status).toBe(401)
    expect((await ask({ requested: true, ...await accountEnvelope('sync/request', a.key) })).status).toBe(426)
    const accepted = await ask(envelope)
    expect(accepted).toMatchObject({ status: 200, body: { requestedAt: expect.any(Number) } })
    for (const body of [{ ...envelope, requested: false }, { requested: false, protocolVersion: 2 }])
      expect((await ask(body)).status).toBe(400)
    expect(h.syncIndexes.storage(a.accountId).query('SELECT requested_at FROM sync_request'))
      .toEqual([{ requested_at: accepted.body.requestedAt }])
    await h.kv.put('sync:enabled', 'false')
    expect(await ask({ requested: false })).toMatchObject({ status: 200, body: { requestedAt: null } })
    await h.kv.put('sync:enabled', 'on')
    expect(await ask(envelope)).toMatchObject({ status: 409, body: { code: 'replay' } })
    expect(h.syncIndexes.storage(a.accountId).query('SELECT requested_at FROM sync_request')).toEqual([])
  })

  it('rejects a proof presented with a different account bearer', async () => {
    const { set } = await open()
    const other = await openTestSession(app, h.env)
    const result = await post('/sync/request', await set(), bearer(other.accessToken))
    expect(result.status).toBe(403)
  })

  it('blocks a legacy request when the minimum commits between verification and the object call', async () => {
    const { a, activateFixture } = await fixture(false)
    const request = { requested: true, ...await accountEnvelope('sync/request', a.key) }
    const ask = (body: object) => post('/sync/request', body, bearer(a.accessToken))
    await h.kv.put('sync:entitlement', 'everyone')
    const opened = await openTestSession(app, h.env, a.key, {
      appVersion: '1.47.0', capabilities: ['sync-everyone'],
    })
    expect((await ask({ ...request, proof: null })).status).toBe(400)
    expect((await ask({ ...request, keyGeneration: 1 })).status).toBe(400)
    const change = AccountSync.prototype.changeRequest
    vi.spyOn(AccountSync.prototype, 'changeRequest').mockImplementationOnce(async function (this: AccountSync, args) {
      await activateFixture()
      return change.call(this, args)
    })
    const result = await post('/sync/request', request, bearer(opened.accessToken))
    expect(result).toMatchObject({ status: 426, body: { code: 'upgrade_required' } })
    expect(h.syncIndexes.storage(a.accountId).query(
      "SELECT name FROM sqlite_master WHERE name IN ('request_nonce','sync_request')"
    )).toEqual([])
  })

  it('never recreates purged sync state while the account row still exists', async () => {
    const { a, ask, set } = await open()
    expect((await ask(await set())).status).toBe(200)
    await h.syncIndexes.object(a.accountId).purgeAll({ accountId: a.accountId })
    expect((await ask(await set())).status).toBe(401)
    expect((await ask({ requested: false })).status).toBe(401)
    expect(h.syncIndexes.storage(a.accountId).tables()).toEqual([])
  })

  it.each(['generation', 'publicKey', 'keyEpoch', 'withdrawal', 'withdrawalRekey'])('checks %s again inside the object before mutation', async (race) => {
    const { a, ask, set, sessionId } = await open()
    expect((await ask(await set())).status).toBe(200)
    const storage = h.syncIndexes.storage(a.accountId)
    const rows = () => [
      storage.query('SELECT * FROM sync_request'),
      storage.query('SELECT * FROM request_nonce'),
    ]
    const before = rows()
    const change = AccountSync.prototype.changeRequest
    vi.spyOn(AccountSync.prototype, 'changeRequest').mockImplementationOnce(function (this: AccountSync, args) {
      const db = h.accountsDb!.db
      if (race === 'generation')
        db.prepare('UPDATE account_proofs SET generation = 4 WHERE account_id = ?').run(a.accountId)
      else if (race === 'publicKey')
        db.prepare('UPDATE account_proofs SET public_key = ? WHERE account_id = ?').run('rotated', a.accountId)
      else if (race === 'keyEpoch')
        db.prepare('UPDATE account_proofs SET key_epoch = key_epoch + 1 WHERE account_id = ?').run(a.accountId)
      else db.prepare('UPDATE account_sessions SET revoked_at = ?, ended_reason = ? WHERE id = ?')
        .run(Date.now(), race === 'withdrawalRekey' ? 'key_changed' : 'revoked', sessionId)
      return change.call(this, args)
    })
    const result = await ask(race.startsWith('withdrawal') ? { requested: false } : await set())
    expect(result.status).toBe(401)
    if (race === 'keyEpoch' || race === 'withdrawalRekey')
      expect(result.body).toMatchObject({ reason: 'key_changed' })
    expect(rows()).toEqual(before)
  })
})

describe('passkey writes under a committed proof', () => {
  async function setup() {
    const { a, sign } = await fixture()
    const opened = await post('/sessions', await sign(), dev)
    expect(opened.status).toBe(201)
    const headers = bearer((opened.body as { accessToken: string }).accessToken)
    const options = await post('/passkeys/register/options', {}, headers)
    expect(options.status).toBe(200)
    const { options: creation, challengeToken, userHandle } = options.body
    const key = await SoftPasskey.create('ES256', creation.rp.id, userHandle)
    const response = await key.register(creation)
    const add = await sign({ response, challengeToken }, 'passkey/add')
    const credentialId = key.credentialId
    const wrap = await sign({
      credentialId, wrapId: randomId(), keyEpoch: 0, wrap: fakeWrap(),
    }, 'passkey/wrap')
    const remove = await sign({ credentialId }, 'passkey/remove')
    return { a, key, headers, add, wrap, remove, sign }
  }

  it('binds each change to the bearer and operation, keeps PRF wraps readable, and consumes each nonce once', async () => {
    const { a, key, headers, add, wrap, remove, sign } = await setup()
    const other = await openTestSession(app, h.env)
    expect((await post('/passkeys', add)).status).toBe(401)
    expect((await post('/passkeys', add, bearer(other.accessToken))).status).toBe(403)
    expect((await post('/passkeys', add, headers)).status).toBe(200)
    expect((await post('/passkeys', add, headers)).status).toBe(409)
    const legacy = await accountEnvelope('passkey/remove', a.key, { credentialId: key.credentialId })
    expect((await post('/passkeys/remove', legacy, headers)).status).toBe(426)
    expect((await post('/passkeys/remove', wrap, headers)).status).toBe(401)
    expect((await post('/passkeys/wrap', wrap, headers)).status).toBe(200)
    expect((await post('/passkeys/wrap', wrap, headers)).status).toBe(409)
    const client = new PasskeyClient((method, path, body, auth) =>
      requestJson(app, h.env, method, path, body, auth))
    const result = await client.signIn(key)
    expect(result.assert.body.wraps).toMatchObject([{ keyEpoch: 0 }])
    const browser = await post('/sessions', await sign({ ticket: result.assert.body.ticket }))
    expect(browser).toMatchObject({ status: 201, body: { accountId: a.accountId, platform: 'web' } })
    const { sessionId, accessToken } = browser.body
    h.accountsDb!.db.prepare('UPDATE account_sessions SET step_up_at = NULL WHERE id = ?').run(sessionId)
    expect(await post('/passkeys/remove', remove, bearer(accessToken))).toMatchObject({
      status: 403, body: { code: 'step_up_required' },
    })
    expect((await post('/passkeys/remove', remove, headers)).status).toBe(200)
    expect((await post('/passkeys/remove', remove, headers)).status).toBe(409)
    expect(h.accountsDb!.db.prepare('SELECT * FROM passkey_wraps').all()).toEqual([])
  })

  it.each(['add', 'wrap', 'remove'] as const)(
    'a generation change before %s leaves credentials, wraps, activity and nonces untouched',
    async (action) => {
      const data = await setup()
      const { a, add, wrap, headers } = data
      if (action !== 'add')
        expect((await post('/passkeys', add, headers)).status).toBe(200)
      if (action === 'remove')
        expect((await post('/passkeys/wrap', wrap, headers)).status).toBe(200)
      const db = h.accountsDb!.db
      const snapshot = () => ['passkeys', 'passkey_wraps', 'account_activity', 'used_token_ids']
        .map(table => db.prepare('SELECT * FROM ' + table).all())
      const before = snapshot()
      const d1 = h.env.ACCOUNTS_DB!
      const batch = d1.batch.bind(d1)
      vi.spyOn(d1, 'batch').mockImplementationOnce(async (statements) => {
        db.prepare('UPDATE account_proofs SET generation = 4 WHERE account_id = ?').run(a.accountId)
        return batch(statements)
      })
      const path = action === 'add' ? '/passkeys' : '/passkeys/' + action
      expect((await post(path, data[action], headers)).status).toBe(401)
      expect(snapshot()).toEqual(before)
    }
  )
})

describe('signed deletion admission', () => {
  const operations = ['backup/delete', 'account/delete'] as const
  async function deletion(op: (typeof operations)[number], web = false) {
    const { a, sign } = await fixture()
    const ticket = web
      ? (await issueTicket(h.env, { kind: 'recovery', accountId: a.accountId })).ticket
      : undefined
    const opened = await post('/sessions', await sign(ticket ? { ticket } : {}), web ? {} : dev)
    expect(opened.status).toBe(201)
    const { accessToken, sessionId } = opened.body as { accessToken: string; sessionId: string }
    const slotId = randomId()
    const key = backupObjectKey(a.accountId, slotId)
    await h.env.ACCOUNT_BACKUPS!.put(key, new Uint8Array([1, 2, 3]))
    const fields = op === 'backup/delete' ? { slotId } : {}
    const send = (body: unknown) => op === 'backup/delete'
      ? post('/backup/delete', body, bearer(accessToken))
      : requestJson(app, h.env, 'DELETE', '/account', body, bearer(accessToken))
    return {
      a, sessionId, send, key,
      legacy: await accountEnvelope(op, a.key, fields),
      envelope: await sign(fields, op),
    }
  }

  it.each(operations)('requires the current proof before %s and rejects mixed requests', async (op) => {
    const { send, legacy, envelope, key, a } = await deletion(op)
    expect((await send(legacy)).status).toBe(426)
    expect((await send({ ...legacy, proof: envelope.proof })).status).toBe(400)
    expect((await send({ ...envelope, keyGeneration: 2 })).status).toBe(401)
    expect(await h.env.ACCOUNT_BACKUPS!.head(key)).not.toBeNull()
    expect((await send(envelope)).status).toBe(200)
    expect(await h.env.ACCOUNT_BACKUPS!.head(key)).toBeNull()
    if (op === 'backup/delete') {
      expect((await send(envelope)).status).toBe(409)
    } else {
      expect(h.accountsDb!.db.prepare('SELECT id FROM accounts WHERE id=?').get(a.accountId)).toBeUndefined()
    }
  })

  it.each(operations)('retains the web step-up for %s', async (op) => {
    const { send, sessionId, envelope, key } = await deletion(op, true)
    h.accountsDb!.db.prepare('UPDATE account_sessions SET step_up_at=NULL WHERE id=?').run(sessionId)
    expect(await send(envelope)).toMatchObject({ status: 403, body: { code: 'step_up_required' } })
    expect(await h.env.ACCOUNT_BACKUPS!.head(key)).not.toBeNull()
  })

  it.each(operations)('rejects a simultaneous cutover before a legacy %s', async (op) => {
    const { a, publicKey } = await fixture(false)
    const slotId = randomId()
    const object = backupObjectKey(a.accountId, slotId)
    await h.env.ACCOUNT_BACKUPS!.put(object, new Uint8Array([1]))
    reserveProof(h, a.accountId)()
    const d1 = h.accountsDb!
    const prepare = d1.prepare.bind(d1)
    let committed = false
    vi.spyOn(d1, 'prepare').mockImplementation((query: string) => {
      if (!committed && /insert into "used_token_ids"/i.test(query)) {
        committed = true
        d1.db.prepare('INSERT INTO account_proofs VALUES (?, 2, ?, 3, 0, ?)')
          .run(a.accountId, publicKey, Date.now())
      }
      return prepare(query)
    })
    const envelope = await accountEnvelope(op, a.key, op === 'backup/delete' ? { slotId } : {})
    const headers = bearer(a.accessToken)
    const result = op === 'backup/delete'
      ? await post('/backup/delete', envelope, headers)
      : await requestJson(app, h.env, 'DELETE', '/account', envelope, headers)
    expect(committed).toBe(true)
    expect(result).toMatchObject({ status: 426, body: { code: 'upgrade_required' } })
    expect(await h.env.ACCOUNT_BACKUPS!.head(object)).not.toBeNull()
    expect(d1.db.prepare('SELECT id FROM used_token_ids').all()).toEqual([])
  })

  it.each(operations)('rejects a generation change just before the %s claim without consuming the nonce', async (op) => {
    const { send, envelope, key, a } = await deletion(op)
    const d1 = h.accountsDb!
    const used = () => d1.db.prepare('SELECT id FROM used_token_ids ORDER BY id').all()
    const before = used()
    const prepare = d1.prepare.bind(d1)
    let changed = false
    vi.spyOn(d1, 'prepare').mockImplementation((query: string) => {
      if (!changed && /insert into "used_token_ids"/i.test(query)) {
        changed = true
        d1.db.prepare('UPDATE account_proofs SET generation=4 WHERE account_id=?').run(a.accountId)
      }
      return prepare(query)
    })
    expect((await send(envelope)).status).toBe(401)
    expect(changed).toBe(true)
    expect(used()).toEqual(before)
    expect(await h.env.ACCOUNT_BACKUPS!.head(key)).not.toBeNull()
    expect(d1.db.prepare('SELECT id FROM accounts WHERE id=?').get(a.accountId)).toBeTruthy()
  })
})
