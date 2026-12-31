import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAY_MS,
  Owner,
  SigningKey,
  b64u,
  blobOfSize,
  createHarness,
  envelope,
  inviteSecrets,
  randomId,
  relayError,
  unsignedEnvelope,
  type Harness,
} from '../test/buddies'
import { bearer, openTestSession } from '../test/accounts'
import { createAccountsRoutes } from '../accounts/route'
import { inboxLinkMessage } from '../accounts/contracts'
import { resetAccountStatusCache } from '../accounts/auth'
import {
  BUDDIES_FIELD_PARSERS,
  BUDDIES_LIMITS,
  BUDDIES_PAYLOAD_PARSERS,
} from './contracts'
import { readBodyText } from './envelope'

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

/**
 * Shipped wire/size boundary verification for Buddies pairing, invites, and
 * maximum-roster storage (50 slots + open invites, 128 KiB roster, 256 KiB
 * envelope ceiling).
 *
 * Uses opaque 1088-byte ciphertext and 1184-byte public key size probes only
 * to measure headroom and rejections without claiming final protocol lengths.
 */

const START = Date.UTC(2026, 11, 1, 12)
const OPAQUE_CT_BYTES = 1_088
const OPAQUE_PK_BYTES = 1_184
/**
 * Sealed sizes measured by `src/features/buddies/lib/rosterWireBudgets.test.ts`
 * from the shipped 50-buddy worst-case roster serializer (`rosterSize.test.ts`
 * fixture + real `seal()` 29 B overhead) and its opaque additive projections
 * (`50 x 1451` and `50 x 1579` b64u chars with minimal 1-char JSON key framing).
 */
const MEASURED_SHIPPED_ROSTER_SEALED_BYTES = 73_455
const PROJECTED_CT_ROSTER_SEALED_BYTES = 146_355
const PROJECTED_PK_ROSTER_SEALED_BYTES = 152_755
const encoder = new TextEncoder()
const accounts = createAccountsRoutes()

const b64uLen = (rawBytes: number) => Math.ceil((rawBytes * 4) / 3)
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength
/** Pads a valid serialized JSON body with trailing ASCII spaces to `target` bytes. */
const padJsonToBytes = (value: unknown, target: number): string => {
  const base = JSON.stringify(value)
  const delta = target - encoder.encode(base).byteLength
  if (delta < 0) throw new Error(`Body already exceeds ${target} bytes`)
  return `${base}${' '.repeat(delta)}`
}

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

describe('Buddies pairing and invite wire budgets', () => {
  it('verifies invite/create, invite/claim, slot/add, inbox/register, card/put, and event/put boundaries', async () => {
    const opaqueCt = blobOfSize(OPAQUE_CT_BYTES)
    const opaquePk = blobOfSize(OPAQUE_PK_BYTES)
    expect(opaqueCt).toHaveLength(b64uLen(OPAQUE_CT_BYTES))
    expect(opaquePk).toHaveLength(b64uLen(OPAQUE_PK_BYTES))

    const owner = await Owner.create(h)
    const expiresAt = START + 7 * DAY_MS

    // Fixed 32-byte key fields: ownerPub (inbox/register), writerPub (slot/add),
    // claimVerifier (invite/create), and claimSecret (invite/claim).
    for (const badKey of [blobOfSize(33), opaqueCt, opaquePk]) {
      expect(
        BUDDIES_FIELD_PARSERS['inbox/register'](
          { inboxId: owner.inboxId, ownerPub: badKey },
          START
        )
      ).toBeNull()
      expect(
        BUDDIES_FIELD_PARSERS['slot/add'](
          { inboxId: owner.inboxId, slotId: randomId(), writerPub: badKey },
          START
        )
      ).toBeNull()
      expect(
        BUDDIES_FIELD_PARSERS['invite/create'](
          {
            inboxId: owner.inboxId,
            inviteId: randomId(),
            claimVerifier: badKey,
            blob: blobOfSize(300),
            expiresAt,
          },
          START
        )
      ).toBeNull()
      expect(
        BUDDIES_FIELD_PARSERS['invite/claim'](
          { inviteId: randomId(), claimSecret: badKey, blob: blobOfSize(300) },
          START
        )
      ).toBeNull()
    }

    // Route-level symmetric rejection for 1088 B ct and 1184 B pk on ownerPub & writerPub.
    for (const badKey of [opaqueCt, opaquePk]) {
      const regKey = await SigningKey.generate()
      const regEnv = await envelope(
        'inbox/register',
        { ts: START, nonce: randomId(), inboxId: randomId(), ownerPub: badKey },
        regKey
      )
      expect(await h.post('/inbox/register', regEnv)).toMatchObject({
        status: 400,
        body: relayError('bad_request'),
      })
      expect(
        await owner.send('slot/add', { slotId: randomId(), writerPub: badKey })
      ).toMatchObject({ status: 400, body: relayError('bad_request') })
    }

    // invite/create & invite/claim v1 control (~300 B sealed pairing/claim cards).
    const v1Invite = await inviteSecrets()
    const v1CreateEnv = await envelope(
      'invite/create',
      {
        ts: START,
        nonce: randomId(),
        inboxId: owner.inboxId,
        inviteId: v1Invite.inviteId,
        claimVerifier: v1Invite.claimVerifier,
        blob: blobOfSize(300),
        expiresAt,
      },
      owner.key
    )
    expect(jsonBytes(v1CreateEnv)).toBe(945)
    expect((await h.post('/invite/create', v1CreateEnv)).status).toBe(200)

    const v1ClaimEnv = unsignedEnvelope({
      inviteId: v1Invite.inviteId,
      claimSecret: v1Invite.claimSecret,
      blob: blobOfSize(300),
    })
    expect(jsonBytes(v1ClaimEnv)).toBe(690)
    expect((await h.post('/invite/claim', v1ClaimEnv)).status).toBe(200)

    // inviteBytes = 4096 B (5462 b64u chars) and claimBytes = 4096 B (5462 b64u chars):
    // single opaque 1088 B ct and 1184 B pk fit inside both blobs; 4097 B fails 400 bad_request.
    for (const rawSize of [OPAQUE_CT_BYTES, OPAQUE_PK_BYTES, BUDDIES_LIMITS.inviteBytes]) {
      const inv = await inviteSecrets()
      const createEnv = await envelope(
        'invite/create',
        {
          ts: START,
          nonce: randomId(),
          inboxId: owner.inboxId,
          inviteId: inv.inviteId,
          claimVerifier: inv.claimVerifier,
          blob: blobOfSize(rawSize),
          expiresAt,
        },
        owner.key
      )
      if (rawSize === BUDDIES_LIMITS.inviteBytes) expect(jsonBytes(createEnv)).toBe(7_694)
      expect((await h.post('/invite/create', createEnv)).status).toBe(200)

      const claimEnv = unsignedEnvelope({
        inviteId: inv.inviteId,
        claimSecret: inv.claimSecret,
        blob: blobOfSize(rawSize),
      })
      if (rawSize === BUDDIES_LIMITS.claimBytes) expect(jsonBytes(claimEnv)).toBe(7_440)
      expect((await h.post('/invite/claim', claimEnv)).status).toBe(200)
    }

    // One-over-limit inviteBytes (4097 B) and claimBytes (4097 B) -> 400 bad_request.
    const overInvite = await inviteSecrets()
    expect(
      await owner.send('invite/create', {
        inviteId: overInvite.inviteId,
        claimVerifier: overInvite.claimVerifier,
        blob: blobOfSize(BUDDIES_LIMITS.inviteBytes + 1),
        expiresAt,
      })
    ).toMatchObject({ status: 400, body: relayError('bad_request') })

    const openForOverClaim = await inviteSecrets()
    expect(
      (
        await owner.send('invite/create', {
          inviteId: openForOverClaim.inviteId,
          claimVerifier: openForOverClaim.claimVerifier,
          blob: blobOfSize(300),
          expiresAt,
        })
      ).status
    ).toBe(200)
    expect(
      await h.post(
        '/invite/claim',
        unsignedEnvelope({
          inviteId: openForOverClaim.inviteId,
          claimSecret: openForOverClaim.claimSecret,
          blob: blobOfSize(BUDDIES_LIMITS.claimBytes + 1),
        })
      )
    ).toMatchObject({ status: 400, body: relayError('bad_request') })

    // event/put (8192 B) and card/put (16384 B): symmetric 1088 B ct & 1184 B pk fit; +1 fails 400.
    const writer = await owner.addWriter()
    for (const probeSize of [OPAQUE_CT_BYTES, OPAQUE_PK_BYTES]) {
      expect((await writer.putEvent({ kind: 'pair.confirmed', blob: blobOfSize(probeSize) })).status).toBe(200)
      expect((await writer.putCard(blobOfSize(probeSize))).status).toBe(200)
    }
    expect((await writer.putEvent({ kind: 'car.invite', blob: blobOfSize(BUDDIES_LIMITS.eventBytes) })).status).toBe(200)
    expect(
      await writer.putEvent({ kind: 'car.invite', blob: blobOfSize(BUDDIES_LIMITS.eventBytes + 1) })
    ).toMatchObject({ status: 400, body: relayError('bad_request') })

    expect((await writer.putCard(blobOfSize(BUDDIES_LIMITS.cardBytes))).status).toBe(200)
    expect(await writer.putCard(blobOfSize(BUDDIES_LIMITS.cardBytes + 1))).toMatchObject({
      status: 400,
      body: relayError('bad_request'),
    })
  })

  it('measures max 50-buddy roster/put (bearer vs signed envelope) and shipped requestBytes route ceiling', async () => {
    const session = await openTestSession(accounts as never, h.env)
    const ownerKey = await SigningKey.generate()
    const inboxId = randomId()
    const accountSig = b64u(
      await session.key.sign(inboxLinkMessage(session.accountId, inboxId, ownerKey.publicKey))
    )
    const regEnv = await envelope(
      'inbox/register',
      {
        ts: START,
        nonce: randomId(),
        inboxId,
        ownerPub: ownerKey.publicKey,
        account: { accountId: session.accountId, signature: accountSig },
      },
      ownerKey
    )
    expect((await h.post('/inbox/register', regEnv, bearer(session.accessToken))).status).toBe(200)

    // Fill all 50 slots+openInvites; 51st hits 429 limit.
    for (let i = 0; i < BUDDIES_LIMITS.slotsPlusOpenInvites; i++) {
      const wKey = await SigningKey.generate()
      const res = await h.post(
        '/slot/add',
        { inboxId, slotId: randomId(), writerPub: wKey.publicKey },
        bearer(session.accessToken)
      )
      expect(res.status).toBe(200)
    }
    const overSlots = await h.post(
      '/slot/add',
      { inboxId, slotId: randomId(), writerPub: (await SigningKey.generate()).publicKey },
      bearer(session.accessToken)
    )
    expect(overSlots).toMatchObject({ status: 429, body: relayError('limit') })

    // Measured shipped worst-case 50-buddy roster baseline (73,455 B sealed): passes bearer & signed.
    const shippedBaselineBlob = blobOfSize(MEASURED_SHIPPED_ROSTER_SEALED_BYTES)
    expect(shippedBaselineBlob).toHaveLength(97_940)
    const baselineBearerBody = { inboxId, blob: shippedBaselineBlob }
    expect(jsonBytes(baselineBearerBody)).toBe(97_986)
    expect(
      (await h.post('/roster/put', baselineBearerBody, bearer(session.accessToken))).status
    ).toBe(200)
    const baselineSignedEnv = await envelope(
      'roster/put',
      { ts: START, nonce: randomId(), inboxId, blob: shippedBaselineBlob },
      ownerKey
    )
    expect(jsonBytes(baselineSignedEnv)).toBe(130_833)
    expect((await h.post('/roster/put', baselineSignedEnv)).status).toBe(200)

    // Exact rosterBytes (131,072 raw B = 174,763 b64u chars):
    // bearer plain JSON (174,809 B) vs legacy signed envelope (233,263 B due to double b64u).
    const capRosterBlob = blobOfSize(BUDDIES_LIMITS.rosterBytes)
    expect(capRosterBlob).toHaveLength(b64uLen(BUDDIES_LIMITS.rosterBytes))
    const bearerRosterBody = { inboxId, blob: capRosterBlob }
    expect(jsonBytes(bearerRosterBody)).toBe(174_809)
    expect(
      (await h.post('/roster/put', bearerRosterBody, bearer(session.accessToken))).status
    ).toBe(200)

    const signedRosterEnv = await envelope(
      'roster/put',
      { ts: START, nonce: randomId(), inboxId, blob: capRosterBlob },
      ownerKey
    )
    expect(jsonBytes(signedRosterEnv)).toBe(233_263)
    expect(jsonBytes(signedRosterEnv)).toBeLessThan(BUDDIES_LIMITS.requestBytes)
    expect((await h.post('/roster/put', signedRosterEnv)).status).toBe(200)

    // One-over-limit rosterBytes (131,073 B) rejected with 400 bad_request.
    const overRosterBlob = blobOfSize(BUDDIES_LIMITS.rosterBytes + 1)
    expect(
      BUDDIES_PAYLOAD_PARSERS['roster/put'](
        { ts: START, nonce: randomId(), inboxId, blob: overRosterBlob },
        START
      )
    ).toBeNull()
    expect(
      await h.post('/roster/put', { inboxId, blob: overRosterBlob }, bearer(session.accessToken))
    ).toMatchObject({ status: 400, body: relayError('bad_request') })

    // Opaque additive 50-buddy projections (from shipped 73,426 B plaintext + framing + 29 B seal):
    // - 50 x 1451 ch ct -> 146,355 B sealed (> rosterBytes), 195,186 B bearer, 260,433 B signed (< requestBytes)
    // - 50 x 1579 ch pk -> 152,755 B sealed (> rosterBytes), 203,720 B bearer, 271,811 B signed (> requestBytes)
    const ctRosterBlob = blobOfSize(PROJECTED_CT_ROSTER_SEALED_BYTES)
    const pkRosterBlob = blobOfSize(PROJECTED_PK_ROSTER_SEALED_BYTES)
    const ctSignedEnv = await envelope(
      'roster/put',
      { ts: START, nonce: randomId(), inboxId, blob: ctRosterBlob },
      ownerKey
    )
    const pkSignedEnv = await envelope(
      'roster/put',
      { ts: START, nonce: randomId(), inboxId, blob: pkRosterBlob },
      ownerKey
    )
    expect(jsonBytes({ inboxId, blob: ctRosterBlob })).toBe(195_186)
    expect(jsonBytes(ctSignedEnv)).toBe(260_433)
    expect(jsonBytes(ctSignedEnv)).toBeLessThan(BUDDIES_LIMITS.requestBytes)
    expect(jsonBytes({ inboxId, blob: pkRosterBlob })).toBe(203_720)
    expect(jsonBytes(pkSignedEnv)).toBe(271_811)
    expect(jsonBytes(pkSignedEnv)).toBeGreaterThan(BUDDIES_LIMITS.requestBytes)

    for (const projectedBlob of [ctRosterBlob, pkRosterBlob]) {
      expect(
        await h.post('/roster/put', { inboxId, blob: projectedBlob }, bearer(session.accessToken))
      ).toMatchObject({ status: 400, body: relayError('bad_request') })
    }
    expect(await h.post('/roster/put', ctSignedEnv)).toMatchObject({
      status: 400,
      body: relayError('bad_request'),
    })
    expect(await h.post('/roster/put', pkSignedEnv)).toMatchObject({
      status: 400,
      body: relayError('bad_request'),
    })

    // Shipped /roster/put route at exact requestBytes (262,144 B) vs requestBytes+1 (262,145 B):
    // meaningful valid JSON control succeeds at 262,144 B; at 262,145 B readBodyText returns too_large
    // which readEnvelopeText discards to null, so the shipped route returns 400 bad_request.
    const atLimitBearer = padJsonToBytes(bearerRosterBody, BUDDIES_LIMITS.requestBytes)
    expect(encoder.encode(atLimitBearer).byteLength).toBe(BUDDIES_LIMITS.requestBytes)
    expect(
      (await h.post('/roster/put', atLimitBearer, bearer(session.accessToken))).status
    ).toBe(200)
    expect(
      await h.post('/roster/put', `${atLimitBearer} `, bearer(session.accessToken))
    ).toMatchObject({ status: 400, body: relayError('bad_request') })

    const signedAtLimitEnv = await envelope(
      'roster/put',
      { ts: START, nonce: randomId(), inboxId, blob: capRosterBlob },
      ownerKey
    )
    const atLimitSigned = padJsonToBytes(signedAtLimitEnv, BUDDIES_LIMITS.requestBytes)
    expect((await h.post('/roster/put', atLimitSigned)).status).toBe(200)
    expect(await h.post('/roster/put', `${atLimitSigned} `)).toMatchObject({
      status: 400,
      body: relayError('bad_request'),
    })

    // Confirm underlying readBodyText reports too_large at 262,145 B before readEnvelopeText collapses it.
    const exactReq = new Request('http://localhost/roster/put', {
      method: 'POST',
      body: atLimitBearer,
    })
    const overReq = new Request('http://localhost/roster/put', {
      method: 'POST',
      body: `${atLimitBearer} `,
    })
    expect((await readBodyText(exactReq, BUDDIES_LIMITS.requestBytes)).ok).toBe(true)
    expect(await readBodyText(overReq, BUDDIES_LIMITS.requestBytes)).toEqual({
      ok: false,
      error: 'too_large',
    })
  })
})
