import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_PROOF_MAX_PAYLOAD_BYTES,
  ACCOUNT_PROOF_OPERATIONS,
  signAccountEnvelope,
  type AccountProofOperation,
} from '@shared/pq/accountEnvelope'
import {
  derivePqKeypairFromSeed,
  encodeBase64Url,
  signProof,
  type PqKeypair,
} from '@shared/pq/proofs'
import { ACCOUNT_LIMITS } from '../accounts/contracts'
import { createAccountsRoutes } from '../accounts/route'
import { accountProofs } from '../accounts/schema'
import { accountsDb } from '../accounts/store'
import { BUDDIES_LIMITS } from '../buddies/contracts'
import { openTestSession } from '../test/accounts'
import { createHarness } from '../test/buddies'
import { reserveProof } from '../test/proofGuard'
import { verifyAccountEnvelope } from './accountEnvelope'
import { loadCommittedAccountProof } from './committedAccount'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: DurableObjectState,
      public env: unknown
    ) {}
  },
}))

const b64 = (size: number, value = 1) =>
  encodeBase64Url(new Uint8Array(size).fill(value))
const encode = (p: unknown) => new TextEncoder().encode(JSON.stringify(p))
const ref = { accountId: b64(16), keyEpoch: 2, keyGeneration: 7 }
const base = () => ({ accountPub: b64(32), nonce: b64(16, 2), ts: Date.now() })
let key: PqKeypair
beforeAll(async () => {
  key = await derivePqKeypairFromSeed(new Uint8Array(32).fill(3))
})
const lookup = async () => ({
  accountId: ref.accountId,
  keyEpoch: ref.keyEpoch,
  generation: ref.keyGeneration,
  accountPub: b64(32),
  minimumVersion: 2,
  publicKey: key.publicKey,
})
const sign = (op: AccountProofOperation, extra = {}) =>
  signAccountEnvelope(op, ref, encode({ ...base(), ...extra }), (ctx) =>
    signProof(ctx, key)
  )

describe('account proof verification', () => {
  const fields = {
    'session/open': {
      accountId: ref.accountId,
      attestation: { protocolVersion: 1 },
      appVersion: '3.1.0',
    },
    'sync/request': {},
    'account/delete': {},
    'backup/delete': { slotId: b64(16, 6) },
    'web/recovery': { turnstileToken: 'synthetic' },
    'passkey/add': { challengeToken: 'test', response: {} },
    'passkey/wrap': {
      credentialId: 'test',
      wrapId: b64(16),
      keyEpoch: 2,
      wrap: b64(73),
    },
    'passkey/remove': { credentialId: 'test' },
  } satisfies Record<AccountProofOperation, object>

  it.each(ACCOUNT_PROOF_OPERATIONS)(
    'verifies %s with the stored key and existing field parser',
    async (op) => {
      const body = await sign(op, fields[op])
      const load = vi.fn(lookup)
      expect(await verifyAccountEnvelope(op, body, load)).toMatchObject({
        ok: true,
        accountId: ref.accountId,
        keyEpoch: 2,
        verifiedProof: { publicKey: key.publicKey, generation: 7 },
        fields: fields[op],
        payload: { accountPub: b64(32) },
      })
      expect(load).toHaveBeenCalledExactlyOnceWith(ref.accountId)
    }
  )

  it('looks up the current epoch and excludes reserved, stale and deleted credentials', async () => {
    const h = await createHarness()
    const d1 = h.env.ACCOUNTS_DB!
    const a = await openTestSession(createAccountsRoutes() as never, h.env)
    const advance = reserveProof(h, a.accountId)
    const load = (id: string) => loadCommittedAccountProof(d1, id)
    const request = await signAccountEnvelope(
      'session/open',
      {
        ...ref,
        accountId: a.accountId,
        keyEpoch: 0,
      },
      encode({ ...base(), accountPub: a.key.publicKey }),
      (ctx) => signProof(ctx, key)
    )
    expect(
      await verifyAccountEnvelope('session/open', request, load)
    ).toMatchObject({ ok: false })
    advance()
    await accountsDb(d1)
      .insert(accountProofs)
      .values({
        accountId: a.accountId,
        keyEpoch: 0,
        minimumVersion: 2,
        publicKey: key.publicKey,
        generation: 7,
        committedAt: new Date(),
      })
      .run()
    expect(
      await verifyAccountEnvelope('session/open', request, load)
    ).toMatchObject({ ok: true })
    h.accountsDb!.db.prepare(
      'UPDATE accounts SET key_epoch = 1 WHERE id = ?'
    ).run(a.accountId)
    expect(await load(a.accountId)).toBeNull()
    h.accountsDb!.db.prepare('DELETE FROM accounts WHERE id = ?').run(
      a.accountId
    )
    expect(await load(a.accountId)).toBeNull()
  })

  it('refuses cross-operation, subject, epoch, generation and payload substitutions', async () => {
    const body = await sign('sync/request')
    const stored = await lookup()
    const rejected = { ok: false, error: 'bad_signature' }
    expect(await verifyAccountEnvelope('account/delete', body, lookup)).toEqual(
      rejected
    )
    for (const [change, db] of [
      [{ accountId: b64(16, 3) }, { accountId: b64(16, 3) }],
      [{ keyEpoch: 8 }, { keyEpoch: 8 }],
      [{ keyGeneration: 9 }, { generation: 9 }],
      [
        { payload: encodeBase64Url(encode({ ...base(), nonce: b64(16, 5) })) },
        {},
      ],
      [{ proof: b64(3309) }, {}],
    ]) {
      expect(
        await verifyAccountEnvelope(
          'sync/request',
          { ...body, ...change },
          async () => ({
            ...stored,
            ...db,
          })
        )
      ).toEqual(rejected)
    }
    for (const changed of [
      { accountId: b64(16, 3) },
      { minimumVersion: 1 },
      { keyEpoch: 0 },
      { generation: 1 },
      { accountPub: b64(32, 6) },
      { publicKey: b64(1952) },
    ]) {
      expect(
        await verifyAccountEnvelope('sync/request', body, async () => ({
          ...stored,
          ...changed,
        }))
      ).toEqual(rejected)
    }
  })

  it('rejects malformed, mixed and stale requests before any database lookup', async () => {
    const body = await sign('session/open')
    const load = vi.fn(lookup)
    for (const change of [
      { proof: undefined },
      { proof: body.proof + '=' },
      { signature: b64(64) },
      { publicKey: key.publicKey },
      { protocolVersion: 1 },
      { protocolVersion: undefined },
      { accountId: 'A'.repeat(21) + 'B' },
      { keyGeneration: 0 },
      { keyEpoch: -1 },
      { payload: 'ew' },
      { payload: '_w' },
      { payload: body.payload + '=' },
    ]) {
      expect(
        await verifyAccountEnvelope(
          'session/open',
          { ...body, ...change },
          load
        )
      ).toMatchObject({ ok: false })
    }
    for (const extra of [
      { accountId: b64(16, 2) },
      { signature: b64(64) },
      { proof: null },
      { protocolVersion: 2 },
      { keyGeneration: 7 },
      { keyEpoch: 0 },
      { nonce: 'A'.repeat(21) + 'B' },
      { ts: Date.now() + 0.5 },
      { accountPub: b64(32) + '=' },
      { ticket: 't', attestation: {} },
    ]) {
      expect(
        await verifyAccountEnvelope(
          'session/open',
          await sign('session/open', extra),
          load
        )
      ).toEqual({ ok: false, error: 'bad_request' })
    }
    expect(
      await verifyAccountEnvelope(
        'passkey/wrap',
        await sign('passkey/wrap', { ...fields['passkey/wrap'], keyEpoch: 3 }),
        load
      )
    ).toEqual({ ok: false, error: 'bad_request' })
    expect(
      await verifyAccountEnvelope(
        'session/open',
        await sign('session/open', {
          ts: Date.now() - BUDDIES_LIMITS.timestampSkewMs - 1,
        }),
        load
      )
    ).toEqual({ ok: false, error: 'stale' })
    expect(
      await verifyAccountEnvelope(
        'session/open',
        await sign('session/open', {
          device: 'a'.repeat(ACCOUNT_LIMITS.sessionDeviceChars + 1),
        }),
        load
      )
    ).toEqual({ ok: false, error: 'too_large' })
    expect(
      await verifyAccountEnvelope(
        'passkey/add',
        await sign('passkey/add', {
          response: 'x'.repeat(ACCOUNT_LIMITS.passkeyResponseChars),
        }),
        load
      )
    ).toEqual({ ok: false, error: 'too_large' })
    expect(load).not.toHaveBeenCalled()
  })

  it('keeps even a full payload inside the request limit and sends no public key', async () => {
    const bytes = encode(base())
    const padded = new Uint8Array(ACCOUNT_PROOF_MAX_PAYLOAD_BYTES).fill(32)
    padded.set(bytes)
    const body = await signAccountEnvelope('session/open', ref, padded, (ctx) =>
      signProof(ctx, key)
    )
    expect(encode(body).length).toBeLessThan(BUDDIES_LIMITS.requestBytes)
    const legacy = { payload: body.payload, signature: b64(64) }
    expect(encode(body).length - encode(legacy).length).toBeLessThan(4500)
    expect(JSON.stringify(body)).not.toContain(key.publicKey)
    expect(
      await verifyAccountEnvelope('session/open', body, lookup)
    ).toMatchObject({ ok: true })
    expect(
      await verifyAccountEnvelope(
        'session/open',
        { ...body, payload: body.payload + 'AA' },
        lookup
      )
    ).toEqual({ ok: false, error: 'too_large' })
  })

  it('fails closed on unavailable crypto and snapshots inputs before asynchronous lookup', async () => {
    const body = await sign('session/open')
    vi.stubGlobal('crypto', {})
    try {
      expect(await verifyAccountEnvelope('session/open', body, lookup)).toEqual(
        { ok: false, error: 'unavailable' }
      )
    } finally {
      vi.unstubAllGlobals()
    }
    const pending = verifyAccountEnvelope('session/open', body, lookup)
    body.keyEpoch++
    body.proof = ''
    expect(await pending).toMatchObject({ ok: true, keyEpoch: 2 })
  })
})
