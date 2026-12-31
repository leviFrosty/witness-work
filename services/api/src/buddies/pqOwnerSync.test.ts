import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  derivePqKeypairFromSeed,
  encodeBase64Url,
  signProof,
  type PqKeypair,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'
import {
  SigningKey,
  b64u,
  blobOfSize,
  createHarness,
  envelope,
  randomBytes,
  randomId,
  relayError,
  type Harness,
} from '../test/buddies'
import {
  bearer,
  openTestSession,
  requestJson,
  type TestSession,
} from '../test/accounts'
import { reserveProof } from '../test/proofGuard'
import {
  accountSignedMessage,
  inboxLinkMessage,
  rekeyNewKeyMessage,
} from '../accounts/contracts'
import { createAccountsRoutes } from '../accounts/route'
import { resetAccountStatusCache } from '../accounts/auth'
import { accountProofs } from '../accounts/schema'
import { accountsDb, setAccountStatus } from '../accounts/store'
import {
  BUDDIES_CLIENT_HEADER,
  BUDDIES_NOTIFICATION_SERVICE_CLIENT,
  BUDDIES_OPS,
} from './contracts'
import { BUDDIES_ABUSE_LIMITS, SignerBudget } from './limits'
import { BuddyInbox } from './inboxDO'
import {
  BUDDIES_INBOX_SYNC_PQ_OP,
  BUDDIES_PQ_SYNC_MAX_PAYLOAD_BYTES,
  OWNER_PROOF_SCHEMA,
  parsePqOwnerSyncEnvelope,
  pqOwnerSyncContext,
  verifyCommittedOwnerSyncProof,
  type PqOwnerSyncWireEnvelope,
} from './pqOwnerSync'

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

const START = Date.UTC(2026, 9, 30, 12)
const encoder = new TextEncoder()
const accountsApp = createAccountsRoutes() as never
const EXTENSION = {
  [BUDDIES_CLIENT_HEADER]: BUDDIES_NOTIFICATION_SERVICE_CLIENT,
}
const KEY_CHANGED = {
  status: 401,
  body: relayError('unauthorized', { reason: 'key_changed' }),
}

const seedOf = (fill: number): Uint8Array => {
  const bytes = new Uint8Array(PQ_PROOF_SIZES.seedBytes)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (fill + i * 13) & 0xff
  return bytes
}

/** Exact byte format from `targets/notification-service/BuddiesInboxFetch.swift` `InboxFetch.payload`. */
const swiftInboxFetchPayloadBytes = (fields: {
  inboxId: string
  since: number
  ts: number
  nonce: string
}): Uint8Array<ArrayBuffer> => {
  const encoded = encoder.encode(
    `{"inboxId":"${fields.inboxId}","since":${fields.since},"ts":${fields.ts},"nonce":"${fields.nonce}"}`
  )
  const out = new Uint8Array(encoded.byteLength)
  out.set(encoded)
  return out
}

let accountPqKey: PqKeypair
let accountPqKeyB: PqKeypair
let ownerPqKey1: PqKeypair
let ownerPqKey2: PqKeypair
let strangerPqKey: PqKeypair

beforeAll(async () => {
  ;[accountPqKey, accountPqKeyB, ownerPqKey1, ownerPqKey2, strangerPqKey] =
    await Promise.all([
      derivePqKeypairFromSeed(seedOf(0x11)),
      derivePqKeypairFromSeed(seedOf(0x22)),
      derivePqKeypairFromSeed(seedOf(0x33)),
      derivePqKeypairFromSeed(seedOf(0x44)),
      derivePqKeypairFromSeed(seedOf(0x55)),
    ])
})

let h: Harness

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  resetAccountStatusCache()
  h = await createHarness()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type Holder = Pick<TestSession, 'accountId' | 'accessToken' | 'key'>

interface Inbox {
  inboxId: string
  owner: SigningKey
}

const phone = () => openTestSession(accountsApp, h.env)
const legacyOff = () => h.kv.put('auth:legacy', 'off')
const legacyOn = () => h.kv.put('auth:legacy', 'on')

const nonceRows = (inboxId: string): number =>
  Number(
    h.inboxes.storage(inboxId).query('SELECT COUNT(*) AS n FROM nonce')[0].n
  )

const linkedInbox = async (holder: Holder): Promise<Inbox> => {
  const inbox: Inbox = { inboxId: randomId(), owner: await SigningKey.generate() }
  const response = await h.post(
    '/inbox/register',
    await envelope(
      'inbox/register',
      {
        inboxId: inbox.inboxId,
        ownerPub: inbox.owner.publicKey,
        account: {
          accountId: holder.accountId,
          signature: b64u(
            await holder.key.sign(
              inboxLinkMessage(
                holder.accountId,
                inbox.inboxId,
                inbox.owner.publicKey
              )
            )
          ),
        },
        ts: Date.now(),
        nonce: randomId(),
      },
      inbox.owner
    ),
    bearer(holder.accessToken)
  )
  expect(response).toEqual({
    status: 200,
    body: { ok: true, accountId: holder.accountId },
  })
  return inbox
}

/** Seeds synthetic committed `account_proofs` in D1 (no active cutover exists). */
const seedCommittedAccountProof = async (
  accountId: string,
  opts: {
    publicKey?: string
    keyEpoch?: number
    generation?: number
    minimumVersion?: number
  } = {}
) => {
  const guardExists = h.accountsDb!.db
    .prepare('SELECT 1 FROM account_proof_guards WHERE account_id = ?')
    .get(accountId)
  if (!guardExists) {
    reserveProof(h, accountId)()
  }
  await accountsDb(h.env.ACCOUNTS_DB!)
    .insert(accountProofs)
    .values({
      accountId,
      minimumVersion: opts.minimumVersion ?? 2,
      publicKey: opts.publicKey ?? accountPqKey.publicKey,
      generation: opts.generation ?? 1,
      keyEpoch: opts.keyEpoch ?? 0,
      committedAt: new Date(Date.now()),
    })
    .run()
}

/** Seeds synthetic dormant `owner_proof` directly in the inbox DO SQLite. */
const seedCommittedOwnerProof = (
  inboxId: string,
  opts: {
    publicKey?: string
    keyGeneration?: number
    keyEpoch?: number
    minimumVersion?: number
    revokedAt?: number | null
  } = {}
) => {
  const storage = h.inboxes.storage(inboxId)
  storage.query(OWNER_PROOF_SCHEMA)
  storage.query(
    `INSERT OR REPLACE INTO owner_proof
       (singleton, minimum_version, public_key, key_generation, key_epoch, committed_at, revoked_at)
     VALUES (1, ?, ?, ?, ?, ?, ?)`,
    opts.minimumVersion ?? 2,
    opts.publicKey ?? ownerPqKey1.publicKey,
    opts.keyGeneration ?? 1,
    opts.keyEpoch ?? 0,
    Date.now(),
    opts.revokedAt ?? null
  )
}

/** Signs a v2 PQ `inbox/sync` wire envelope using exact Swift `InboxFetch.payload` bytes. */
const makePqSyncBody = async (
  args: {
    accountId: string
    inboxId: string
    keyEpoch?: number
    keyGeneration?: number
    since?: number
    ts?: number
    nonce?: string
    payloadBytes?: Uint8Array<ArrayBuffer>
    operation?: string
    subjectId?: string
    peerId?: string
  },
  signingKey: PqKeypair = ownerPqKey1
): Promise<PqOwnerSyncWireEnvelope> => {
  const keyEpoch = args.keyEpoch ?? 0
  const keyGeneration = args.keyGeneration ?? 1
  const payloadBytes =
    args.payloadBytes ??
    swiftInboxFetchPayloadBytes({
      inboxId: args.inboxId,
      since: args.since ?? 0,
      ts: args.ts ?? Date.now(),
      nonce: args.nonce ?? randomId(),
    })
  const signed = await signProof(
    {
      operation: args.operation ?? BUDDIES_INBOX_SYNC_PQ_OP,
      subjectId: args.subjectId ?? args.inboxId,
      peerId: args.peerId ?? args.accountId,
      keyEpoch,
      keyGeneration,
      payloadBytes,
    },
    signingKey
  )
  return {
    protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
    accountId: args.accountId,
    keyEpoch,
    keyGeneration,
    payload: encodeBase64Url(payloadBytes),
    proof: signed.signature,
  }
}

const legacySync = async (
  inbox: Inbox,
  headers: Record<string, string> = EXTENSION,
  fields: Record<string, unknown> = {}
) =>
  h.post(
    '/inbox/sync',
    await envelope(
      'inbox/sync',
      {
        inboxId: inbox.inboxId,
        since: 0,
        ts: Date.now(),
        nonce: randomId(),
        ...fields,
      },
      inbox.owner
    ),
    headers
  )

const addWriterEvent = async (
  inbox: Inbox,
  holder: Holder,
  kind = 'plan.joined'
) => {
  const slotId = randomId()
  const writer = await SigningKey.generate()
  expect(
    (
      await h.post(
        '/slot/add',
        { inboxId: inbox.inboxId, slotId, writerPub: writer.publicKey },
        bearer(holder.accessToken)
      )
    ).status
  ).toBe(200)
  const eventId = randomId()
  expect(
    (
      await h.post(
        '/event/put',
        await envelope(
          'event/put',
          {
            inboxId: inbox.inboxId,
            slotId,
            eventId,
            kind,
            blob: blobOfSize(48),
            push: false,
            ts: Date.now(),
            nonce: randomId(),
          },
          writer
        )
      )
    ).status
  ).toBe(200)
  return { slotId, eventId, writer }
}

const rekeyAccount = async (holder: Holder): Promise<Holder> => {
  const newKey = await SigningKey.generate()
  const [{ key_epoch: keyEpoch }] = h.accountsDb!.db
    .prepare('SELECT key_epoch FROM accounts WHERE id = ?')
    .all(holder.accountId) as { key_epoch: number }[]
  const bytes = encoder.encode(
    JSON.stringify({
      accountPub: holder.key.publicKey,
      ts: Date.now(),
      nonce: randomId(),
      newAccountPub: newKey.publicKey,
      keyEpoch,
      history: b64u(randomBytes(300)),
    })
  )
  const response = await requestJson(
    accountsApp,
    h.env,
    'POST',
    '/account/rekey',
    {
      payload: b64u(bytes),
      signature: b64u(
        await holder.key.sign(accountSignedMessage('account/rekey', bytes))
      ),
      newSignature: b64u(await newKey.sign(rekeyNewKeyMessage(bytes))),
    },
    bearer(holder.accessToken)
  )
  expect(response.status).toBe(200)
  return { ...holder, key: newKey, accessToken: response.body.accessToken }
}

describe('parsePqOwnerSyncEnvelope (strict wire contract)', () => {
  it('parses the exact v2 JSON shape and preserves exact Swift InboxFetch.payload bytes', async () => {
    const accountId = randomId()
    const inboxId = randomId()
    const nonce = randomId()
    const payloadBytes = swiftInboxFetchPayloadBytes({
      inboxId,
      since: 7,
      ts: START,
      nonce,
    })
    const wire = await makePqSyncBody({
      accountId,
      inboxId,
      keyEpoch: 0,
      keyGeneration: 1,
      payloadBytes,
    })
    const parsed = parsePqOwnerSyncEnvelope(wire)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.accountId).toBe(accountId)
    expect(parsed.value.inboxId).toBe(inboxId)
    expect(parsed.value.keyEpoch).toBe(0)
    expect(parsed.value.keyGeneration).toBe(1)
    expect(parsed.value.since).toBe(7)
    expect(parsed.value.ts).toBe(START)
    expect(parsed.value.nonce).toBe(nonce)
    expect(parsed.value.payloadBytes).toEqual(payloadBytes)
    expect(pqOwnerSyncContext(parsed.value)).toEqual({
      operation: 'buddies/inbox/sync',
      subjectId: inboxId,
      peerId: accountId,
      keyEpoch: 0,
      keyGeneration: 1,
      payloadBytes,
    })
    expect(
      await verifyCommittedOwnerSyncProof(parsed.value, ownerPqKey1.publicKey)
    ).toEqual({ ok: true, value: true })
  })

  it('rejects malformed shapes, extra/missing fields, non-canonical encoding, and bad bounds', async () => {
    const accountId = randomId()
    const inboxId = randomId()
    const nonce = randomId()
    const valid = await makePqSyncBody({ accountId, inboxId, nonce })

    // Non-canonical 16-byte b64url (trailing unused nibble bits non-zero: 'B' = 1)
    const nonCanonicalId = `${'A'.repeat(21)}B`
    const bomPayload = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...swiftInboxFetchPayloadBytes({ inboxId, since: 0, ts: START, nonce }),
    ])
    const oversizedPayload = encoder.encode(
      `{"inboxId":"${inboxId}","since":0,"ts":${START},"nonce":"${nonce}"${' '.repeat(BUDDIES_PQ_SYNC_MAX_PAYLOAD_BYTES)}}`
    )

    const badRequests: [string, unknown][] = [
      ['null', null],
      ['array', []],
      ['extra publicKey field', { ...valid, publicKey: ownerPqKey1.publicKey }],
      ['extra signature field', { ...valid, signature: 'x'.repeat(86) }],
      ['extra unknown field', { ...valid, extra: true }],
      [
        'missing proof',
        (({ proof: _, ...rest }) => rest)(valid),
      ],
      ['protocolVersion 1', { ...valid, protocolVersion: 1 }],
      ['protocolVersion 3', { ...valid, protocolVersion: 3 }],
      ['protocolVersion string', { ...valid, protocolVersion: '2' }],
      ['non-canonical accountId', { ...valid, accountId: nonCanonicalId }],
      ['padded accountId', { ...valid, accountId: `${accountId}==` }],
      ['negative keyEpoch', { ...valid, keyEpoch: -1 }],
      ['float keyEpoch', { ...valid, keyEpoch: 1.5 }],
      ['unsafe keyEpoch', { ...valid, keyEpoch: Number.MAX_SAFE_INTEGER + 1 }],
      ['zero keyGeneration', { ...valid, keyGeneration: 0 }],
      ['negative keyGeneration', { ...valid, keyGeneration: -1 }],
      ['float keyGeneration', { ...valid, keyGeneration: 1.2 }],
      ['string keyGeneration', { ...valid, keyGeneration: '1' }],
      ['non-string proof', { ...valid, proof: 123 }],
      ['empty payload', { ...valid, payload: '' }],
      ['padded payload', { ...valid, payload: `${valid.payload}=` }],
      ['UTF-8 BOM payload', { ...valid, payload: encodeBase64Url(bomPayload) }],
      [
        'invalid UTF-8 payload',
        { ...valid, payload: encodeBase64Url(Uint8Array.from([0x7b, 0xff])) },
      ],
      [
        'oversized payload',
        { ...valid, payload: encodeBase64Url(oversizedPayload) },
      ],
      [
        'extra field inside payload',
        {
          ...valid,
          payload: encodeBase64Url(
            encoder.encode(
              JSON.stringify({ inboxId, since: 0, ts: START, nonce, extra: 1 })
            )
          ),
        },
      ],
      [
        'accountId smuggled inside payload',
        {
          ...valid,
          payload: encodeBase64Url(
            encoder.encode(
              JSON.stringify({ inboxId, since: 0, ts: START, nonce, accountId })
            )
          ),
        },
      ],
      [
        'negative since',
        {
          ...valid,
          payload: encodeBase64Url(
            encoder.encode(
              JSON.stringify({ inboxId, since: -1, ts: START, nonce })
            )
          ),
        },
      ],
      [
        'float ts',
        {
          ...valid,
          payload: encodeBase64Url(
            encoder.encode(
              JSON.stringify({ inboxId, since: 0, ts: START + 0.5, nonce })
            )
          ),
        },
      ],
      [
        'non-canonical inboxId',
        {
          ...valid,
          payload: encodeBase64Url(
            encoder.encode(
              JSON.stringify({
                inboxId: nonCanonicalId,
                since: 0,
                ts: START,
                nonce,
              })
            )
          ),
        },
      ],
      [
        'non-canonical nonce',
        {
          ...valid,
          payload: encodeBase64Url(
            encoder.encode(
              JSON.stringify({
                inboxId,
                since: 0,
                ts: START,
                nonce: nonCanonicalId,
              })
            )
          ),
        },
      ],
    ]

    for (const [label, input] of badRequests) {
      expect(parsePqOwnerSyncEnvelope(input), label).toEqual({
        ok: false,
        error: 'bad_request',
      })
    }

    // Invalid ML-DSA-65 signature encoding/size returns bad_signature
    for (const badProof of [
      '',
      'short',
      `${valid.proof}=`,
      `${valid.proof.slice(0, -1)}!`,
    ]) {
      expect(parsePqOwnerSyncEnvelope({ ...valid, proof: badProof })).toEqual({
        ok: false,
        error: 'bad_signature',
      })
    }
  })

  it('returns unavailable when WebCrypto ML-DSA-65 provider is unavailable', async () => {
    const valid = await makePqSyncBody({
      accountId: randomId(),
      inboxId: randomId(),
    })
    const parsed = parsePqOwnerSyncEnvelope(valid)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const reject = () => Promise.reject(new Error('NotSupportedError'))
    const unsupported: PqSubtleCrypto = {
      importKey: reject,
      exportKey: reject,
      sign: reject,
      verify: reject,
    }
    expect(
      await verifyCommittedOwnerSyncProof(parsed.value, ownerPqKey1.publicKey, {
        subtle: unsupported,
      })
    ).toEqual({ ok: false, error: 'unavailable' })
  })
})

describe('v2 PQ Notification Service Extension inbox/sync', () => {
  it('exposes no public setter for dormant owner_proof on BuddyInbox', () => {
    const methods = Object.getOwnPropertyNames(BuddyInbox.prototype)
    expect(
      methods.filter((name) => /ownerproof|pqowner|set.*proof/i.test(name))
    ).toEqual([])
  })

  it('serves signed v2 inbox/sync for committed inbox with legacy switch off or on', async () => {
    const holder = await phone()
    const inbox = await linkedInbox(holder)
    const { eventId } = await addWriterEvent(inbox, holder)
    await seedCommittedAccountProof(holder.accountId)
    seedCommittedOwnerProof(inbox.inboxId)

    for (const switchState of ['off', 'on'] as const) {
      if (switchState === 'off') await legacyOff()
      else await legacyOn()

      const noncesBefore = nonceRows(inbox.inboxId)
      const body = await makePqSyncBody({
        accountId: holder.accountId,
        inboxId: inbox.inboxId,
        since: 0,
      })
      const response = await h.post('/inbox/sync', body, EXTENSION)
      expect(response.status, switchState).toBe(200)
      expect(response.body.ok).toBe(true)
      expect(response.body.events).toHaveLength(1)
      expect(response.body.events[0].eventId).toBe(eventId)
      expect(response.body.capabilities).toEqual({ photos: true })
      expect(nonceRows(inbox.inboxId)).toBe(noncesBefore + 1)

      // Cursor pagination with `since` works identically.
      const followUp = await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: inbox.inboxId,
          since: response.body.seq,
        }),
        EXTENSION
      )
      expect(followUp.status).toBe(200)
      expect(followUp.body.events).toEqual([])
    }
  })

  it('requires dedicated inbox owner key, never the account signing key or a request-supplied key', async () => {
    const holder = await phone()
    const inbox = await linkedInbox(holder)
    await seedCommittedAccountProof(holder.accountId, {
      publicKey: accountPqKey.publicKey,
    })
    seedCommittedOwnerProof(inbox.inboxId, { publicKey: ownerPqKey1.publicKey })
    await legacyOff()

    // Signed with the account's PQ signing key instead of the dedicated owner key
    const byAccountKey = await makePqSyncBody(
      { accountId: holder.accountId, inboxId: inbox.inboxId },
      accountPqKey
    )
    expect(await h.post('/inbox/sync', byAccountKey, EXTENSION)).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    // Signed with a stranger key (even if attacker tries to supply publicKey)
    const byStranger = await makePqSyncBody(
      { accountId: holder.accountId, inboxId: inbox.inboxId },
      strangerPqKey
    )
    expect(await h.post('/inbox/sync', byStranger, EXTENSION)).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    expect(
      await h.post(
        '/inbox/sync',
        { ...byStranger, publicKey: strangerPqKey.publicKey },
        EXTENSION
      )
    ).toEqual({
      status: 400,
      body: relayError('bad_request'),
    })

    // Defense-in-depth: even if DO owner_proof were synthetically seeded with the
    // account's signing key, refuse it.
    seedCommittedOwnerProof(inbox.inboxId, {
      publicKey: accountPqKey.publicKey,
    })
    expect(await h.post('/inbox/sync', byAccountKey, EXTENSION)).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET public_key = ? WHERE account_id = ?')
      .run(accountPqKey.publicKey + '=', holder.accountId)
    expect(await h.post('/inbox/sync', byAccountKey, EXTENSION)).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
  })

  it('requires exact x-buddies-client: notification-service, rejects other ops, and never mixes with bearer', async () => {
    const holder = await phone()
    const inbox = await linkedInbox(holder)
    await seedCommittedAccountProof(holder.accountId)
    seedCommittedOwnerProof(inbox.inboxId)

    const body = await makePqSyncBody({
      accountId: holder.accountId,
      inboxId: inbox.inboxId,
    })

    // Legacy off: missing or wrong client header -> 426
    await legacyOff()
    expect(await h.post('/inbox/sync', body)).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })
    for (const bad of ['Notification-Service', 'notification-services', 'app']) {
      expect(
        await h.post('/inbox/sync', body, { [BUDDIES_CLIENT_HEADER]: bad }),
        bad
      ).toEqual({
        status: 426,
        body: relayError('upgrade_required'),
      })
    }

    // Legacy on: missing or wrong client header -> 403 (never falls back to legacy)
    await legacyOn()
    expect(await h.post('/inbox/sync', body)).toEqual({
      status: 403,
      body: relayError('forbidden'),
    })
    expect(
      await h.post('/inbox/sync', body, { [BUDDIES_CLIENT_HEADER]: 'app' })
    ).toEqual({
      status: 403,
      body: relayError('forbidden'),
    })

    // Every other op refuses v2 bodies even with the extension header
    for (const op of BUDDIES_OPS) {
      if (op === 'inbox/sync') continue
      await legacyOff()
      expect((await h.post(`/${op}`, body, EXTENSION)).status, `${op} off`).toBe(
        426
      )
      await legacyOn()
      expect((await h.post(`/${op}`, body, EXTENSION)).status, `${op} on`).toBe(
        400
      )
    }

    // Authorization header present -> bearer path only, never falls back to v2 signed
    expect(
      await h.post('/inbox/sync', body, {
        ...EXTENSION,
        authorization: 'Bearer invalid.token',
      })
    ).toEqual({
      status: 401,
      body: relayError('unauthorized'),
    })

    // Even with an unmigrated valid bearer token + v2 markers -> 400 bad_request
    const unmigrated = await phone()
    const unmigratedInbox = await linkedInbox(unmigrated)
    expect(
      await h.post(
        '/inbox/sync',
        { inboxId: unmigratedInbox.inboxId, since: 0, protocolVersion: 2 },
        { ...EXTENSION, ...bearer(unmigrated.accessToken) }
      )
    ).toEqual({
      status: 400,
      body: relayError('bad_request'),
    })
    expect(
      await h.post(
        '/inbox/successor',
        { inboxId: unmigratedInbox.inboxId, protocolVersion: 2 },
        bearer(unmigrated.accessToken)
      )
    ).toEqual({ status: 400, body: relayError('bad_request') })
  })

  it('blocks legacy extension and non-extension sync once committed regardless of auth:legacy, preserving unmigrated', async () => {
    const committed = await phone()
    const committedInbox = await linkedInbox(committed)
    const unmigrated = await phone()
    const unmigratedInbox = await linkedInbox(unmigrated)

    // Unmigrated works with legacy on and with legacy off + extension header
    await legacyOn()
    expect((await legacySync(unmigratedInbox, {})).status).toBe(200)
    await legacyOff()
    expect((await legacySync(unmigratedInbox, EXTENSION)).status).toBe(200)

    // Commit D1 account_proofs only (no DO owner_proof yet): legacy is blocked
    // regardless of auth:legacy, and v2 fails closed because DO key is missing.
    await seedCommittedAccountProof(committed.accountId)
    for (const toggle of [legacyOff, legacyOn]) {
      await toggle()
      const nonces = nonceRows(committedInbox.inboxId)
      expect(await legacySync(committedInbox, EXTENSION)).toEqual({
        status: 426,
        body: relayError('upgrade_required'),
      })
      expect(nonceRows(committedInbox.inboxId)).toBe(nonces)
    }
    await legacyOn()
    expect(await legacySync(committedInbox, {})).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })

    // Bad legacy signature still returns 401 (no oracle for strangers)
    expect(
      await legacySync(
        { inboxId: committedInbox.inboxId, owner: await SigningKey.generate() },
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    // V2 fails closed when DO owner_proof is missing (and never creates the table)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: committed.accountId,
          inboxId: committedInbox.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    expect(h.inboxes.storage(committedInbox.inboxId).tables()).not.toContain(
      'owner_proof'
    )

    // Unmigrated inbox is unaffected
    await legacyOff()
    expect((await legacySync(unmigratedInbox, EXTENSION)).status).toBe(200)

    // If DO owner_proof exists without D1 account_proofs: legacy is STILL blocked
    // AND v2 fails closed because D1 is unmigrated.
    const doOnly = await phone()
    const doOnlyInbox = await linkedInbox(doOnly)
    seedCommittedOwnerProof(doOnlyInbox.inboxId)
    await legacyOn()
    expect(await legacySync(doOnlyInbox, EXTENSION)).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })
    await legacyOff()
    expect(await legacySync(doOnlyInbox, EXTENSION)).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: doOnly.accountId,
          inboxId: doOnlyInbox.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
  })

  it('fails closed on missing D1, D1 outage, unlinked/wrong account, missing inbox, or unconfirmed DO link', async () => {
    const holder = await phone()
    const other = await phone()
    const inbox = await linkedInbox(holder)
    const deleted = await linkedInbox(holder)
    const unconfirmed = await linkedInbox(holder)
    await seedCommittedAccountProof(holder.accountId, {
      publicKey: accountPqKey.publicKey,
    })
    await seedCommittedAccountProof(other.accountId, {
      publicKey: accountPqKeyB.publicKey,
    })
    seedCommittedOwnerProof(inbox.inboxId)
    await legacyOff()

    // Wrong accountId claiming holder's inbox -> 401 bad_signature
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: other.accountId,
          inboxId: inbox.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    // Nonexistent inbox -> 401 bad_signature before waking DO, creates no tables
    const missingId = randomId()
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: missingId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    expect(h.inboxes.storage(missingId).tables()).toEqual([])

    // Deleted inbox whose D1 link still exists -> 404 not_found
    seedCommittedOwnerProof(deleted.inboxId)
    h.inboxes.storage(deleted.inboxId).query('DROP TABLE meta')
    h.inboxes.restart(deleted.inboxId)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: deleted.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 404,
      body: relayError('not_found'),
    })

    // Unconfirmed DO owner_account link -> 409 not_linked
    seedCommittedOwnerProof(unconfirmed.inboxId)
    h.inboxes
      .storage(unconfirmed.inboxId)
      .query('UPDATE owner_account SET confirmed = 0 WHERE singleton = 1')
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: unconfirmed.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 409,
      body: relayError('not_linked'),
    })

    // D1 error -> 500 internal, fails closed, spends no nonce
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const nonces = nonceRows(inbox.inboxId)
    const dbSpy = vi
      .spyOn(h.accountsDb!, 'prepare')
      .mockImplementationOnce(() => {
        throw new Error('D1 unavailable')
      })
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: inbox.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 500,
      body: { ok: false, error: 'internal', code: 'internal' },
    })
    dbSpy.mockRestore()
    expect(nonceRows(inbox.inboxId)).toBe(nonces)

    // Missing ACCOUNTS_DB binding -> 503 disabled
    const noDb = await createHarness({ accountsDb: false })
    await noDb.kv.put('auth:legacy', 'off')
    expect(
      await noDb.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: inbox.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 503,
      body: relayError('disabled', { retryAfter: 60 }),
    })
  })

  it('enforces generation, revocation, minimum version, suspension, and retired/rekeyed epochs', async () => {
    const holder = await phone()
    const inbox = await linkedInbox(holder)
    await seedCommittedAccountProof(holder.accountId, {
      keyEpoch: 0,
      minimumVersion: 2,
    })
    seedCommittedOwnerProof(inbox.inboxId, {
      publicKey: ownerPqKey1.publicKey,
      keyGeneration: 1,
      keyEpoch: 0,
    })
    await legacyOff()

    // Generation mismatch -> 401 bad_signature
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: inbox.inboxId,
          keyGeneration: 2,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    // Rotate to generation 2 with a new dedicated key: gen 2 succeeds, gen 1 fails
    seedCommittedOwnerProof(inbox.inboxId, {
      publicKey: ownerPqKey2.publicKey,
      keyGeneration: 2,
      keyEpoch: 0,
    })
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            keyGeneration: 1,
          },
          ownerPqKey1
        ),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    expect(
      (
        await h.post(
          '/inbox/sync',
          await makePqSyncBody(
            {
              accountId: holder.accountId,
              inboxId: inbox.inboxId,
              keyGeneration: 2,
            },
            ownerPqKey2
          ),
          EXTENSION
        )
      ).status
    ).toBe(200)

    // Revoked dedicated credential -> 401 bad_signature AND legacy remains 426
    seedCommittedOwnerProof(inbox.inboxId, {
      publicKey: ownerPqKey2.publicKey,
      keyGeneration: 2,
      keyEpoch: 0,
      revokedAt: Date.now(),
    })
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            keyGeneration: 2,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    await legacyOn()
    expect(await legacySync(inbox, EXTENSION)).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })

    // Restore unrevoked gen 2, test suspension (signature verified first)
    seedCommittedOwnerProof(inbox.inboxId, {
      publicKey: ownerPqKey2.publicKey,
      keyGeneration: 2,
      keyEpoch: 0,
      revokedAt: null,
    })
    await legacyOff()
    await setAccountStatus(
      accountsDb(h.env.ACCOUNTS_DB!),
      holder.accountId,
      'suspended',
      'admin'
    )
    // Stranger with bad proof gets 401 (does not learn suspension)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            keyGeneration: 2,
          },
          strangerPqKey
        ),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    // Real owner key gets 403 suspended (from D1 even before DO setAccountStatus)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            keyGeneration: 2,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual({
      status: 403,
      body: relayError('suspended'),
    })
    await setAccountStatus(
      accountsDb(h.env.ACCOUNTS_DB!),
      holder.accountId,
      'active',
      'appeal'
    )

    // Higher minimum_version in D1 or DO -> 426 upgrade_required
    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET minimum_version = 3 WHERE account_id = ?')
      .run(holder.accountId)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            keyGeneration: 2,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })
    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET minimum_version = 2 WHERE account_id = ?')
      .run(holder.accountId)
    seedCommittedOwnerProof(inbox.inboxId, {
      publicKey: ownerPqKey2.publicKey,
      keyGeneration: 2,
      keyEpoch: 0,
      minimumVersion: 3,
    })
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            keyGeneration: 2,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })

    // Rekeyed account retires the old inbox (key_changed) and allows a fresh epoch-1 inbox
    const holder2 = await phone()
    const oldInbox = await linkedInbox(holder2)
    const rekeyed = await rekeyAccount(holder2)
    const newInbox = await linkedInbox(rekeyed)
    await seedCommittedAccountProof(rekeyed.accountId, {
      publicKey: accountPqKeyB.publicKey,
      keyEpoch: 1,
    })
    seedCommittedOwnerProof(oldInbox.inboxId, {
      publicKey: ownerPqKey1.publicKey,
      keyGeneration: 1,
      keyEpoch: 0,
    })
    seedCommittedOwnerProof(newInbox.inboxId, {
      publicKey: ownerPqKey2.publicKey,
      keyGeneration: 1,
      keyEpoch: 1,
    })

    // Old inbox linked at epoch 0 is retired -> 401 unauthorized, reason: key_changed
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: rekeyed.accountId,
            inboxId: oldInbox.inboxId,
            keyEpoch: 0,
          },
          ownerPqKey1
        ),
        EXTENSION
      )
    ).toEqual(KEY_CHANGED)

    // New inbox at epoch 1 with stale epoch 0 claim -> key_changed
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: rekeyed.accountId,
            inboxId: newInbox.inboxId,
            keyEpoch: 0,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual(KEY_CHANGED)

    // New inbox at epoch 1 with mismatched D1 account_proofs.key_epoch -> fail closed
    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET key_epoch = 0 WHERE account_id = ?')
      .run(rekeyed.accountId)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: rekeyed.accountId,
            inboxId: newInbox.inboxId,
            keyEpoch: 1,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
    h.accountsDb!.db
      .prepare('UPDATE account_proofs SET key_epoch = 1 WHERE account_id = ?')
      .run(rekeyed.accountId)

    // New inbox at epoch 1 with matching committed state succeeds
    expect(
      (
        await h.post(
          '/inbox/sync',
          await makePqSyncBody(
            {
              accountId: rekeyed.accountId,
              inboxId: newInbox.inboxId,
              keyEpoch: 1,
            },
            ownerPqKey2
          ),
          EXTENSION
        )
      ).status
    ).toBe(200)

    // DO owner_account.key_epoch raised (closeForKeyChange) retires older owner_proof
    await h.inboxes
      .namespace.get(h.inboxes.namespace.idFromName(newInbox.inboxId))
      .closeForKeyChange({ keyEpoch: 2 })
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: rekeyed.accountId,
            inboxId: newInbox.inboxId,
            keyEpoch: 1,
          },
          ownerPqKey2
        ),
        EXTENSION
      )
    ).toEqual(KEY_CHANGED)

    // Replaced inbox recorded in inbox_successors -> key_changed
    h.accountsDb!.db
      .prepare(
        `INSERT INTO inbox_successors (inbox_id, successor_id, account_id, recorded_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(oldInbox.inboxId, newInbox.inboxId, rekeyed.accountId, Date.now())
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody(
          {
            accountId: rekeyed.accountId,
            inboxId: oldInbox.inboxId,
            keyEpoch: 1,
          },
          ownerPqKey1
        ),
        EXTENSION
      )
    ).toEqual(KEY_CHANGED)
  })

  it('enforces context binding, exact payload bytes, timestamp freshness, nonce replay, rate limits, and mixed-version rejection', async () => {
    const holder = await phone()
    const inbox = await linkedInbox(holder)
    await seedCommittedAccountProof(holder.accountId)
    seedCommittedOwnerProof(inbox.inboxId)
    await legacyOff()

    // Wrong operation, swapped subjectId/peerId, re-serialized bytes -> 401 bad_signature
    const wrongOp = await makePqSyncBody({
      accountId: holder.accountId,
      inboxId: inbox.inboxId,
      operation: 'inbox/sync',
    })
    expect(await h.post('/inbox/sync', wrongOp, EXTENSION)).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    const swapped = await makePqSyncBody({
      accountId: holder.accountId,
      inboxId: inbox.inboxId,
      subjectId: holder.accountId,
      peerId: inbox.inboxId,
    })
    expect(await h.post('/inbox/sync', swapped, EXTENSION)).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    const nonce = randomId()
    const compact = swiftInboxFetchPayloadBytes({
      inboxId: inbox.inboxId,
      since: 0,
      ts: Date.now(),
      nonce,
    })
    const signedCompact = await makePqSyncBody({
      accountId: holder.accountId,
      inboxId: inbox.inboxId,
      payloadBytes: compact,
    })
    // Semantically identical JSON with a space must fail exact-byte verification
    const spaced = encoder.encode(
      `{"inboxId": "${inbox.inboxId}","since":0,"ts":${Date.now()},"nonce":"${nonce}"}`
    )
    expect(
      await h.post(
        '/inbox/sync',
        { ...signedCompact, payload: encodeBase64Url(spaced) },
        EXTENSION
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    // Stale timestamp -> 401 stale with serverTime, no nonce spent
    const nonces = nonceRows(inbox.inboxId)
    const stale = await h.post(
      '/inbox/sync',
      await makePqSyncBody({
        accountId: holder.accountId,
        inboxId: inbox.inboxId,
        ts: Date.now() - 6 * 60_000,
      }),
      EXTENSION
    )
    expect(stale.status).toBe(401)
    expect(stale.body).toMatchObject({
      ok: false,
      code: 'stale',
      serverTime: START,
    })
    expect(nonceRows(inbox.inboxId)).toBe(nonces)

    // Replay within 10 minutes -> 409 replay; allowed again after 10 min retention
    const spendSpy = vi.spyOn(SignerBudget.prototype, 'spend')
    expect((await h.post('/inbox/sync', signedCompact, EXTENSION)).status).toBe(
      200
    )
    expect(spendSpy).toHaveBeenCalledWith('owner', expect.any(Number))
    spendSpy.mockRestore()
    expect(await h.post('/inbox/sync', signedCompact, EXTENSION)).toEqual({
      status: 409,
      body: relayError('replay'),
    })
    vi.setSystemTime(START + 10 * 60_000 + 1)
    expect(
      (
        await h.post(
          '/inbox/sync',
          await makePqSyncBody({
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
            nonce,
          }),
          EXTENSION
        )
      ).status
    ).toBe(200)

    // Mixed-version legacy + v2 markers -> 400 bad_request (never falls back)
    const legacy = await envelope(
      'inbox/sync',
      { inboxId: inbox.inboxId, since: 0, ts: Date.now(), nonce: randomId() },
      inbox.owner
    )
    for (const extra of [
      { protocolVersion: 2 },
      { protocolVersion: 3 },
      { proof: signedCompact.proof },
      { keyGeneration: 1 },
      { accountId: holder.accountId },
      { keyEpoch: 0 },
    ]) {
      expect(
        await h.post('/inbox/sync', { ...legacy, ...extra }, EXTENSION)
      ).toEqual({
        status: 400,
        body: relayError('bad_request'),
      })
    }

    // Edge rate limiter (`BUDDIES_READ_LIMITER`) applies before waking DO
    const edgeSpy = vi
      .spyOn(h.env.BUDDIES_READ_LIMITER, 'limit')
      .mockResolvedValueOnce({ success: false })
    const noncesBeforeEdge = nonceRows(inbox.inboxId)
    expect(
      await h.post(
        '/inbox/sync',
        await makePqSyncBody({
          accountId: holder.accountId,
          inboxId: inbox.inboxId,
        }),
        EXTENSION
      )
    ).toEqual({
      status: 429,
      body: relayError('rate_limited', { retryAfter: 60 }),
    })
    edgeSpy.mockRestore()
    expect(nonceRows(inbox.inboxId)).toBe(noncesBeforeEdge)

    // Per-inbox owner signer budget (`ownerRequests`) applies to v2 sync
    const allowsSpy = vi
      .spyOn(SignerBudget.prototype, 'allows')
      .mockReturnValueOnce(false)
    const waitSpy = vi
      .spyOn(SignerBudget.prototype, 'waitMs')
      .mockReturnValueOnce(30_000)
    const limited = await h.post(
      '/inbox/sync',
      await makePqSyncBody({
        accountId: holder.accountId,
        inboxId: inbox.inboxId,
      }),
      EXTENSION
    )
    allowsSpy.mockRestore()
    waitSpy.mockRestore()
    expect(limited).toEqual({
      status: 429,
      body: relayError('rate_limited', { retryAfter: 30 }),
    })
    expect(nonceRows(inbox.inboxId)).toBe(noncesBeforeEdge)
    expect(BUDDIES_ABUSE_LIMITS.ownerRequests).toBeGreaterThan(0)
  })

  it('keeps the current owner key hash and tombstone identity stable', async () => {
    const holder = await phone()
    const inbox = await linkedInbox(holder)
    const metaBefore = h.inboxes
      .storage(inbox.inboxId)
      .query('SELECT owner_pub FROM meta')
    await seedCommittedAccountProof(holder.accountId)
    seedCommittedOwnerProof(inbox.inboxId)
    await legacyOff()

    expect(
      (
        await h.post(
          '/inbox/sync',
          await makePqSyncBody({
            accountId: holder.accountId,
            inboxId: inbox.inboxId,
          }),
          EXTENSION
        )
      ).status
    ).toBe(200)

    // `meta.owner_pub` is completely unchanged.
    expect(
      h.inboxes.storage(inbox.inboxId).query('SELECT owner_pub FROM meta')
    ).toEqual(metaBefore)

    // Wiping via inbox/delete preserves only the stable owner_tombstone (no owner_proof).
    const stub = h.inboxes.namespace.get(
      h.inboxes.namespace.idFromName(inbox.inboxId)
    )
    const owner = {
      inboxId: inbox.inboxId,
      accountId: holder.accountId,
      keyEpoch: 0,
    }
    expect(await stub.deleteInbox(owner)).toEqual({
      ok: false,
      error: 'upgrade_required',
    })
    expect(h.inboxes.storage(inbox.inboxId).tables()).toContain('owner_proof')
    expect(await stub.deleteInbox({ ...owner, proofVersion: 2 })).toEqual({
      ok: true,
      value: {},
    })

    expect(h.inboxes.storage(inbox.inboxId).tables()).toEqual([
      'owner_tombstone',
    ])

    // Re-registering with a different Ed25519 ownerPub still conflicts; original succeeds.
    const otherOwner = await SigningKey.generate()
    const otherPayload = encoder.encode(
      JSON.stringify({
        inboxId: inbox.inboxId,
        ownerPub: otherOwner.publicKey,
        ts: Date.now(),
        nonce: randomId(),
      })
    )
    expect(
      await stub.register({
        inboxId: inbox.inboxId,
        ownerPub: otherOwner.publicKey,
        ts: Date.now(),
        nonce: randomId(),
        payloadBytes: otherPayload,
        signature: await otherOwner.sign(
          encoder.encode(
            `ww-buddies/v1\ninbox/register\n${new TextDecoder().decode(otherPayload)}`
          )
        ),
      })
    ).toEqual({ ok: false, error: 'conflict' })

    const origPayload = encoder.encode(
      JSON.stringify({
        inboxId: inbox.inboxId,
        ownerPub: inbox.owner.publicKey,
        ts: Date.now(),
        nonce: randomId(),
      })
    )
    expect(
      await stub.register({
        inboxId: inbox.inboxId,
        ownerPub: inbox.owner.publicKey,
        ts: Date.now(),
        nonce: randomId(),
        payloadBytes: origPayload,
        signature: await inbox.owner.sign(
          encoder.encode(
            `ww-buddies/v1\ninbox/register\n${new TextDecoder().decode(origPayload)}`
          )
        ),
      })
    ).toEqual({ ok: true, value: {} })
  })
})
