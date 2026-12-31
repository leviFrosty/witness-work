import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  b64u,
  blobOfSize,
  createHarness,
  randomBytes,
  randomId,
  relayError,
  sha256B64u,
  type Harness,
} from '../test/buddies'
import {
  accountEnvelope,
  bearer,
  nextTestIp,
  openTestSession,
  postJson,
  type TestSession,
} from '../test/accounts'
import { BUDDIES_LIMITS } from '../buddies/contracts'
import { resetAccountStatusCache } from './auth'
import {
  ACCOUNT_FIELD_PARSERS,
  ACCOUNT_LIMITS,
  approvalBlobTooLarge,
  handoffBlobTooLarge,
  parseApprovalClaim,
  parseApprovalOpen,
  parseApprovalSend,
  parseHandoffClaimRequest,
} from './contracts'
import { createAccountsRoutes } from './route'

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
 * Shipped wire/size boundary verification for Account Handoff and Web Approval.
 *
 * Probes exact v1 controls, exact caps, one-over-limit cases, whole-body
 * ceilings, and symmetric single opaque 1088-byte ciphertext / 1184-byte public
 * key payloads without claiming final protocol lengths or modifying validators.
 */

const START = Date.UTC(2026, 11, 1, 12)
const OPAQUE_CT_BYTES = 1_088
const OPAQUE_PK_BYTES = 1_184
const encoder = new TextEncoder()
const app = createAccountsRoutes()

const b64uLen = (rawBytes: number) => Math.ceil((rawBytes * 4) / 3)
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength
/** Maximum whole raw bytes whose unpadded b64u length is <= `maxChars`. */
const rawBytesForChars = (maxChars: number) => Math.floor((maxChars * 3) / 4)
/** Pads a valid serialized JSON body with trailing ASCII spaces to `target` bytes. */
const padJsonToBytes = (value: unknown, target: number): string => {
  const base = JSON.stringify(value)
  const delta = target - encoder.encode(base).byteLength
  if (delta < 0) throw new Error(`Body already exceeds ${target} bytes`)
  return `${base}${' '.repeat(delta)}`
}

let h: Harness
let phone: TestSession

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
  resetAccountStatusCache()
  phone = await openTestSession(app as never, h.env)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const postRaw = async (
  path: string,
  body: string,
  headers: Record<string, string> = {}
) => {
  const response = await app.request(
    path,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': nextTestIp(),
        ...headers,
      },
      body,
    },
    h.env
  )
  return { status: response.status, body: await response.json() }
}

const newHandoffChannel = async () => {
  const token = randomBytes(16)
  return {
    channelId: randomId(),
    claimToken: b64u(token),
    verifier: await sha256B64u(token),
  }
}

const newApprovalChannel = async () => {
  const claim = randomBytes(16)
  const browser = randomBytes(16)
  return {
    channelId: randomId(),
    claimToken: b64u(claim),
    verifier: await sha256B64u(claim),
    browserToken: b64u(browser),
    browserVerifier: await sha256B64u(browser),
  }
}

describe('Account Handoff wire budgets', () => {
  it('enforces claimPub (32 B), hello (2048 chars), key (1024 chars), and requestBytes (262,144 B) limits', async () => {
    const opaqueCt = blobOfSize(OPAQUE_CT_BYTES)
    const opaquePk = blobOfSize(OPAQUE_PK_BYTES)
    expect(opaqueCt).toHaveLength(b64uLen(OPAQUE_CT_BYTES))
    expect(opaquePk).toHaveLength(b64uLen(OPAQUE_PK_BYTES))

    // v1 control end-to-end: open -> claim -> status -> send -> receive.
    const v1 = await newHandoffChannel()
    const openBody = { channelId: v1.channelId, verifier: v1.verifier }
    expect(jsonBytes(openBody)).toBe(95)
    expect(
      (await postJson(app as never, h.env, '/handoff/open', openBody, bearer(phone.accessToken)))
        .status
    ).toBe(200)

    const v1ClaimBody = {
      channelId: v1.channelId,
      claimToken: v1.claimToken,
      claimPub: blobOfSize(32),
      hello: blobOfSize(120),
    }
    expect(jsonBytes(v1ClaimBody)).toBe(304)
    expect((await postJson(app as never, h.env, '/handoff/claim', v1ClaimBody)).status).toBe(200)

    const v1Status = await postJson(
      app as never,
      h.env,
      '/handoff/status',
      { channelId: v1.channelId },
      bearer(phone.accessToken)
    )
    expect(v1Status).toMatchObject({
      status: 200,
      body: { ok: true, status: 'claimed', claimPub: v1ClaimBody.claimPub, hello: v1ClaimBody.hello },
    })

    const v1SendBody = { channelId: v1.channelId, key: blobOfSize(130) }
    expect(jsonBytes(v1SendBody)).toBe(221)
    expect(
      (await postJson(app as never, h.env, '/handoff/send', v1SendBody, bearer(phone.accessToken)))
        .status
    ).toBe(200)

    const v1Receive = await postJson(app as never, h.env, '/handoff/receive', {
      channelId: v1.channelId,
      claimToken: v1.claimToken,
    })
    expect(v1Receive).toMatchObject({
      status: 200,
      body: { ok: true, status: 'sent', key: v1SendBody.key },
    })

    // claimPub fixed at 32 B (43 chars): 33 B, 1088 B ct, and 1184 B pk fail bad_request.
    for (const badPub of [blobOfSize(33), opaqueCt, opaquePk]) {
      expect(parseHandoffClaimRequest({ ...v1ClaimBody, claimPub: badPub })).toBeNull()
    }

    // hello cap = 2048 b64u chars (1536 raw B): single 1088 B ct (1451 chars) and 1184 B pk (1579 chars) fit,
    // while 2049 chars / 1537 raw B (2050 chars) and combined 1088+1184 B (3030 chars) fail 413 too_large.
    const maxHelloRaw = rawBytesForChars(ACCOUNT_LIMITS.handoffHelloChars)
    expect(maxHelloRaw).toBe(1_536)
    const maxHello = blobOfSize(maxHelloRaw)
    expect(maxHello).toHaveLength(ACCOUNT_LIMITS.handoffHelloChars)
    const overHello = blobOfSize(maxHelloRaw + 1)
    expect(overHello).toHaveLength(ACCOUNT_LIMITS.handoffHelloChars + 2)
    expect(handoffBlobTooLarge({ hello: 'A'.repeat(ACCOUNT_LIMITS.handoffHelloChars + 1) })).toBe(true)
    expect(handoffBlobTooLarge({ hello: overHello })).toBe(true)
    expect(parseHandoffClaimRequest({ ...v1ClaimBody, hello: overHello })).toBeNull()

    for (const [label, helloBlob] of [
      ['opaque 1088 B ct', opaqueCt],
      ['opaque 1184 B pk', opaquePk],
      ['exact 2048-char cap', maxHello],
    ] as const) {
      const ch = await newHandoffChannel()
      expect(
        (
          await postJson(
            app as never,
            h.env,
            '/handoff/open',
            { channelId: ch.channelId, verifier: ch.verifier },
            bearer(phone.accessToken)
          )
        ).status,
        label
      ).toBe(200)
      const claim = await postJson(app as never, h.env, '/handoff/claim', {
        channelId: ch.channelId,
        claimToken: ch.claimToken,
        claimPub: blobOfSize(32),
        hello: helloBlob,
      })
      expect(claim.status, label).toBe(200)
    }

    const chOverHello = await newHandoffChannel()
    expect(
      (
        await postJson(
          app as never,
          h.env,
          '/handoff/open',
          { channelId: chOverHello.channelId, verifier: chOverHello.verifier },
          bearer(phone.accessToken)
        )
      ).status
    ).toBe(200)
    for (const badHello of [
      'A'.repeat(ACCOUNT_LIMITS.handoffHelloChars + 1),
      overHello,
      blobOfSize(OPAQUE_CT_BYTES + OPAQUE_PK_BYTES),
    ]) {
      const res = await postJson(app as never, h.env, '/handoff/claim', {
        channelId: chOverHello.channelId,
        claimToken: chOverHello.claimToken,
        claimPub: blobOfSize(32),
        hello: badHello,
      })
      expect(res).toMatchObject({ status: 413, body: relayError('too_large') })
    }
    // Symmetric route-level rejection for 33 B, 1088 B ct, and 1184 B pk in claimPub.
    for (const badPub of [blobOfSize(33), opaqueCt, opaquePk]) {
      const badPubRes = await postJson(app as never, h.env, '/handoff/claim', {
        channelId: chOverHello.channelId,
        claimToken: chOverHello.claimToken,
        claimPub: badPub,
        hello: blobOfSize(120),
      })
      expect(badPubRes).toMatchObject({ status: 400, body: relayError('bad_request') })
    }

    // handoff/send key cap = 1024 b64u chars (768 raw B):
    // even a SINGLE 1088 B ciphertext (1451 chars) or 1184 B pubkey (1579 chars) is rejected (413 too_large).
    const maxKeyRaw = rawBytesForChars(ACCOUNT_LIMITS.handoffKeyChars)
    expect(maxKeyRaw).toBe(768)
    const maxKey = blobOfSize(maxKeyRaw)
    expect(maxKey).toHaveLength(ACCOUNT_LIMITS.handoffKeyChars)

    expect(
      (
        await postJson(app as never, h.env, '/handoff/claim', {
          channelId: chOverHello.channelId,
          claimToken: chOverHello.claimToken,
          claimPub: blobOfSize(32),
          hello: blobOfSize(120),
        })
      ).status
    ).toBe(200)

    for (const badKey of [
      'A'.repeat(ACCOUNT_LIMITS.handoffKeyChars + 1),
      blobOfSize(maxKeyRaw + 1),
      opaqueCt,
      opaquePk,
    ]) {
      expect(handoffBlobTooLarge({ key: badKey })).toBe(true)
      expect(
        ACCOUNT_FIELD_PARSERS['handoff/send']({ channelId: chOverHello.channelId, key: badKey })
      ).toBeNull()
      const bearerRes = await postJson(
        app as never,
        h.env,
        '/handoff/send',
        { channelId: chOverHello.channelId, key: badKey },
        bearer(phone.accessToken)
      )
      expect(bearerRes).toMatchObject({ status: 413, body: relayError('too_large') })

      // Legacy signed envelope path rejects with 413 too_large too.
      const legacyEnv = await accountEnvelope('handoff/send', phone.key, {
        channelId: chOverHello.channelId,
        key: badKey,
      })
      const legacyRes = await postJson(app as never, h.env, '/handoff/send', legacyEnv)
      expect(legacyRes).toMatchObject({ status: 413, body: relayError('too_large') })
    }

    // Exact 1024-char key succeeds on bearer and measures exact serialized bytes.
    const capSendBody = { channelId: chOverHello.channelId, key: maxKey }
    expect(jsonBytes(capSendBody)).toBe(1_071)
    expect(
      (await postJson(app as never, h.env, '/handoff/send', capSendBody, bearer(phone.accessToken)))
        .status
    ).toBe(200)

    // Whole-body requestBytes ceiling on handoff: exact 262,144 B valid JSON succeeds (200),
    // while 262,145 B is rejected as 400 bad_request because readEnvelopeText discards too_large.
    const chAtLimit = await newHandoffChannel()
    const atLimitHandoff = padJsonToBytes(
      { channelId: chAtLimit.channelId, verifier: chAtLimit.verifier },
      BUDDIES_LIMITS.requestBytes
    )
    expect(encoder.encode(atLimitHandoff).byteLength).toBe(BUDDIES_LIMITS.requestBytes)
    expect(
      (await postRaw('/handoff/open', atLimitHandoff, bearer(phone.accessToken))).status
    ).toBe(200)
    const chOverLimit = await newHandoffChannel()
    const overLimitHandoff = padJsonToBytes(
      { channelId: chOverLimit.channelId, verifier: chOverLimit.verifier },
      BUDDIES_LIMITS.requestBytes + 1
    )
    expect(
      await postRaw('/handoff/open', overLimitHandoff, bearer(phone.accessToken))
    ).toMatchObject({ status: 400, body: relayError('bad_request') })
  })
})

describe('Web Approval wire budgets', () => {
  it('enforces hello (1024 chars), phonePub (32 B), key (1024 chars), and requestBytes (262,144 B) limits', async () => {
    const opaqueCt = blobOfSize(OPAQUE_CT_BYTES)
    const opaquePk = blobOfSize(OPAQUE_PK_BYTES)
    const maxHelloRaw = rawBytesForChars(ACCOUNT_LIMITS.approvalHelloChars)
    const maxKeyRaw = rawBytesForChars(ACCOUNT_LIMITS.approvalKeyChars)
    expect(maxHelloRaw).toBe(768)
    expect(maxKeyRaw).toBe(768)

    // v1 control end-to-end: open -> claim -> status -> send -> receive.
    const v1 = await newApprovalChannel()
    const v1OpenBody = {
      channelId: v1.channelId,
      verifier: v1.verifier,
      browserVerifier: v1.browserVerifier,
      hello: blobOfSize(110),
    }
    expect(jsonBytes(v1OpenBody)).toBe(317)
    expect((await postJson(app as never, h.env, '/approval/open', v1OpenBody)).status).toBe(200)

    const v1ClaimBody = {
      channelId: v1.channelId,
      claimToken: v1.claimToken,
      phonePub: blobOfSize(32),
    }
    expect(jsonBytes(v1ClaimBody)).toBe(133)
    expect(
      (await postJson(app as never, h.env, '/approval/claim', v1ClaimBody, bearer(phone.accessToken)))
        .status
    ).toBe(200)

    const v1Status = await postJson(app as never, h.env, '/approval/status', {
      channelId: v1.channelId,
      browserToken: v1.browserToken,
    })
    expect(v1Status).toMatchObject({
      status: 200,
      body: { ok: true, status: 'claimed', phonePub: v1ClaimBody.phonePub },
    })

    const v1SendBody = { channelId: v1.channelId, key: blobOfSize(160) }
    expect(jsonBytes(v1SendBody)).toBe(261)
    expect(
      (await postJson(app as never, h.env, '/approval/send', v1SendBody, bearer(phone.accessToken)))
        .status
    ).toBe(200)

    const v1Receive = await postJson(app as never, h.env, '/approval/receive', {
      channelId: v1.channelId,
      browserToken: v1.browserToken,
    })
    expect(v1Receive).toMatchObject({
      status: 200,
      body: { ok: true, status: 'sent', key: v1SendBody.key, ticket: expect.any(String) },
    })

    // approval/open hello cap = 1024 chars (768 raw B):
    // single 1088 B ct (1451 chars) and 1184 B pk (1579 chars) BOTH fail 413 too_large.
    const ch = await newApprovalChannel()
    const baseOpen = {
      channelId: ch.channelId,
      verifier: ch.verifier,
      browserVerifier: ch.browserVerifier,
    }
    for (const badHello of [
      'A'.repeat(ACCOUNT_LIMITS.approvalHelloChars + 1),
      blobOfSize(maxHelloRaw + 1),
      opaqueCt,
      opaquePk,
    ]) {
      expect(approvalBlobTooLarge({ hello: badHello })).toBe(true)
      expect(parseApprovalOpen({ ...baseOpen, hello: badHello })).toBeNull()
      const res = await postJson(app as never, h.env, '/approval/open', {
        ...baseOpen,
        hello: badHello,
      })
      expect(res).toMatchObject({ status: 413, body: relayError('too_large') })
    }

    // Exact 1024-char hello succeeds.
    const capOpenBody = { ...baseOpen, hello: blobOfSize(maxHelloRaw) }
    expect(jsonBytes(capOpenBody)).toBe(1_194)
    expect((await postJson(app as never, h.env, '/approval/open', capOpenBody)).status).toBe(200)

    // approval/claim phonePub fixed at 32 B (43 chars): 33 B, 1088 B ct, 1184 B pk fail 400 bad_request.
    for (const badPub of [blobOfSize(33), opaqueCt, opaquePk]) {
      const body = { channelId: ch.channelId, claimToken: ch.claimToken, phonePub: badPub }
      expect(parseApprovalClaim(body)).toBeNull()
      const res = await postJson(
        app as never,
        h.env,
        '/approval/claim',
        body,
        bearer(phone.accessToken)
      )
      expect(res).toMatchObject({ status: 400, body: relayError('bad_request') })
    }
    expect(
      (
        await postJson(
          app as never,
          h.env,
          '/approval/claim',
          { channelId: ch.channelId, claimToken: ch.claimToken, phonePub: blobOfSize(32) },
          bearer(phone.accessToken)
        )
      ).status
    ).toBe(200)

    // approval/send key cap = 1024 chars (768 raw B):
    // single 1088 B ct (1451 chars) and 1184 B pk (1579 chars) BOTH fail 413 too_large.
    for (const badKey of [
      'A'.repeat(ACCOUNT_LIMITS.approvalKeyChars + 1),
      blobOfSize(maxKeyRaw + 1),
      opaqueCt,
      opaquePk,
    ]) {
      expect(approvalBlobTooLarge({ key: badKey })).toBe(true)
      expect(parseApprovalSend({ channelId: ch.channelId, key: badKey })).toBeNull()
      const res = await postJson(
        app as never,
        h.env,
        '/approval/send',
        { channelId: ch.channelId, key: badKey },
        bearer(phone.accessToken)
      )
      expect(res).toMatchObject({ status: 413, body: relayError('too_large') })
    }

    // Exact 1024-char key succeeds.
    const capSendBody = { channelId: ch.channelId, key: blobOfSize(maxKeyRaw) }
    expect(jsonBytes(capSendBody)).toBe(1_071)
    expect(
      (await postJson(app as never, h.env, '/approval/send', capSendBody, bearer(phone.accessToken)))
        .status
    ).toBe(200)

    // Whole-body requestBytes ceiling on approval: exact 262,144 B valid JSON succeeds (200),
    // while 262,145 B is rejected as 400 bad_request because readPlainJson -> readEnvelopeText discards too_large.
    const chAtLimit = await newApprovalChannel()
    const atLimitApproval = padJsonToBytes(
      {
        channelId: chAtLimit.channelId,
        verifier: chAtLimit.verifier,
        browserVerifier: chAtLimit.browserVerifier,
        hello: blobOfSize(110),
      },
      BUDDIES_LIMITS.requestBytes
    )
    expect(encoder.encode(atLimitApproval).byteLength).toBe(BUDDIES_LIMITS.requestBytes)
    expect((await postRaw('/approval/open', atLimitApproval)).status).toBe(200)
    const chOverLimit = await newApprovalChannel()
    const overLimitApproval = padJsonToBytes(
      {
        channelId: chOverLimit.channelId,
        verifier: chOverLimit.verifier,
        browserVerifier: chOverLimit.browserVerifier,
        hello: blobOfSize(110),
      },
      BUDDIES_LIMITS.requestBytes + 1
    )
    expect(await postRaw('/approval/open', overLimitApproval)).toMatchObject({
      status: 400,
      body: relayError('bad_request'),
    })
  })
})
