import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  blobOfSize,
  createHarness,
  randomId,
  type Harness,
} from '../test/buddies'
import { bearer, openTestSession, type TestSession } from '../test/accounts'
import {
  SpaceMember,
  fakeLink,
  fakeWrap,
  openLink,
  scopeId,
  spacesError,
  spacesRoutes,
  uuid,
} from '../test/spaces'
import { resetAccountStatusCache } from '../accounts/auth'
import { createAccountsRoutes } from '../accounts/route'
import {
  SPACES_FIELD_PARSERS,
  SPACES_GUEST_PARSERS,
  SPACES_LIMITS,
  spacesBodyLimit,
} from './contracts'
import { SPACES_MAX_MEMBERS_KEY } from './switches'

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
 * Shipped wire/size boundary verification for Shared Spaces membership,
 * rotation, guest links, and rekey at maximum roster sizes.
 *
 * Uses symmetric opaque 1088-byte ciphertext and 1184-byte public key size
 * probes only to measure where current shipped v1 limits reject them; does not
 * claim final protocol lengths or relax any v1 validation.
 */

const START = Date.UTC(2026, 11, 1, 12)
const OPAQUE_CT_BYTES = 1_088
const OPAQUE_PK_BYTES = 1_184
const V1_WRAP_BYTES = 105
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
let sharedSession: TestSession

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
  resetAccountStatusCache()
  sharedSession = await openTestSession(accounts as never, h.env)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const openMember = (spaceId?: string) =>
  SpaceMember.open(h.env, spaceId, sharedSession)

describe('Shared Spaces membership & rotation wire budgets', () => {
  it('enforces exact 32-byte dhPub and 512-byte wrap limits symmetrically on create, join, and member/rotate', async () => {
    const opaqueCt = blobOfSize(OPAQUE_CT_BYTES)
    const opaquePk = blobOfSize(OPAQUE_PK_BYTES)
    expect(opaqueCt).toHaveLength(b64uLen(OPAQUE_CT_BYTES))
    expect(opaquePk).toHaveLength(b64uLen(OPAQUE_PK_BYTES))

    const owner = await openMember()
    const v1CreateBody = await owner.createBody(fakeWrap())
    expect(v1CreateBody.dhPub).toHaveLength(43)
    expect(v1CreateBody.wrap).toHaveLength(b64uLen(V1_WRAP_BYTES))
    expect(jsonBytes(v1CreateBody)).toBe(334)

    // One-over-limit and both opaque probes fail validation on create.
    for (const badWrap of [blobOfSize(SPACES_LIMITS.wrapBytes + 1), opaqueCt, opaquePk]) {
      expect(SPACES_FIELD_PARSERS.create({ ...v1CreateBody, wrap: badWrap }, START)).toEqual({
        ok: false,
        error: 'bad_request',
      })
      expect(await owner.create(badWrap)).toMatchObject({
        status: 400,
        body: spacesError('bad_request'),
      })
    }
    for (const badPub of [blobOfSize(33), opaqueCt, opaquePk]) {
      expect(SPACES_FIELD_PARSERS.create({ ...v1CreateBody, dhPub: badPub }, START)).toEqual({
        ok: false,
        error: 'bad_request',
      })
      expect(await owner.create(fakeWrap(), { dhPub: badPub })).toMatchObject({
        status: 400,
        body: spacesError('bad_request'),
      })
    }

    // Exact wrapBytes (512 raw / 683 b64u) succeeds on create.
    const capWrap = blobOfSize(SPACES_LIMITS.wrapBytes)
    expect(capWrap).toHaveLength(b64uLen(SPACES_LIMITS.wrapBytes))
    const capCreateBody = await owner.createBody(capWrap)
    expect(jsonBytes(capCreateBody)).toBe(877)
    expect((await owner.create(capWrap)).status).toBe(200)

    // Join boundaries: exact cap passes; +1 and both opaque probes fail symmetrically.
    const invite = await owner.invite()
    expect(invite.response.status).toBe(200)
    const joiner = await openMember(owner.spaceId)

    for (const badWrap of [blobOfSize(SPACES_LIMITS.wrapBytes + 1), opaqueCt, opaquePk]) {
      expect((await joiner.join(invite, { wrap: badWrap })).status).toBe(400)
    }
    for (const badPub of [blobOfSize(33), opaqueCt, opaquePk]) {
      expect((await joiner.join(invite, { dhPub: badPub })).status).toBe(400)
    }
    expect((await joiner.join(invite, { wrap: capWrap })).status).toBe(200)

    // member/rotate boundaries: exact cap passes; +1 and both opaque probes fail symmetrically.
    const rotated = await openMember(owner.spaceId)
    const rotateBase = {
      ...joiner.fields,
      newMemberId: rotated.memberId,
      newDhPub: rotated.dhPub,
      newTokenHash: await rotated.tokenHash(),
      newWrap: capWrap,
    }
    for (const badWrap of [blobOfSize(SPACES_LIMITS.wrapBytes + 1), opaqueCt, opaquePk]) {
      expect((await joiner.send('member/rotate', { ...rotateBase, newWrap: badWrap })).status).toBe(
        400
      )
    }
    for (const badPub of [blobOfSize(33), opaqueCt, opaquePk]) {
      expect((await joiner.send('member/rotate', { ...rotateBase, newDhPub: badPub })).status).toBe(
        400
      )
    }
    expect((await joiner.send('member/rotate', rotateBase)).status).toBe(200)
  })
})

describe('Shared Spaces rekey & guest wire budgets at maximum roster', () => {
  it('measures default maxMembers (10) rekey and rejects one-over-limit roster and opaque wraps', async () => {
    const owner = await openMember()
    expect((await owner.create()).status).toBe(200)
    const members: SpaceMember[] = [owner]
    for (let i = 1; i < SPACES_LIMITS.defaultMaxMembers; i++) {
      const m = await openMember(owner.spaceId)
      await m.joinVia(owner)
      members.push(m)
    }
    // 11th open invite hits defaultMaxMembers = 10.
    const overRosterInvite = await owner.invite()
    expect(overRosterInvite.response).toMatchObject({ status: 429, body: spacesError('limit') })

    const v1Body = {
      ...owner.fields,
      epoch: 2,
      wraps: members.map((m) => ({ memberId: m.memberId, wrap: fakeWrap() })),
      link: fakeLink(START),
    }
    expect(jsonBytes(v1Body)).toBe(2_187)
    expect((await owner.send('rekey', v1Body)).status).toBe(200)

    // Even a single 1088 B ct or 1184 B pk wrap in the 10-member rekey is rejected.
    const oneOpaqueCt = {
      ...v1Body,
      epoch: 3,
      wraps: members.map((m, idx) => ({
        memberId: m.memberId,
        wrap: idx === 0 ? blobOfSize(OPAQUE_CT_BYTES) : fakeWrap(),
      })),
    }
    const oneOpaquePk = {
      ...v1Body,
      epoch: 3,
      wraps: members.map((m, idx) => ({
        memberId: m.memberId,
        wrap: idx === 0 ? blobOfSize(OPAQUE_PK_BYTES) : fakeWrap(),
      })),
    }
    expect(jsonBytes(oneOpaqueCt)).toBe(3_498)
    expect(jsonBytes(oneOpaquePk)).toBe(3_626)
    expect((await owner.send('rekey', oneOpaqueCt)).status).toBe(400)
    expect((await owner.send('rekey', oneOpaquePk)).status).toBe(400)
  })

  it('measures ceiling maxMembers (100) rekey with max open guest links (10 x 30 scopes) and body ceilings', async () => {
    await h.kv.put(SPACES_MAX_MEMBERS_KEY, String(SPACES_LIMITS.maxMembersCeiling))
    const owner = await openMember()
    expect((await owner.create(undefined, { mode: 'scoped' })).status).toBe(200)

    const members: SpaceMember[] = [owner]
    for (let i = 1; i < SPACES_LIMITS.maxMembersCeiling; i++) {
      const m = await openMember(owner.spaceId)
      await m.joinVia(owner)
      members.push(m)
    }
    expect(members).toHaveLength(SPACES_LIMITS.maxMembersCeiling)

    // Open the maximum 10 guest links, each spanning the maximum 30 scopes.
    const scopes = Array.from({ length: SPACES_LIMITS.scopesPerLink }, () => scopeId())
    const links = []
    for (let i = 0; i < SPACES_LIMITS.openLinks; i++) {
      const link = await openLink(owner, scopes)
      expect(link.response.status).toBe(200)
      links.push(link)
    }
    // 11th open guest link hits openLinks = 10; 31 scopes hits scopesPerLink = 30.
    expect((await openLink(owner, scopes)).response).toMatchObject({
      status: 429,
      body: spacesError('limit'),
    })
    expect((await openLink(owner, [...scopes, scopeId()])).response.status).toBe(400)

    // 100-member v1 rekey (105 B wraps + 90 B link.blob).
    const v1Rekey100 = {
      ...owner.fields,
      epoch: 2,
      wraps: members.map((m) => ({ memberId: m.memberId, wrap: fakeWrap() })),
      link: fakeLink(START),
    }
    expect(v1Rekey100.link.blob).toHaveLength(120)
    expect(jsonBytes(v1Rekey100)).toBe(19_107)
    expect((await owner.send('rekey', v1Rekey100)).status).toBe(200)

    // 100-member max-allowed rekey (512 B wraps + 16 KiB link.blob).
    const capRekey100 = {
      ...owner.fields,
      epoch: 3,
      wraps: members.map((m) => ({
        memberId: m.memberId,
        wrap: blobOfSize(SPACES_LIMITS.wrapBytes),
      })),
      link: { stamp: START, blob: blobOfSize(SPACES_LIMITS.blobBytes) },
    }
    expect(jsonBytes(capRekey100)).toBe(95_133)
    expect(jsonBytes(capRekey100)).toBeLessThan(spacesBodyLimit('rekey'))
    expect((await owner.send('rekey', capRekey100)).status).toBe(200)

    // One-over-limit wraps count (101) and link.blob (16385 B).
    expect(
      SPACES_FIELD_PARSERS.rekey(
        {
          ...v1Rekey100,
          epoch: 4,
          wraps: [...v1Rekey100.wraps, { memberId: randomId(), wrap: fakeWrap() }],
        },
        START
      )
    ).toEqual({ ok: false, error: 'bad_request' })
    expect(
      (
        await owner.send('rekey', {
          ...v1Rekey100,
          epoch: 4,
          link: { stamp: START, blob: blobOfSize(SPACES_LIMITS.blobBytes + 1) },
        })
      ).status
    ).toBe(413)

    // 100-member rekey with 1088 B opaque ciphertext wraps or 1184 B pubkey wraps:
    // serialized JSON fits inside requestBytes (262,144 B), but fails wrapBytes (512 B).
    const ctRekey100 = {
      ...owner.fields,
      epoch: 4,
      wraps: members.map((m) => ({
        memberId: m.memberId,
        wrap: blobOfSize(OPAQUE_CT_BYTES),
      })),
      link: fakeLink(START),
    }
    const pkRekey100 = {
      ...ctRekey100,
      wraps: members.map((m) => ({
        memberId: m.memberId,
        wrap: blobOfSize(OPAQUE_PK_BYTES),
      })),
    }
    expect(jsonBytes(ctRekey100)).toBe(150_207)
    expect(jsonBytes(pkRekey100)).toBe(163_007)
    expect(jsonBytes(ctRekey100)).toBeLessThan(SPACES_LIMITS.requestBytes)
    expect((await owner.send('rekey', ctRekey100)).status).toBe(400)
    expect((await owner.send('rekey', pkRekey100)).status).toBe(400)

    // Whole-request body ceiling on /rekey: exact 262,144 B valid JSON succeeds (200),
    // while 262,145 B is rejected by readBodyText before parsing (413 too_large).
    const rawRekey = async (body: string) =>
      spacesRoutes.request(
        '/rekey',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...bearer(sharedSession.accessToken),
          },
          body,
        },
        h.env
      )
    const atLimitRekey = padJsonToBytes({ ...v1Rekey100, epoch: 4 }, SPACES_LIMITS.requestBytes)
    expect(encoder.encode(atLimitRekey).byteLength).toBe(SPACES_LIMITS.requestBytes)
    expect((await rawRekey(atLimitRekey)).status).toBe(200)
    const overLimitRekey = padJsonToBytes(
      { ...v1Rekey100, epoch: 5 },
      SPACES_LIMITS.requestBytes + 1
    )
    const overBody = await rawRekey(overLimitRekey)
    expect(overBody.status).toBe(413)
    expect(await overBody.json()).toEqual(spacesError('too_large'))

    // Guest link wire boundaries: link/create verifier (32 B fixed), g.<linkId> record (16 KiB),
    // guest/put linkToken (32 B fixed), guestBlobBytes (4 KiB), guestBodyBytes (64 KiB).
    for (const badVerifier of [
      blobOfSize(33),
      blobOfSize(OPAQUE_CT_BYTES),
      blobOfSize(OPAQUE_PK_BYTES),
    ]) {
      expect(
        SPACES_FIELD_PARSERS['link/create'](
          {
            ...owner.fields,
            linkId: randomId(),
            verifier: badVerifier,
            scopes: [scopes[0]],
            expiresAt: START + 3_600_000,
            epoch: 4,
          },
          START
        )
      ).toEqual({ ok: false, error: 'bad_request' })
    }

    const firstLink = links[0]
    const guestKeysId = `g.${firstLink.linkId}`
    // Both single 1088 B ct and 1184 B pk blobs fit in g.<linkId> (capped at blobBytes = 16,384 B).
    expect((await owner.put([{ recordId: guestKeysId, epoch: 4, blob: blobOfSize(OPAQUE_CT_BYTES) }])).status).toBe(200)
    expect((await owner.put([{ recordId: guestKeysId, epoch: 4, blob: blobOfSize(OPAQUE_PK_BYTES) }])).status).toBe(200)
    expect((await owner.put([{ recordId: guestKeysId, epoch: 4, blob: blobOfSize(SPACES_LIMITS.blobBytes) }])).status).toBe(200)
    expect((await owner.put([{ recordId: guestKeysId, epoch: 4, blob: blobOfSize(SPACES_LIMITS.blobBytes + 1) }])).status).toBe(413)

    // guest/put boundaries: linkToken fixed at 32 B; symmetric 1088 B ct & 1184 B pk fit in 4 KiB blob;
    // guestBlobBytes + 1 -> 413; exact guestBodyBytes (65,536 B) valid JSON -> 200; +1 -> 413 too_large.
    const doorRecord = (blob: string) => ({
      recordId: `s.${scopes[0]}.${uuid()}`,
      epoch: 4,
      stamp: START,
      blob,
    })
    for (const badToken of [
      blobOfSize(33),
      blobOfSize(OPAQUE_CT_BYTES),
      blobOfSize(OPAQUE_PK_BYTES),
    ]) {
      expect(
        SPACES_GUEST_PARSERS['guest/put'](
          {
            spaceId: owner.spaceId,
            linkId: firstLink.linkId,
            linkToken: badToken,
            records: [doorRecord(blobOfSize(64))],
          },
          START
        )
      ).toEqual({ ok: false, error: 'bad_request' })
    }
    firstLink.guest.epoch = 4
    expect((await firstLink.guest.put([doorRecord(blobOfSize(OPAQUE_CT_BYTES))])).status).toBe(200)
    expect((await firstLink.guest.put([doorRecord(blobOfSize(OPAQUE_PK_BYTES))])).status).toBe(200)
    expect((await firstLink.guest.put([doorRecord(blobOfSize(SPACES_LIMITS.guestBlobBytes))])).status).toBe(200)
    expect((await firstLink.guest.put([doorRecord(blobOfSize(SPACES_LIMITS.guestBlobBytes + 1))])).status).toBe(413)

    const rawGuestPut = async (body: string) =>
      spacesRoutes.request(
        '/guest/put',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.42',
          },
          body,
        },
        h.env
      )
    const atLimitGuestPut = padJsonToBytes(
      { ...firstLink.guest.fields, records: [doorRecord(blobOfSize(64))] },
      SPACES_LIMITS.guestBodyBytes
    )
    expect(encoder.encode(atLimitGuestPut).byteLength).toBe(SPACES_LIMITS.guestBodyBytes)
    expect((await rawGuestPut(atLimitGuestPut)).status).toBe(200)
    const overGuestPut = await rawGuestPut(`${atLimitGuestPut} `)
    expect(overGuestPut.status).toBe(413)
    expect(await overGuestPut.json()).toEqual(spacesError('too_large'))
    expect(firstLink.verifier).toHaveLength(43)
  })
})
