import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PQ_PROOF_PROTOCOL_VERSION,
  derivePqKeypairFromSeed,
  signProof,
  type PqKeypair,
} from '@shared/pq/proofs'
import {
  DAY_MS,
  Owner,
  SigningKey,
  TEST_WEB_ORIGIN,
  b64u,
  blobOfSize,
  createHarness,
  envelope,
  liveHeaders,
  photoBlob,
  randomBytes,
  randomId,
  relayError,
  type Harness,
} from '../test/buddies'
import {
  bearer,
  liveTicket,
  openTestSession,
  type TestSession,
} from '../test/accounts'
import { reserveProof } from '../test/proofGuard'
import { inboxLinkMessage } from '../accounts/contracts'
import { createAccountsRoutes } from '../accounts/route'
import { resetAccountStatusCache } from '../accounts/auth'
import { accountProofs, accounts } from '../accounts/schema'
import { accountsDb } from '../accounts/store'
import {
  accessTokenKeys,
  signAccessToken,
} from '../accounts/tokens'
import {
  liveTicketKey,
  mintLiveTicket,
} from '../accounts/liveTickets'
import {
  BUDDIES_ACCOUNT_LINK_OP,
  BUDDIES_LIVE_ACCOUNT_HEADER,
  BUDDIES_LIVE_KEY_EPOCH_HEADER,
  BUDDIES_LIVE_PROOF_VERSION_HEADER,
  BUDDIES_LIVE_SESSION_HEADER,
} from './contracts'
import { BuddyInbox } from './inboxDO'
import { reconcileBuddyInboxesForProof } from './inboxSockets'
import { eq } from 'drizzle-orm'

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

const START = Date.UTC(2026, 9, 16, 12)
const encoder = new TextEncoder()
const accountsApp = createAccountsRoutes() as never

let h: Harness
let pqKeyA: PqKeypair
let pqKeyB: PqKeypair

const encodeFields = (fields: Record<string, unknown>) =>
  b64u(encoder.encode(JSON.stringify(fields)))

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  resetAccountStatusCache()
  h = await createHarness()
  pqKeyA ??= await derivePqKeypairFromSeed(new Uint8Array(32).fill(0x11))
  pqKeyB ??= await derivePqKeypairFromSeed(new Uint8Array(32).fill(0x22))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const openSession = () => openTestSession(accountsApp, h.env)

/** Commits a v2 `account_proofs` row in D1 after draining the guard window. */
const commitAccountProof = async (
  accountId: string,
  keypair: PqKeypair = pqKeyA,
  {
    generation = 1,
    keyEpoch = 0,
    minimumVersion = 2,
    alreadyReserved,
  }: {
    generation?: number
    keyEpoch?: number
    minimumVersion?: number
    alreadyReserved?: () => number
  } = {}
) => {
  const advance = alreadyReserved ?? reserveProof(h, accountId)
  advance()
  await accountsDb(h.env.ACCOUNTS_DB!)
    .insert(accountProofs)
    .values({
      accountId,
      minimumVersion,
      publicKey: keypair.publicKey,
      generation,
      keyEpoch,
      committedAt: new Date(),
    })
    .run()
}

/** Mints a v2 access token for a session whose account has committed v2. */
const v2Session = async (
  session: TestSession,
  {
    keyEpoch = 0,
    platform = 'dev' as const,
  }: { keyEpoch?: number; platform?: 'ios' | 'android' | 'dev' | 'web' } = {}
) => {
  const sessionId = randomId()
  const now = Date.now()
  h.accountsDb!.db
    .prepare(
      `INSERT INTO account_sessions
         (id, account_id, platform, refresh_hash, created_at, expires_at, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 2)`
    )
    .run(
      sessionId,
      session.accountId,
      platform,
      b64u(randomBytes(32)),
      now,
      now + 90 * DAY_MS,
      keyEpoch
    )
  const keys = (await accessTokenKeys(h.env))!
  const signed = await signAccessToken(keys, {
    accountId: session.accountId,
    sessionId,
    platform,
    keyEpoch,
    proofVersion: 2,
  })
  return {
    ...session,
    sessionId,
    accessToken: signed.accessToken,
    accessExpiresAt: signed.accessExpiresAt,
  }
}

const v1LinkProof = async (
  session: Pick<TestSession, 'accountId' | 'key'>,
  inboxId: string,
  ownerPub: string
) => ({
  accountId: session.accountId,
  signature: b64u(
    await session.key.sign(inboxLinkMessage(session.accountId, inboxId, ownerPub))
  ),
})

const v2LinkProof = async (
  accountId: string,
  inboxId: string,
  ownerPub: string,
  keypair: PqKeypair,
  overrides: Partial<{
    operation: string
    subjectId: string
    peerId: string
    keyEpoch: number
    keyGeneration: number
    payloadBytes: Uint8Array
  }> = {}
) => ({
  accountId,
  proof: await signProof(
    {
      operation: overrides.operation ?? BUDDIES_ACCOUNT_LINK_OP,
      subjectId: overrides.subjectId ?? accountId,
      peerId: overrides.peerId ?? inboxId,
      keyEpoch: overrides.keyEpoch ?? 0,
      keyGeneration: overrides.keyGeneration ?? 1,
      payloadBytes:
        overrides.payloadBytes ?? inboxLinkMessage(accountId, inboxId, ownerPub),
    },
    keypair
  ),
})

const registerInbox = async (
  inboxId: string,
  ownerKey: SigningKey,
  account: unknown,
  headers: Record<string, string> = {}
) => {
  const payload: Record<string, unknown> = {
    inboxId,
    ownerPub: ownerKey.publicKey,
    ts: Date.now(),
    nonce: randomId(),
    ...(account !== undefined ? { account } : {}),
  }
  return h.post(
    '/inbox/register',
    await envelope('inbox/register', payload, ownerKey),
    headers
  )
}

const browserOffer = async (
  session: TestSession,
  inboxId: string,
  {
    proofVersion,
    proofGuard,
  }: { proofVersion?: 2; proofGuard?: true } = {}
) => {
  const key = (await liveTicketKey(h.env))!
  const minted = await mintLiveTicket(key, {
    account: {
      accountId: session.accountId,
      sessionId: session.sessionId,
      platform: 'web',
      keyEpoch: 0,
      ...(proofGuard ? { proofGuard } : {}),
      ...(proofVersion === 2 ? { proofVersion: 2 as const } : {}),
    },
    socket: 'buddies',
    id: inboxId,
    tokenExpiresAt: Date.now() + 10 * 60_000,
  })
  return `ww.v1, ticket.${minted!.ticket}`
}

const openBrowserLive = (protocol: string, extra: Record<string, string> = {}) =>
  h.live({
    upgrade: 'websocket',
    origin: TEST_WEB_ORIGIN,
    'sec-websocket-protocol': protocol,
    ...extra,
  })

const openBearerLive = (
  inboxId: string,
  accessToken: string,
  extra: Record<string, string> = {}
) =>
  h.live({
    upgrade: 'websocket',
    'x-buddies-payload': encodeFields({ inboxId }),
    ...bearer(accessToken),
    ...extra,
  })

const openLegacyLive = async (
  inboxId: string,
  ownerKey: SigningKey,
  extra: Record<string, string> = {}
) =>
  h.live({
    ...(await liveHeaders(
      { inboxId, ts: Date.now(), nonce: randomId() },
      ownerKey
    )),
    ...extra,
  })

describe('inbox/register account link proofs', () => {
  it('rejects legacy Ed25519 inboxLinkMessage for committed v2 accounts even with auth:legacy on', async () => {
    await h.kv.put('auth:legacy', 'on')
    const s = await openSession()
    const existingInboxId = randomId()
    const existingKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          existingInboxId,
          existingKey,
          await v1LinkProof(s, existingInboxId, existingKey.publicKey),
          bearer(s.accessToken)
        )
      ).status
    ).toBe(200)

    await commitAccountProof(s.accountId, pqKeyA)
    const v2 = await v2Session(s)

    // New inbox, legacy unauthenticated request with auth:legacy=on + valid Ed25519 link proof.
    const freshInboxId = randomId()
    const freshKey = await SigningKey.generate()
    const legacyFresh = await registerInbox(
      freshInboxId,
      freshKey,
      await v1LinkProof(s, freshInboxId, freshKey.publicKey)
    )
    expect(legacyFresh).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })
    expect(h.inboxes.storage(freshInboxId).tables()).toEqual([])

    // Existing linked inbox, legacy request with Ed25519 link proof -> 426.
    const legacyExisting = await registerInbox(
      existingInboxId,
      existingKey,
      await v1LinkProof(s, existingInboxId, existingKey.publicKey)
    )
    expect(legacyExisting).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })

    // V2 bearer request trying to pass legacy v1 Ed25519 link proof -> 426 without fallback.
    const bearerV1Proof = await registerInbox(
      freshInboxId,
      freshKey,
      await v1LinkProof(s, freshInboxId, freshKey.publicKey),
      bearer(v2.accessToken)
    )
    expect(bearerV1Proof).toEqual({
      status: 426,
      body: relayError('upgrade_required'),
    })
  })

  it('never registers a v2 link unverified while the database is missing or failing', async () => {
    const s = await openSession()
    await commitAccountProof(s.accountId, pqKeyA)
    const inboxId = randomId()
    const owner = await SigningKey.generate()
    const proof = await v2LinkProof(s.accountId, inboxId, owner.publicKey, pqKeyA)
    const database = h.env.ACCOUNTS_DB!
    await h.kv.put('auth:legacy', 'on')
    delete h.env.ACCOUNTS_DB
    expect(await registerInbox(inboxId, owner, proof)).toEqual({
      status: 503, body: relayError('disabled'),
    })
    h.env.ACCOUNTS_DB = database
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(database, 'prepare').mockImplementation(() => { throw new Error('D1 unavailable') })
    expect((await registerInbox(inboxId, owner, proof)).status).toBe(500)
    expect(h.inboxes.storage(inboxId).tables()).toEqual([])
  })

  it('accepts valid v2 ML-DSA-65 link proofs for bearer and legacy requests and records minimum_proof_version=2', async () => {
    await h.kv.put('auth:legacy', 'on')
    const s = await openSession()
    await commitAccountProof(s.accountId, pqKeyA, { generation: 3, keyEpoch: 0 })
    const v2 = await v2Session(s)

    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    const proof = await v2LinkProof(s.accountId, inboxId, ownerKey.publicKey, pqKeyA, {
      keyEpoch: 0,
      keyGeneration: 3,
    })
    const res = await registerInbox(inboxId, ownerKey, proof, bearer(v2.accessToken))
    expect(res).toEqual({
      status: 200,
      body: { ok: true, accountId: s.accountId },
    })
    expect(
      h.inboxes
        .storage(inboxId)
        .query(
          'SELECT account_id AS accountId, confirmed, minimum_proof_version AS min FROM owner_account'
        )
    ).toEqual([{ accountId: s.accountId, confirmed: 1, min: 2 }])

    // Also works on a legacy (auth:legacy=on) inbox/register carrying a valid v2 proof.
    const secondInboxId = randomId()
    const secondKey = await SigningKey.generate()
    const legacyV2 = await registerInbox(
      secondInboxId,
      secondKey,
      await v2LinkProof(s.accountId, secondInboxId, secondKey.publicKey, pqKeyA, {
        keyEpoch: 0,
        keyGeneration: 3,
      })
    )
    expect(legacyV2).toEqual({
      status: 200,
      body: { ok: true, accountId: s.accountId },
    })

    // Re-registering after a key epoch bump requires the current epoch and matching committed key epoch.
    await accountsDb(h.env.ACCOUNTS_DB!)
      .update(accounts)
      .set({ keyEpoch: 2 })
      .where(eq(accounts.id, s.accountId))
    await accountsDb(h.env.ACCOUNTS_DB!)
      .update(accountProofs)
      .set({ keyEpoch: 2, generation: 4, publicKey: pqKeyB.publicKey })
      .where(eq(accountProofs.accountId, s.accountId))
    const v2Epoch2 = await v2Session(s, { keyEpoch: 2 })
    const relink = await registerInbox(
      inboxId,
      ownerKey,
      await v2LinkProof(s.accountId, inboxId, ownerKey.publicKey, pqKeyB, {
        keyEpoch: 2,
        keyGeneration: 4,
      }),
      bearer(v2Epoch2.accessToken)
    )
    expect(relink).toEqual({
      status: 200,
      body: { ok: true, accountId: s.accountId },
    })
  })

  it('rejects every v2 proof context, key, epoch, generation, payload, or unmigrated-account mismatch without fallback', async () => {
    await h.kv.put('auth:legacy', 'on')
    const unmigrated = await openSession()
    const migrated = await openSession()
    await commitAccountProof(migrated.accountId, pqKeyA, {
      generation: 2,
      keyEpoch: 0,
    })
    const v2 = await v2Session(migrated)

    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    const otherOwnerKey = await SigningKey.generate()

    // Unmigrated v1 account rejects v2 proof without fallback.
    const unmigratedV2 = await registerInbox(
      inboxId,
      ownerKey,
      await v2LinkProof(
        unmigrated.accountId,
        inboxId,
        ownerKey.publicKey,
        pqKeyA,
        { keyGeneration: 1 }
      ),
      bearer(unmigrated.accessToken)
    )
    expect(unmigratedV2).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })

    const badCases = [
      ['wrong operation', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 2, operation: 'account/register' })],
      ['wrong subjectId', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 2, subjectId: unmigrated.accountId })],
      ['wrong peerId', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 2, peerId: randomId() })],
      ['wrong keyEpoch', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 2, keyEpoch: 1 })],
      ['wrong keyGeneration', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 1 })],
      ['wrong ownerPub in payloadBytes', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 2, payloadBytes: inboxLinkMessage(migrated.accountId, inboxId, otherOwnerKey.publicKey) })],
      ['untrusted keypair', await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyB, { keyGeneration: 2 })],
      [
        'tampered signature',
        await (async () => {
          const valid = await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, { keyGeneration: 2 })
          const flipped = `${valid.proof.signature[0] === 'A' ? 'B' : 'A'}${valid.proof.signature.slice(1)}`
          return { ...valid, proof: { ...valid.proof, signature: flipped } }
        })(),
      ],
    ] as const

    for (const [label, badProof] of badCases) {
      expect(
        await registerInbox(inboxId, ownerKey, badProof, bearer(v2.accessToken)),
        label
      ).toEqual({
        status: 401,
        body: relayError('bad_signature'),
      })
    }

    // D1 epoch drift: accounts.key_epoch bumped without updating account_proofs.key_epoch.
    await accountsDb(h.env.ACCOUNTS_DB!)
      .update(accounts)
      .set({ keyEpoch: 1 })
      .where(eq(accounts.id, migrated.accountId))
    const v2Drift = await v2Session(migrated, { keyEpoch: 1 })
    expect(
      await registerInbox(
        inboxId,
        ownerKey,
        await v2LinkProof(migrated.accountId, inboxId, ownerKey.publicKey, pqKeyA, {
          keyEpoch: 1,
          keyGeneration: 2,
        }),
        bearer(v2Drift.accessToken)
      )
    ).toEqual({
      status: 401,
      body: relayError('bad_signature'),
    })
  })

  it('rejects ambiguous, missing, malformed, and wrong-version account payloads with 400 bad_request', async () => {
    const s = await openSession()
    await commitAccountProof(s.accountId, pqKeyA)
    const v2 = await v2Session(s)
    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    const v1 = await v1LinkProof(s, inboxId, ownerKey.publicKey)
    const v2p = await v2LinkProof(s.accountId, inboxId, ownerKey.publicKey, pqKeyA)

    for (const bad of [
      undefined,
      null,
      {},
      { accountId: s.accountId },
      { accountId: s.accountId, signature: v1.signature, proof: v2p.proof },
      { accountId: s.accountId, proof: { ...v2p.proof, protocolVersion: 1 } },
      { accountId: s.accountId, proof: { ...v2p.proof, protocolVersion: 3 } },
      { accountId: s.accountId, proof: { ...v2p.proof, protocolVersion: '2' } },
      { accountId: s.accountId, proof: { ...v2p.proof, extra: 1 } },
      { accountId: s.accountId, ...v2p.proof },
    ]) {
      expect(
        await registerInbox(inboxId, ownerKey, bad, bearer(v2.accessToken)),
        JSON.stringify(bad)
      ).toEqual({
        status: 400,
        body: relayError('bad_request'),
      })
    }
  })

  it('fails closed with 503 disabled when the ML-DSA-65 provider is unavailable', async () => {
    const s = await openSession()
    await commitAccountProof(s.accountId, pqKeyA)
    const v2 = await v2Session(s)
    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    const proof = await v2LinkProof(s.accountId, inboxId, ownerKey.publicKey, pqKeyA)

    const realCrypto = crypto
    const unsupportedSubtle = {
      importKey: async (format: string, keyData: unknown, algo: unknown, ...rest: unknown[]) => {
        if ((algo as { name?: string })?.name === 'ML-DSA-65')
          throw new Error('unsupported')
        return (realCrypto.subtle.importKey as (...a: unknown[]) => Promise<CryptoKey>).call(
          realCrypto.subtle,
          format,
          keyData,
          algo,
          ...rest
        )
      },
      exportKey: (...a: unknown[]) =>
        (realCrypto.subtle.exportKey as (...x: unknown[]) => Promise<unknown>).apply(
          realCrypto.subtle,
          a
        ),
      sign: (...a: unknown[]) =>
        (realCrypto.subtle.sign as (...x: unknown[]) => Promise<ArrayBuffer>).apply(
          realCrypto.subtle,
          a
        ),
      verify: (...a: unknown[]) =>
        (realCrypto.subtle.verify as (...x: unknown[]) => Promise<boolean>).apply(
          realCrypto.subtle,
          a
        ),
      digest: (...a: unknown[]) =>
        (realCrypto.subtle.digest as (...x: unknown[]) => Promise<ArrayBuffer>).apply(
          realCrypto.subtle,
          a
        ),
    }
    vi.stubGlobal('crypto', {
      getRandomValues: realCrypto.getRandomValues.bind(realCrypto),
      randomUUID: realCrypto.randomUUID.bind(realCrypto),
      subtle: unsupportedSubtle,
    })

    const res = await registerInbox(inboxId, ownerKey, proof, bearer(v2.accessToken))
    expect(res).toEqual({
      status: 503,
      body: relayError('disabled'),
    })
  })

  it('preserves v1 Ed25519 link proofs for unmigrated and reserved-only accounts', async () => {
    await h.kv.put('auth:legacy', 'on')
    const s = await openSession()
    reserveProof(h, s.accountId)

    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    const res = await registerInbox(
      inboxId,
      ownerKey,
      await v1LinkProof(s, inboxId, ownerKey.publicKey),
      bearer(s.accessToken)
    )
    expect(res).toEqual({
      status: 200,
      body: { ok: true, accountId: s.accountId },
    })
  })

  it('does not poison an unmigrated winner’s inbox when a v2 account loses a concurrent linkInbox race', async () => {
    const v1Account = await openSession()
    const v2Account = await openSession()
    await commitAccountProof(v2Account.accountId, pqKeyA)
    const v2 = await v2Session(v2Account)

    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    // First register unlinked so the DO exists.
    expect(
      (await registerInbox(inboxId, ownerKey, undefined)).status
    ).toBe(200)

    // Simulate v1Account winning D1 linkInbox right after v2Account passes checkInboxAccount.
    const origRegister = BuddyInbox.prototype.register
    vi.spyOn(BuddyInbox.prototype, 'register').mockImplementationOnce(
      async function (this: BuddyInbox, ...args) {
        const res = await origRegister.apply(this, args)
        h.accountsDb!.db
          .prepare(
            'INSERT INTO account_inboxes (inbox_id, account_id, created_at, key_epoch, first_key_epoch) VALUES (?, ?, ?, 0, 0)'
          )
          .run(inboxId, v1Account.accountId, Date.now())
        return res
      }
    )

    const lost = await registerInbox(
      inboxId,
      ownerKey,
      await v2LinkProof(v2Account.accountId, inboxId, ownerKey.publicKey, pqKeyA),
      bearer(v2.accessToken)
    )
    expect(lost).toEqual({ status: 409, body: relayError('conflict') })
    expect(
      h.inboxes
        .storage(inboxId)
        .query(
          'SELECT account_id AS accountId, minimum_proof_version AS min FROM owner_account'
        )
    ).toEqual([{ accountId: v1Account.accountId, min: 1 }])

    // v1Account can still sync its own inbox normally.
    expect(
      (
        await h.post(
          '/inbox/sync',
          { inboxId, since: 0 },
          bearer(v1Account.accessToken)
        )
      ).status
    ).toBe(200)
  })
})

describe('BuddyInbox live admissions, sockets, hibernation, and reconciliation', () => {
  it('preserves retiring v1 sessions before commit and fences native, web, and linked legacy admissions before fetch at commit', async () => {
    await h.kv.put('auth:legacy', 'on')
    const s = await openSession()
    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          inboxId,
          ownerKey,
          await v1LinkProof(s, inboxId, ownerKey.publicKey),
          bearer(s.accessToken)
        )
      ).status
    ).toBe(200)

    // Reserve (retiring session, NOT committed yet): reconcileProof is false, all v1 sockets still admit & work.
    const advance = reserveProof(h, s.accountId)
    const inboxObj = h.inboxes.object(inboxId)
    expect(await inboxObj.reconcileProof(s.accountId)).toBe(false)

    const nativeBefore = await openBearerLive(inboxId, s.accessToken)
    const webBefore = await openBrowserLive(
      await browserOffer(s, inboxId, { proofGuard: true })
    )
    const legacyBefore = await openLegacyLive(inboxId, ownerKey)
    expect(nativeBefore.status).toBe(101)
    expect(webBefore.status).toBe(101)
    expect(legacyBefore.status).toBe(101)

    // Commit v2 in D1 — DO has NOT been reconciled yet!
    await commitAccountProof(s.accountId, pqKeyA, { alreadyReserved: advance })
    const v2 = await v2Session(s)

    // Recheck before fetch: even before reconcileProof runs, Worker rejects v1 native,
    // v1 web (both guarded and unguarded), and linked legacy upgrades with 426 without hitting DO.fetch.
    const fetchSpy = vi.spyOn(BuddyInbox.prototype, 'fetch')
    expect(await openBearerLive(inboxId, s.accessToken)).toMatchObject({
      status: 426,
      body: relayError('upgrade_required'),
      socket: null,
    })
    expect(
      await openBrowserLive(await browserOffer(s, inboxId, { proofGuard: true }))
    ).toMatchObject({
      status: 426,
      body: relayError('upgrade_required'),
      socket: null,
    })
    expect(
      await openBrowserLive(await browserOffer(s, inboxId))
    ).toMatchObject({
      status: 426,
      body: relayError('upgrade_required'),
      socket: null,
    })
    expect(await openLegacyLive(inboxId, ownerKey)).toMatchObject({
      status: 426,
      body: relayError('upgrade_required'),
      socket: null,
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()

    // Spoofed x-buddies-session-proof-version: 2 header cannot bypass on v1 bearer or legacy.
    expect(
      await openBearerLive(inboxId, s.accessToken, {
        [BUDDIES_LIVE_PROOF_VERSION_HEADER]: '2',
      })
    ).toMatchObject({ status: 426, body: relayError('upgrade_required') })
    expect(
      await openLegacyLive(inboxId, ownerKey, {
        [BUDDIES_LIVE_PROOF_VERSION_HEADER]: '2',
      })
    ).toMatchObject({ status: 426, body: relayError('upgrade_required') })

    // V2 native bearer and v2 web browser sockets are admitted (and raise the DO minimum, closing obsolete sockets).
    const nativeV2 = await openBearerLive(inboxId, v2.accessToken)
    const webV2 = await openBrowserLive(
      await browserOffer(v2, inboxId, { proofVersion: 2 })
    )
    expect(nativeV2.status).toBe(101)
    expect(webV2.status).toBe(101)

    expect(nativeBefore.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
    expect(webBefore.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
    expect(legacyBefore.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
    expect(nativeV2.socket!.closedBy).toBeNull()
    expect(webV2.socket!.closedBy).toBeNull()

    // Delivery works for v2 sockets and not closed ones.
    expect(
      (
        await h.post(
          '/roster/put',
          { inboxId, blob: blobOfSize(32) },
          bearer(v2.accessToken)
        )
      ).status
    ).toBe(200)
    expect(nativeV2.socket!.messages().at(-1)).toEqual({ type: 'changed', seq: 1 })
    expect(webV2.socket!.messages().at(-1)).toEqual({ type: 'changed', seq: 1 })
  })

  it('closes hibernated v1/legacy sockets on reconcileProof, keeps hibernated v2 sockets, and blocks delivery if close fails', async () => {
    await h.kv.put('auth:legacy', 'on')
    const s = await openSession()
    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          inboxId,
          ownerKey,
          await v1LinkProof(s, inboxId, ownerKey.publicKey),
          bearer(s.accessToken)
        )
      ).status
    ).toBe(200)

    const nativeV1 = await openBearerLive(inboxId, s.accessToken)
    const webV1 = await openBrowserLive(
      await liveTicket(accountsApp, h.env, s, 'buddies', inboxId).then(
        (t) => `ww.v1, ticket.${t}`
      )
    )
    const legacySocket = await openLegacyLive(inboxId, ownerKey)
    expect(nativeV1.status).toBe(101)
    expect(webV1.status).toBe(101)
    expect(legacySocket.status).toBe(101)

    // Fail close handshake on nativeV1 so it stays OPEN even when closeQuietly runs.
    const stuckClose = vi
      .spyOn(nativeV1.socket!.peer, 'close')
      .mockImplementation(() => {
        throw new Error('close handshake failed')
      })

    // Simulate DO hibernation / eviction before migration reconciliation.
    h.inboxes.restart(inboxId)

    await commitAccountProof(s.accountId, pqKeyA)
    const v2 = await v2Session(s)

    // Reconcile on the freshly restarted DO instance (idempotent & one-way).
    const restarted = h.inboxes.object(inboxId)
    expect(await restarted.reconcileProof(s.accountId)).toBe(true)
    expect(await restarted.reconcileProof(s.accountId)).toBe(true)

    expect(webV1.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
    expect(legacySocket.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })

    // Open v2 sockets and hibernate again.
    const nativeV2 = await openBearerLive(inboxId, v2.accessToken)
    const webV2 = await openBrowserLive(
      await browserOffer(v2, inboxId, { proofVersion: 2 })
    )
    expect(nativeV2.status).toBe(101)
    expect(webV2.status).toBe(101)
    h.inboxes.restart(inboxId)

    const stuckBefore = nativeV1.socket!.messages()
    expect(
      (
        await h.post(
          '/roster/put',
          { inboxId, blob: blobOfSize(32) },
          bearer(v2.accessToken)
        )
      ).status
    ).toBe(200)

    // Stuck v1 socket receives NO changed signal even though readyState is OPEN.
    expect(nativeV1.socket!.messages()).toEqual(stuckBefore)
    // Hibernated v2 sockets STILL receive changed signals.
    expect(nativeV2.socket!.messages().at(-1)).toEqual({ type: 'changed', seq: 1 })
    expect(webV2.socket!.messages().at(-1)).toEqual({ type: 'changed', seq: 1 })

    // Restoring close: waking the stuck socket via webSocketMessage closes it.
    stuckClose.mockRestore()
    nativeV1.socket!.send('wake')
    expect(nativeV1.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })

    // Also verify alarm() sweeps a hibernated obsolete socket whose earlier close threw.
    const s2 = await openSession()
    const alarmInboxId = randomId()
    const alarmKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          alarmInboxId,
          alarmKey,
          await v1LinkProof(s2, alarmInboxId, alarmKey.publicKey),
          bearer(s2.accessToken)
        )
      ).status
    ).toBe(200)
    const alarmSocket = await openBearerLive(alarmInboxId, s2.accessToken)
    expect(alarmSocket.status).toBe(101)
    const failClose = vi
      .spyOn(alarmSocket.socket!.peer, 'close')
      .mockImplementation(() => {
        throw new Error('close failed')
      })
    await commitAccountProof(s2.accountId, pqKeyB)
    expect(await h.inboxes.object(alarmInboxId).reconcileProof(s2.accountId)).toBe(
      true
    )
    failClose.mockRestore()
    h.inboxes.restart(alarmInboxId)
    await h.inboxes.fireAlarm(alarmInboxId)
    expect(alarmSocket.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
  })

  it('enforces minimum_proof_version on direct DO fetch, bearer owner ops, and in-flight alarm races', async () => {
    await h.kv.put('auth:legacy', 'on')
    const s = await openSession()
    const inboxId = randomId()
    const ownerKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          inboxId,
          ownerKey,
          await v1LinkProof(s, inboxId, ownerKey.publicKey),
          bearer(s.accessToken)
        )
      ).status
    ).toBe(200)

    // Add a buddy slot so blob/put can run.
    const writerKey = await SigningKey.generate()
    expect(
      (
        await h.post(
          '/slot/add',
          { inboxId, slotId: randomId(), writerPub: writerKey.publicKey },
          bearer(s.accessToken)
        )
      ).status
    ).toBe(200)

    await commitAccountProof(s.accountId, pqKeyA)
    const v2 = await v2Session(s)
    const inboxObj = h.inboxes.object(inboxId)
    expect(await inboxObj.reconcileProof(s.accountId)).toBe(true)

    // Direct DO fetch rejects v1 bearer, linked legacy, and malformed proof-version headers.
    const directV1Bearer = await inboxObj.fetch(
      new Request('https://inbox.local/live', {
        headers: {
          upgrade: 'websocket',
          'x-buddies-payload': encodeFields({ inboxId }),
          [BUDDIES_LIVE_ACCOUNT_HEADER]: s.accountId,
          [BUDDIES_LIVE_SESSION_HEADER]: s.sessionId,
          [BUDDIES_LIVE_KEY_EPOCH_HEADER]: '0',
        },
      })
    )
    expect(directV1Bearer.status).toBe(426)

    const directLegacy = await inboxObj.fetch(
      new Request('https://inbox.local/live', {
        headers: await liveHeaders(
          { inboxId, ts: Date.now(), nonce: randomId() },
          ownerKey
        ),
      })
    )
    expect(directLegacy.status).toBe(426)

    const directMalformedProof = await inboxObj.fetch(
      new Request('https://inbox.local/live', {
        headers: {
          upgrade: 'websocket',
          'x-buddies-payload': encodeFields({ inboxId }),
          [BUDDIES_LIVE_ACCOUNT_HEADER]: s.accountId,
          [BUDDIES_LIVE_PROOF_VERSION_HEADER]: '1',
        },
      })
    )
    expect(directMalformedProof.status).toBe(400)

    const directLegacyWithProofHeader = await inboxObj.fetch(
      new Request('https://inbox.local/live', {
        headers: {
          ...(await liveHeaders(
            { inboxId, ts: Date.now(), nonce: randomId() },
            ownerKey
          )),
          [BUDDIES_LIVE_PROOF_VERSION_HEADER]: '2',
        },
      })
    )
    expect(directLegacyWithProofHeader.status).toBe(400)

    // Unguarded v1 bearer owner ops (sync, roster/put, blob/put) are also fenced by the DO with 426.
    expect(
      await h.post('/inbox/sync', { inboxId, since: 0 }, bearer(s.accessToken))
    ).toEqual({ status: 426, body: relayError('upgrade_required') })
    expect(
      await h.post(
        '/roster/put',
        { inboxId, blob: blobOfSize(32) },
        bearer(s.accessToken)
      )
    ).toEqual({ status: 426, body: relayError('upgrade_required') })
    const blob = await photoBlob()
    const blobPutV1 = await h.request('/blob/put', {
      method: 'POST',
      headers: {
        'cf-connecting-ip': '203.0.113.7',
        'content-type': 'application/octet-stream',
        'content-length': String(blob.bytes.byteLength),
        'x-buddies-payload': encodeFields({
          inboxId,
          blobId: blob.blobId,
          bytes: blob.bytes.byteLength,
          expiresAt: Date.now() + 30 * DAY_MS,
          readTokenHash: blob.readTokenHash,
        }),
        ...bearer(s.accessToken),
      },
      body: blob.bytes,
      ...({ duplex: 'half' } as object),
    })
    expect(blobPutV1.status).toBe(426)

    // V2 bearer owner ops succeed.
    expect(
      (await h.post('/inbox/sync', { inboxId, since: 0 }, bearer(v2.accessToken)))
        .status
    ).toBe(200)

    // Recheck race: reconcileProof lands while a browser v1 upgrade awaits setAlarm inside fetch.
    const s2 = await openSession()
    const raceInboxId = randomId()
    const raceKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          raceInboxId,
          raceKey,
          await v1LinkProof(s2, raceInboxId, raceKey.publicKey),
          bearer(s2.accessToken)
        )
      ).status
    ).toBe(200)
    const raceObj = h.inboxes.object(raceInboxId)
    const storage = h.inboxes.storage(raceInboxId).state.storage
    const origGetAlarm = storage.getAlarm.bind(storage)
    vi.spyOn(storage, 'getAlarm').mockImplementationOnce(async () => {
      await commitAccountProof(s2.accountId, pqKeyB)
      await raceObj.reconcileProof(s2.accountId)
      return origGetAlarm()
    })
    const raced = await openBrowserLive(
      await browserOffer(s2, raceInboxId)
    )
    expect(raced).toMatchObject({
      status: 426,
      body: relayError('upgrade_required'),
      socket: null,
    })
  })

  it('reconcileProof is authoritative, account-scoped, one-way, and never resurrects empty or deleted stores', async () => {
    const a = await openSession()
    const b = await openSession()

    const inboxA1 = randomId()
    const keyA1 = await SigningKey.generate()
    const inboxA2 = randomId()
    const keyA2 = await SigningKey.generate()
    const inboxB = randomId()
    const keyB = await SigningKey.generate()

    for (const [sess, id, key] of [
      [a, inboxA1, keyA1],
      [a, inboxA2, keyA2],
      [b, inboxB, keyB],
    ] as const) {
      expect(
        (
          await registerInbox(
            id,
            key,
            await v1LinkProof(sess, id, key.publicKey),
            bearer(sess.accessToken)
          )
        ).status
      ).toBe(200)
    }

    const socketA1 = await openBearerLive(inboxA1, a.accessToken)
    const socketA2 = await openBearerLive(inboxA2, a.accessToken)
    const socketB = await openBearerLive(inboxB, b.accessToken)
    expect(socketA1.status).toBe(101)
    expect(socketA2.status).toBe(101)
    expect(socketB.status).toBe(101)

    await commitAccountProof(a.accountId, pqKeyA)

    // Scoped by linked account: reconciling account A on account B's inbox is false and leaves B untouched.
    expect(await h.inboxes.object(inboxB).reconcileProof(a.accountId)).toBe(false)
    expect(socketB.socket!.closedBy).toBeNull()

    // Empty / never-registered store: false, zero tables created.
    const emptyInboxId = randomId()
    expect(await h.inboxes.object(emptyInboxId).reconcileProof(a.accountId)).toBe(
      false
    )
    expect(h.inboxes.storage(emptyInboxId).tables()).toEqual([])

    // Deleted / wiped store: false, keeps only owner_tombstone (no resurrection).
    const deletedInboxId = randomId()
    const deletedKey = await SigningKey.generate()
    expect(
      (
        await registerInbox(
          deletedInboxId,
          deletedKey,
          await v1LinkProof(a, deletedInboxId, deletedKey.publicKey),
          bearer(a.accessToken)
        )
      ).status
    ).toBe(426) // v1 proof rejected since a already committed v2
    // Register with v2 proof, then delete it.
    const v2A = await v2Session(a)
    expect(
      (
        await registerInbox(
          deletedInboxId,
          deletedKey,
          await v2LinkProof(a.accountId, deletedInboxId, deletedKey.publicKey, pqKeyA),
          bearer(v2A.accessToken)
        )
      ).status
    ).toBe(200)
    expect(
      (await h.post('/inbox/delete', { inboxId: deletedInboxId }, bearer(v2A.accessToken)))
        .status
    ).toBe(200)
    expect(h.inboxes.storage(deletedInboxId).tables()).toEqual(['owner_tombstone'])
    expect(
      await h.inboxes.object(deletedInboxId).reconcileProof(a.accountId)
    ).toBe(false)
    expect(h.inboxes.storage(deletedInboxId).tables()).toEqual(['owner_tombstone'])

    // Helper reconciles every linked inbox of account A, leaving account B alone.
    await reconcileBuddyInboxesForProof(h.env, a.accountId)
    expect(socketA1.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
    expect(socketA2.socket!.closedBy).toEqual({ code: 4004, reason: 'expired' })
    expect(socketB.socket!.closedBy).toBeNull()

    // One-way: even if the D1 row is removed, reconcileProof returns false and never lowers DO minimum.
    h.accountsDb!.db
      .prepare('DELETE FROM account_proofs WHERE account_id = ?')
      .run(a.accountId)
    expect(await h.inboxes.object(inboxA1).reconcileProof(a.accountId)).toBe(false)
    expect(
      h.inboxes
        .storage(inboxA1)
        .query('SELECT minimum_proof_version AS min FROM owner_account')
    ).toEqual([{ min: 2 }])

    // Concurrent wipe during reconcileProof's D1 await must never resurrect the store.
    const wipeInboxId = randomId()
    const wipeKey = await SigningKey.generate()
    const c = await openSession()
    expect(
      (
        await registerInbox(
          wipeInboxId,
          wipeKey,
          await v1LinkProof(c, wipeInboxId, wipeKey.publicKey),
          bearer(c.accessToken)
        )
      ).status
    ).toBe(200)
    await commitAccountProof(c.accountId, pqKeyB)
    const wipeObj = h.inboxes.object(wipeInboxId)
    const origPrepare = h.accountsDb!.prepare.bind(h.accountsDb!)
    type Prepared = ReturnType<typeof origPrepare>
    let wiped = false
    const wrapStmt = (stmt: Prepared): Prepared => {
      const origBind = stmt.bind.bind(stmt)
      const origFirst = stmt.first.bind(stmt)
      const origAll = stmt.all.bind(stmt)
      const origRaw = stmt.raw.bind(stmt)
      const wipeOnce = async <T>(fn: () => Promise<T>) => {
        if (!wiped) {
          wiped = true
          await wipeObj.purgeForAccountDeletion()
        }
        return fn()
      }
      stmt.bind = (...args: unknown[]) => wrapStmt(origBind(...args))
      stmt.first = ((...args: unknown[]) =>
        wipeOnce(() => origFirst(...(args as [])))) as typeof stmt.first
      stmt.all = (() => wipeOnce(() => origAll())) as typeof stmt.all
      stmt.raw = ((...args: unknown[]) =>
        wipeOnce(() => origRaw(...(args as [])))) as typeof stmt.raw
      return stmt
    }
    const prepareSpy = vi
      .spyOn(h.accountsDb!, 'prepare')
      .mockImplementationOnce((query: string) => wrapStmt(origPrepare(query)))
    expect(await wipeObj.reconcileProof(c.accountId)).toBe(false)
    prepareSpy.mockRestore()
    expect(wiped).toBe(true)
    expect(h.inboxes.storage(wipeInboxId).tables()).toEqual([])
  })

  it('handles non-account native legacy sockets explicitly without silent bypass once linked to a v2 account', async () => {
    await h.kv.put('auth:legacy', 'on')
    const unlinked = await Owner.create(h)
    const legacySocket = await unlinked.connect()
    expect(legacySocket.status).toBe(101)

    const s = await openSession()
    await commitAccountProof(s.accountId, pqKeyA)
    const v2 = await v2Session(s)

    // Unlinked inbox: reconcileProof is false, creates no owner_account, keeps legacy socket open & working.
    expect(
      await h.inboxes.object(unlinked.inboxId).reconcileProof(s.accountId)
    ).toBe(false)
    expect(h.inboxes.storage(unlinked.inboxId).tables()).not.toContain(
      'owner_account'
    )
    expect(legacySocket.socket!.closedBy).toBeNull()
    expect((await unlinked.connect()).status).toBe(101)

    const writer = await unlinked.addWriter()
    await writer.putCard()
    expect(legacySocket.socket!.messages().at(-1)).toEqual({
      type: 'changed',
      seq: 1,
    })

    // Once that previously unlinked inbox is linked to a committed v2 account,
    // its open native legacy sockets close immediately and future legacy upgrades get 426.
    const linked = await registerInbox(
      unlinked.inboxId,
      unlinked.key,
      await v2LinkProof(s.accountId, unlinked.inboxId, unlinked.key.publicKey, pqKeyA),
      bearer(v2.accessToken)
    )
    expect(linked).toEqual({
      status: 200,
      body: { ok: true, accountId: s.accountId },
    })
    expect(legacySocket.socket!.closedBy).toEqual({
      code: 4004,
      reason: 'expired',
    })
    expect(await unlinked.connect()).toMatchObject({
      status: 426,
      body: relayError('upgrade_required'),
      socket: null,
    })
  })
})
