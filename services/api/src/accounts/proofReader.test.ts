import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signAccountEnvelope, type AccountProofOperation } from '@shared/pq/accountEnvelope'
import { derivePqKeypairFromSeed, signProof } from '@shared/pq/proofs'
import {
  b64u,
  createHarness,
  SigningKey,
  randomId,
  sha256B64u,
  TEST_DEV_BYPASS,
  type Harness,
} from '../test/buddies'
import {
  accountEnvelope,
  bearer,
  nextTestIp,
  openTestSession,
  postJson,
  requestJson,
} from '../test/accounts'
import { PasskeyClient } from '../test/passkeys'
import { SoftPasskey, fakeWrap } from '../test/webauthn'
import { reserveProof } from '../test/proofGuard'
import {
  accountSignedMessage,
  backupObjectKey,
  rekeyNewKeyMessage,
} from './contracts'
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

const accountsApp = createAccountsRoutes()
const app = accountsApp as never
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

describe('strict account proof wire marker policy', () => {
  const compact = (env: { payload: string; signature: string }) => ({
    p: env.payload,
    s: env.signature,
  })

  const outerMarkers = (accountId: string): Record<string, unknown>[] => [
    { accountId },
    { accountId: null },
    { keyEpoch: 0 },
    { keyEpoch: null },
    { keyGeneration: 3 },
    { keyGeneration: null },
    { protocolVersion: 1 },
    { protocolVersion: 2 },
    { protocolVersion: 3 },
    { protocolVersion: '2' },
    { proof: null },
    { proof: 'x' },
  ]

  const innerMarkers: Record<string, unknown>[] = [
    { keyGeneration: 3 },
    { keyGeneration: null },
    { protocolVersion: 2 },
    { protocolVersion: 1 },
    { proof: 'x' },
    { proof: null },
  ]

  const signRekey = async (
    oldKey: SigningKey,
    newKey: SigningKey,
    fields: Record<string, unknown> = {},
    useCompact = false
  ) => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        accountPub: oldKey.publicKey,
        ts: Date.now(),
        nonce: randomId(),
        newAccountPub: newKey.publicKey,
        keyEpoch: 0,
        history: b64u(new Uint8Array([1, 2, 3])),
        ...fields,
      })
    )
    const payload = b64u(bytes)
    const signature = b64u(await oldKey.sign(accountSignedMessage('account/rekey', bytes)))
    const newSignature = b64u(await newKey.sign(rekeyNewKeyMessage(bytes)))
    return useCompact
      ? { p: payload, s: signature, newSignature }
      : { payload, signature, newSignature }
  }

  it.each([false, true])(
    'rejects outer and inner proof markers on readAccountProof routes without fallback or mutation (committed %s)',
    async (committed) => {
      const { a, sign } = await fixture(committed)
      await h.kv.put('sync:entitlement', 'everyone')
      const opened = committed
        ? await post('/sessions', await sign({ appVersion: '1.47.0', capabilities: ['sync-everyone'] }), dev)
        : await post(
            '/sessions',
            await accountEnvelope('session/open', a.key, {
              appVersion: '1.47.0',
              capabilities: ['sync-everyone'],
            }),
            dev
          )
      expect(opened.status).toBe(201)
      const accessToken = (opened.body as { accessToken: string }).accessToken
      const auth = bearer(accessToken)

      // Seed a backup object so we can confirm backup/delete never touches R2.
      const slotId = randomId()
      const backupKey = backupObjectKey(a.accountId, slotId)
      await h.env.ACCOUNT_BACKUPS!.put(backupKey, new Uint8Array([9]))

      // Register a passkey so passkey/wrap and passkey/remove have a live target.
      const options = await post('/passkeys/register/options', {}, auth)
      expect(options.status).toBe(200)
      const { options: creation, challengeToken, userHandle } = options.body
      const pk = await SoftPasskey.create('ES256', creation.rp.id, userHandle)
      const pkResponse = await pk.register(creation)
      const addBody = committed
        ? await sign({ response: pkResponse, challengeToken }, 'passkey/add')
        : await accountEnvelope('passkey/add', a.key, { response: pkResponse, challengeToken })
      expect((await post('/passkeys', addBody, auth)).status).toBe(200)

      const db = h.accountsDb!.db
      const snapshot = () => ({
        sessions: db.prepare('SELECT id FROM account_sessions ORDER BY id').all(),
        accounts: db.prepare('SELECT id, key_epoch FROM accounts ORDER BY id').all(),
        used: db.prepare('SELECT id FROM used_token_ids ORDER BY id').all(),
        passkeys: db.prepare('SELECT credential_id FROM passkeys ORDER BY credential_id').all(),
        wraps: db.prepare('SELECT wrap_id FROM passkey_wraps ORDER BY wrap_id').all(),
        syncReq: h.syncIndexes.storage(a.accountId).query(
          "SELECT name FROM sqlite_master WHERE name IN ('request_nonce','sync_request')"
        ),
      })
      const before = snapshot()

      type RouteCase = {
        op: AccountProofOperation
        method: string
        path: string
        fields: Record<string, unknown>
        headers: Record<string, string>
        wrapOuter?: (body: Record<string, unknown>) => Record<string, unknown>
      }
      const routes: RouteCase[] = [
        { op: 'session/open', method: 'POST', path: '/sessions', fields: {}, headers: dev },
        {
          op: 'web/recovery',
          method: 'POST',
          path: '/web/recovery',
          fields: { turnstileToken: 'synthetic' },
          headers: {},
        },
        {
          op: 'sync/request',
          method: 'POST',
          path: '/sync/request',
          fields: {},
          headers: auth,
          wrapOuter: (body) => ({ requested: true, ...body }),
        },
        {
          op: 'passkey/add',
          method: 'POST',
          path: '/passkeys',
          fields: { challengeToken, response: pkResponse },
          headers: auth,
        },
        {
          op: 'passkey/wrap',
          method: 'POST',
          path: '/passkeys/wrap',
          fields: { credentialId: pk.credentialId, wrapId: randomId(), keyEpoch: 0, wrap: fakeWrap() },
          headers: auth,
        },
        {
          op: 'passkey/remove',
          method: 'POST',
          path: '/passkeys/remove',
          fields: { credentialId: pk.credentialId },
          headers: auth,
        },
        {
          op: 'backup/delete',
          method: 'POST',
          path: '/backup/delete',
          fields: { slotId },
          headers: auth,
        },
        {
          op: 'account/delete',
          method: 'DELETE',
          path: '/account',
          fields: {},
          headers: auth,
        },
      ]

      for (const route of routes) {
        const legacy = await accountEnvelope(route.op, a.key, route.fields)
        const wrap = route.wrapOuter ?? ((b: Record<string, unknown>) => b)

        // Outer markers mixed with valid legacy long and compact envelopes.
        for (const marker of outerMarkers(a.accountId)) {
          const longRes = await requestJson(
            app,
            h.env,
            route.method,
            route.path,
            wrap({ ...legacy, ...marker }),
            route.headers
          )
          expect(longRes, `${route.op} long ${JSON.stringify(marker)}`).toMatchObject({
            status: 400,
            body: { code: 'bad_request' },
          })
          const compactRes = await requestJson(
            app,
            h.env,
            route.method,
            route.path,
            wrap({ ...compact(legacy), ...marker }),
            route.headers
          )
          expect(compactRes, `${route.op} compact ${JSON.stringify(marker)}`).toMatchObject({
            status: 400,
            body: { code: 'bad_request' },
          })
        }

        // Partial v2 markers without legacy signature.
        for (const partial of [
          { accountId: a.accountId, payload: legacy.payload },
          { keyEpoch: 0, payload: legacy.payload },
          { protocolVersion: 2, accountId: a.accountId },
          { keyGeneration: 3 },
        ]) {
          const partialRes = await requestJson(
            app,
            h.env,
            route.method,
            route.path,
            wrap(partial),
            route.headers
          )
          expect(partialRes, `${route.op} partial ${JSON.stringify(partial)}`).toMatchObject({
            status: 400,
            body: { code: 'bad_request' },
          })
        }

        // Inner legacy payload markers (`keyGeneration`, `protocolVersion`, `proof`).
        for (const inner of innerMarkers) {
          const tainted = await accountEnvelope(route.op, a.key, { ...route.fields, ...inner })
          const innerRes = await requestJson(
            app,
            h.env,
            route.method,
            route.path,
            wrap(tainted),
            route.headers
          )
          expect(innerRes, `${route.op} inner ${JSON.stringify(inner)}`).toMatchObject({
            status: 400,
            body: { code: 'bad_request' },
          })
        }
      }

      // No mutation occurred anywhere.
      expect(snapshot()).toEqual(before)
      expect(await h.env.ACCOUNT_BACKUPS!.head(backupKey)).not.toBeNull()
    }
  )

  it('rejects outer and inner markers on readAccountProof before any D1 proof lookup', async () => {
    const { a } = await fixture(true)
    const legacy = await accountEnvelope('session/open', a.key)
    const prepare = vi.spyOn(h.accountsDb!, 'prepare')
    for (const body of [
      { ...legacy, accountId: a.accountId },
      { ...legacy, keyEpoch: 0 },
      { ...legacy, keyGeneration: 3 },
      { ...compact(legacy), accountId: a.accountId },
      { ...compact(legacy), keyEpoch: 0 },
      await accountEnvelope('session/open', a.key, { keyGeneration: 3 }),
    ]) {
      prepare.mockClear()
      expect(await post('/sessions', body, dev)).toMatchObject({
        status: 400,
        body: { code: 'bad_request' },
      })
      expect(prepare).not.toHaveBeenCalled()
    }
  })

  it('keeps genuine v1 long/compact envelopes, legitimate inner accountId/keyEpoch, bearer paths, and v2 HTTP 426 flow', async () => {
    const { a, activateFixture } = await fixture(false)
    await h.kv.put('sync:entitlement', 'everyone')

    // Legitimate inner accountId on session/open (long and compact v1).
    const longOpen = await post(
      '/sessions',
      await accountEnvelope('session/open', a.key, {
        accountId: a.accountId,
        appVersion: '1.47.0',
        capabilities: ['sync-everyone'],
      }),
      dev
    )
    expect(longOpen.status).toBe(201)
    const compactOpen = await post(
      '/sessions',
      compact(
        await accountEnvelope('session/open', a.key, {
          accountId: a.accountId,
          appVersion: '1.47.0',
          capabilities: ['sync-everyone'],
        })
      ),
      dev
    )
    expect(compactOpen.status).toBe(201)
    const auth = bearer((compactOpen.body as { accessToken: string }).accessToken)

    // Legitimate inner keyEpoch on passkey/wrap (long and compact v1).
    const options = await post('/passkeys/register/options', {}, auth)
    const { options: creation, challengeToken, userHandle } = options.body
    const pk = await SoftPasskey.create('ES256', creation.rp.id, userHandle)
    const pkResponse = await pk.register(creation)
    expect(
      (await post('/passkeys', await accountEnvelope('passkey/add', a.key, { response: pkResponse, challengeToken }), auth)).status
    ).toBe(200)
    expect(
      (
        await post(
          '/passkeys/wrap',
          await accountEnvelope('passkey/wrap', a.key, {
            credentialId: pk.credentialId,
            wrapId: randomId(),
            keyEpoch: 0,
            wrap: fakeWrap(),
          }),
          auth
        )
      ).status
    ).toBe(200)
    expect(
      (
        await post(
          '/passkeys/wrap',
          compact(
            await accountEnvelope('passkey/wrap', a.key, {
              credentialId: pk.credentialId,
              wrapId: randomId(),
              keyEpoch: 0,
              wrap: fakeWrap(),
            })
          ),
          auth
        )
      ).status
    ).toBe(200)

    // Compact v1 sync/request and unchanged bearer paths.
    expect(
      (await post('/sync/request', { requested: true, ...compact(await accountEnvelope('sync/request', a.key)) }, auth)).status
    ).toBe(200)
    expect((await post('/sync/request', { requested: false }, auth)).status).toBe(200)
    expect((await requestJson(app, h.env, 'GET', '/account', undefined, auth)).status).toBe(200)
    expect((await post('/backup/list', {}, auth)).status).toBe(200)

    // After commit, genuine v1 long and compact envelopes still return HTTP 426.
    await activateFixture()
    for (const body of [
      await accountEnvelope('session/open', a.key, { accountId: a.accountId }),
      compact(await accountEnvelope('session/open', a.key, { accountId: a.accountId })),
    ]) {
      expect(await post('/sessions', body, dev)).toMatchObject({
        status: 426,
        body: { code: 'upgrade_required' },
      })
    }
    expect(
      await post(
        '/web/recovery',
        compact(await accountEnvelope('web/recovery', a.key, { turnstileToken: 'synthetic' }))
      )
    ).toMatchObject({ status: 426, body: { code: 'upgrade_required' } })
  })

  it('enforces strict outer and inner markers across legacy verifiedBody, verifiedHeaders, handoff, and rekey readers', async () => {
    await h.kv.put('auth:legacy', 'on')
    const { a } = await fixture(false)
    const freshKey = await SigningKey.generate()
    const channelId = randomId()
    const verifier = await sha256B64u(new Uint8Array(16).fill(7))
    const slotId = randomId()
    const blob = new Uint8Array([4, 5, 6])
    const blobSha = await sha256B64u(blob)

    // 1. verifiedBody: account/register, account/info, backup/list, backup/get, backup/delete, web/signup
    const regLegacy = await accountEnvelope('account/register', freshKey)
    for (const marker of outerMarkers(a.accountId)) {
      expect(await post('/account/register', { ...regLegacy, ...marker })).toMatchObject({
        status: 400,
        body: { code: 'bad_request' },
      })
      expect(await post('/account/register', { ...compact(regLegacy), ...marker })).toMatchObject({
        status: 400,
        body: { code: 'bad_request' },
      })
    }
    for (const inner of innerMarkers) {
      expect(
        await post('/account/register', await accountEnvelope('account/register', freshKey, inner))
      ).toMatchObject({ status: 400, body: { code: 'bad_request' } })
    }
    expect(
      h.accountsDb!.db.prepare('SELECT id FROM accounts WHERE account_pub = ?').get(freshKey.publicKey)
    ).toBeUndefined()
    // Genuine compact account/register still succeeds.
    expect((await post('/account/register', compact(regLegacy))).status).toBe(200)

    for (const [path, op, fields] of [
      ['/account/info', 'account/info', {}],
      ['/backup/list', 'backup/list', {}],
      ['/backup/get', 'backup/get', { slotId }],
      ['/backup/delete', 'backup/delete', { slotId }],
      ['/web/signup', 'web/signup', { challengeToken: 't', response: {} }],
    ] as const) {
      const env = await accountEnvelope(op, a.key, fields)
      for (const marker of outerMarkers(a.accountId)) {
        expect(await post(path, { ...env, ...marker }), `${op} outer`).toMatchObject({
          status: 400,
          body: { code: 'bad_request' },
        })
        expect(await post(path, { ...compact(env), ...marker }), `${op} compact`).toMatchObject({
          status: 400,
          body: { code: 'bad_request' },
        })
      }
      for (const inner of innerMarkers) {
        expect(
          await post(path, await accountEnvelope(op, a.key, { ...fields, ...inner })),
          `${op} inner`
        ).toMatchObject({ status: 400, body: { code: 'bad_request' } })
      }
    }
    // Genuine compact account/info and backup/list still succeed while uncommitted.
    expect((await post('/account/info', compact(await accountEnvelope('account/info', a.key)))).status).toBe(200)
    expect((await post('/backup/list', compact(await accountEnvelope('backup/list', a.key)))).status).toBe(200)

    // 2. verifiedHeaders: backup/put legacy headers reject inner keyGeneration/protocolVersion/proof
    const putBackup = async (headers: Record<string, string>) => {
      const res = await accountsApp.request(
        '/backup/put',
        {
          method: 'POST',
          headers: {
            'content-length': String(blob.byteLength),
            'cf-connecting-ip': nextTestIp(),
            ...headers,
          },
          body: blob,
        },
        h.env
      )
      return { status: res.status, body: await res.json() }
    }
    for (const inner of innerMarkers) {
      const tainted = await accountEnvelope('backup/put', a.key, {
        slotId,
        size: blob.byteLength,
        sha256: blobSha,
        ...inner,
      })
      expect(
        await putBackup({ 'x-ww-payload': tainted.payload, 'x-ww-signature': tainted.signature })
      ).toMatchObject({ status: 400, body: { code: 'bad_request' } })
      expect(
        await putBackup({ 'x-ww-p': tainted.payload, 'x-ww-s': tainted.signature })
      ).toMatchObject({ status: 400, body: { code: 'bad_request' } })
    }
    expect(await h.env.ACCOUNT_BACKUPS!.head(backupObjectKey(a.accountId, slotId))).toBeNull()
    const cleanPut = await accountEnvelope('backup/put', a.key, {
      slotId,
      size: blob.byteLength,
      sha256: blobSha,
    })
    expect(
      (await putBackup({ 'x-ww-p': cleanPut.payload, 'x-ww-s': cleanPut.signature })).status
    ).toBe(200)

    // 3. handoff.ts: legacy handoff/open, status, send, cancel
    for (const [path, op, fields] of [
      ['/handoff/open', 'handoff/open', { channelId, verifier }],
      ['/handoff/status', 'handoff/status', { channelId }],
      ['/handoff/send', 'handoff/send', { channelId, key: b64u(new Uint8Array([1, 2])) }],
      ['/handoff/cancel', 'handoff/cancel', { channelId }],
    ] as const) {
      const env = await accountEnvelope(op, a.key, fields)
      for (const marker of outerMarkers(a.accountId)) {
        expect(await post(path, { ...env, ...marker }), `${op} outer`).toMatchObject({
          status: 400,
          body: { code: 'bad_request' },
        })
        expect(await post(path, { ...compact(env), ...marker }), `${op} compact`).toMatchObject({
          status: 400,
          body: { code: 'bad_request' },
        })
      }
      for (const inner of innerMarkers) {
        expect(
          await post(path, await accountEnvelope(op, a.key, { ...fields, ...inner })),
          `${op} inner`
        ).toMatchObject({ status: 400, body: { code: 'bad_request' } })
      }
    }
    // Genuine compact legacy handoff/open and bearer handoff/cancel still work.
    expect(
      (
        await post(
          '/handoff/open',
          compact(await accountEnvelope('handoff/open', a.key, { channelId, verifier }))
        )
      ).status
    ).toBe(200)
    expect((await post('/handoff/cancel', { channelId }, bearer(a.accessToken))).status).toBe(200)

    // 4. rekey.ts: account/rekey rejects outer markers & inner version markers, keeps inner keyEpoch + compact
    const newKey = await SigningKey.generate()
    const rekeyLong = await signRekey(a.key, newKey)
    const rekeyCompact = await signRekey(a.key, newKey, {}, true)
    for (const marker of outerMarkers(a.accountId)) {
      expect(await post('/account/rekey', { ...rekeyLong, ...marker }, bearer(a.accessToken))).toMatchObject({
        status: 400,
        body: { code: 'bad_request' },
      })
      expect(await post('/account/rekey', { ...rekeyCompact, ...marker }, bearer(a.accessToken))).toMatchObject({
        status: 400,
        body: { code: 'bad_request' },
      })
    }
    for (const inner of innerMarkers) {
      expect(
        await post('/account/rekey', await signRekey(a.key, newKey, inner), bearer(a.accessToken))
      ).toMatchObject({ status: 400, body: { code: 'bad_request' } })
    }
    expect(
      h.accountsDb!.db.prepare('SELECT key_epoch FROM accounts WHERE id = ?').get(a.accountId)
    ).toEqual({ key_epoch: 0 })
    // Genuine compact account/rekey with legitimate inner keyEpoch succeeds.
    expect(
      (await post('/account/rekey', await signRekey(a.key, newKey, {}, true), bearer(a.accessToken))).status
    ).toBe(200)
    expect(
      h.accountsDb!.db.prepare('SELECT key_epoch FROM accounts WHERE id = ?').get(a.accountId)
    ).toEqual({ key_epoch: 1 })

    // Committed account: mixed markers return 400 (no 426 leak), genuine v1 returns 426.
    const { a: committedAcc } = await fixture(true)
    const infoEnv = await accountEnvelope('account/info', committedAcc.key)
    expect(await post('/account/info', { ...infoEnv, accountId: committedAcc.accountId })).toMatchObject({
      status: 400,
      body: { code: 'bad_request' },
    })
    expect(await post('/account/info', { ...infoEnv, keyEpoch: 0 })).toMatchObject({
      status: 400,
      body: { code: 'bad_request' },
    })
    expect(await post('/account/info', compact(infoEnv))).toMatchObject({
      status: 426,
      body: { code: 'upgrade_required' },
    })
    const handoffEnv = await accountEnvelope('handoff/status', committedAcc.key, { channelId })
    expect(await post('/handoff/status', { ...handoffEnv, accountId: committedAcc.accountId })).toMatchObject({
      status: 400,
      body: { code: 'bad_request' },
    })
    expect(await post('/handoff/status', compact(handoffEnv))).toMatchObject({
      status: 426,
      body: { code: 'upgrade_required' },
    })
  })
})
