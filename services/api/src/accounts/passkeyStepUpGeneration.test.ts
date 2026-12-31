import { reserveProof } from '../test/proofGuard'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { sql as drizzleSql } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import {
  SigningKey,
  TEST_ANDROID_ORIGIN,
  TEST_RP_ID,
  b64u,
  createHarness,
  randomBytes,
  randomId,
  type Harness,
} from '../test/buddies'
import {
  bearer,
  openTestSession,
  requestJson,
  type TestSession,
} from '../test/accounts'
import { PasskeyClient, authorization, signedEnvelope } from '../test/passkeys'
import { fakeWrap, type SoftPasskey } from '../test/webauthn'
import type { AppEnv } from '../types'
import { accountSignedMessage, rekeyNewKeyMessage } from './contracts'
import { createAccountsRoutes } from './route'
import { resetAccountStatusCache, type AccountAuth } from './auth'
import {
  PASSKEY_TOKEN_LIMITS,
  issueChallengeToken,
  openChallengeToken,
} from './passkeyTokens'
import { stepUpUpdate } from './sessionStore'
import { accountsDb, changes } from './store'
import { resetSyncEntitlementCache } from './sync'
import { accountSupporterStatus } from './supporter'
import { freshFinalEnrollmentAuthSql } from '../pq/enrollmentFreshness'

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

vi.mock('./supporter', async (original) => ({
  ...(await original<typeof import('./supporter')>()),
  accountSupporterStatus: vi.fn(),
}))

/**
 * Step-up challenge generation binding and atomic D1 checks (#1679 follow-up):
 * a pre-rekey web passkey step-up challenge must never redeem after a rekey
 * (either sequentially or in a concurrent D1 batch race) to establish
 * post-rekey freshness on the same session.
 */

const START = Date.UTC(2026, 10, 1, 12)
const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const app = new Hono<AppEnv>().route('/', createAccountsRoutes()) as never
const encoder = new TextEncoder()

const syntheticCommitLog = sqliteTable('synthetic_stepup_freshness_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  note: text('note').notNull(),
})

type Caller = Pick<
  TestSession,
  'key' | 'accessToken' | 'accountId' | 'sessionId' | 'refreshToken'
>

let h: Harness
let client: PasskeyClient

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  h = await createHarness()
  resetAccountStatusCache()
  resetSyncEntitlementCache()
  vi.mocked(accountSupporterStatus).mockResolvedValue({
    supporter: false,
    expiresAt: null,
    customers: 0,
  })
  h.accountsDb!.db.exec(`
    CREATE TABLE IF NOT EXISTS synthetic_stepup_freshness_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      note TEXT NOT NULL
    )
  `)
  client = new PasskeyClient((method, path, body, headers = {}) =>
    requestJson(app, h.env, method, path, body, headers)
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms)
const send = (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>
) => requestJson(app, h.env, method, path, body, headers)
const phone = (key?: SigningKey, fields?: Record<string, unknown>) =>
  openTestSession(app, h.env, key, fields)
const query = (statement: string, ...params: (string | number | null)[]) =>
  h.accountsDb!.db.prepare(statement).all(...params) as Record<
    string,
    unknown
  >[]

const refreshCaller = async (caller: Caller): Promise<Caller> => {
  const refreshed = await send('POST', '/sessions/refresh', {
    refreshToken: caller.refreshToken,
  })
  expect(refreshed.status).toBe(200)
  return {
    ...caller,
    accessToken: refreshed.body.accessToken,
    refreshToken: refreshed.body.refreshToken,
  }
}

const openWebSession = async (
  key: SigningKey,
  passkey: SoftPasskey
): Promise<Caller> => {
  const { assert } = await client.signIn(passkey)
  expect(assert.status).toBe(200)
  const { reply } = await client.openWeb(key, assert.body.ticket)
  expect(reply.status).toBe(201)
  return { key, ...reply.body }
}

const setupWebAccount = async ({
  synced = false,
}: { synced?: boolean } = {}) => {
  const phoneSession = await phone()
  const registered = await client.register(phoneSession, {
    synced,
    extra: { wrapId: randomId(), wrap: fakeWrap() },
  })
  expect(registered.added.status).toBe(200)
  const web = await openWebSession(phoneSession.key, registered.passkey)
  return { phoneSession, passkey: registered.passkey, web }
}

const buildRekeyPayload = async (
  caller: Pick<Caller, 'key'>,
  newKey: SigningKey,
  keyEpoch: number
) => {
  const bytes = encoder.encode(
    JSON.stringify({
      accountPub: caller.key.publicKey,
      ts: Date.now(),
      nonce: randomId(),
      newAccountPub: newKey.publicKey,
      keyEpoch,
      history: b64u(randomBytes(256)),
    })
  )
  return {
    payload: b64u(bytes),
    signature: b64u(
      await caller.key.sign(accountSignedMessage('account/rekey', bytes))
    ),
    newSignature: b64u(await newKey.sign(rekeyNewKeyMessage(bytes))),
  }
}

const rekeyFromCaller = async (caller: Caller, keyEpoch: number) => {
  const newKey = await SigningKey.generate()
  const body = await buildRekeyPayload(caller, newKey, keyEpoch)
  const response = await send(
    'POST',
    '/account/rekey',
    body,
    bearer(caller.accessToken)
  )
  return {
    response,
    newKey,
    caller: {
      ...caller,
      key: newKey,
      accessToken: response.body.accessToken ?? caller.accessToken,
    },
  }
}

const sessionSnapshot = (sessionId: string) =>
  query(
    'SELECT key_epoch, created_at, step_up_at, step_up_credential_id, revoked_at, ended_reason FROM account_sessions WHERE id = ?',
    sessionId
  )[0] as {
    key_epoch: number
    created_at: number
    step_up_at: number | null
    step_up_credential_id: string | null
    revoked_at: number | null
    ended_reason: string | null
  }

const passkeySnapshot = (credentialId: string) =>
  query(
    'SELECT counter, last_used_at FROM passkeys WHERE credential_id = ?',
    credentialId
  )[0] as {
    counter: number
    last_used_at: number | null
  }

const checkFreshEnrollment = async (
  auth: AccountAuth,
  note: string,
  now: number = Date.now()
): Promise<boolean> => {
  const db = accountsDb(h.env.ACCOUNTS_DB!)
  const predicate = freshFinalEnrollmentAuthSql({
    auth,
    accountId: auth.accountId,
    keyEpoch: auth.keyEpoch,
    now,
  })
  const result = await db
    .insert(syntheticCommitLog)
    .select(drizzleSql`SELECT NULL, ${note} WHERE ${predicate}`)
  return changes(result) === 1
}

/**
 * Ages a web session past 24 hours so it can call `POST /account/rekey`,
 * refreshes its access token, and performs one real passkey step-up.
 */
const prepareWebForRekey = async (web: Caller, passkey: SoftPasskey) => {
  advance(DAY + MINUTE)
  const refreshed = await refreshCaller(web)
  const step = await client.stepUp(refreshed, passkey)
  expect(step.assert.status).toBe(200)
  return { web: refreshed, stepUpAt: step.assert.body.stepUpAt as number }
}

describe('step-up challenge generation binding', () => {
  it('binds new opaque step-up challenges to current keyEpoch while keeping contract and TTLs intact', async () => {
    const { web, passkey } = await setupWebAccount()
    const issuedAt = Date.now()
    const challenge = await client.challenge(
      { purpose: 'step-up' },
      web.accessToken
    )
    expect(challenge.status).toBe(200)
    expect(Object.keys(challenge.body).sort()).toEqual([
      'challengeToken',
      'ok',
      'options',
    ])
    expect(challenge.body.options.timeout).toBe(300_000)
    const claims = await openChallengeToken(
      h.env,
      challenge.body.challengeToken,
      issuedAt
    )
    expect(claims).toMatchObject({
      purpose: 'step-up',
      accountId: web.accountId,
      sessionId: web.sessionId,
      keyEpoch: 0,
      expiresAt: issuedAt + PASSKEY_TOKEN_LIMITS.challengeMs,
    })

    // Non-step-up challenge tokens omit keyEpoch and keep their existing TTLs.
    const signInChallenge = await client.challenge({ purpose: 'sign-in' })
    const signInClaims = await openChallengeToken(
      h.env,
      signInChallenge.body.challengeToken,
      issuedAt
    )
    expect(signInClaims?.keyEpoch).toBeUndefined()
    expect(signInClaims?.expiresAt).toBe(
      issuedAt + PASSKEY_TOKEN_LIMITS.challengeMs
    )

    // Tampering with keyEpoch in the opaque token breaks HMAC verification.
    const [rawPayload, rawMac] = (
      challenge.body.challengeToken as string
    ).split('.')
    const decoded = JSON.parse(
      Buffer.from(rawPayload, 'base64url').toString('utf8')
    )
    decoded.keyEpoch = 1
    const tampered = `${b64u(encoder.encode(JSON.stringify(decoded)))}.${rawMac}`
    expect(await openChallengeToken(h.env, tampered, issuedAt)).toBeNull()
    const tamperedAssert = await client.assertWith(
      {
        challengeToken: tampered,
        response: await passkey.assert(challenge.body.options),
      },
      web.accessToken
    )
    expect(tamperedAssert.status).toBe(403)
    expect(tamperedAssert.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })

    // Malformed keyEpoch values never parse as valid challenge tokens.
    for (const badEpoch of [-1, 1.5, '0' as unknown as number]) {
      const minted = await issueChallengeToken(
        h.env,
        {
          purpose: 'step-up',
          rpId: TEST_RP_ID,
          challenge: b64u(randomBytes(32)),
          accountId: web.accountId,
          sessionId: web.sessionId,
          keyEpoch: badEpoch,
        },
        issuedAt
      )
      expect(await openChallengeToken(h.env, minted.token, issuedAt)).toBeNull()
    }
  })

  it('refuses a pre-rekey step-up challenge submitted after rekey on the same session without mutating freshness', async () => {
    const { web: initialWeb, passkey } = await setupWebAccount({
      synced: false,
    })
    const { web, stepUpAt: preRekeyStepUpAt } = await prepareWebForRekey(
      initialWeb,
      passkey
    )

    // Issue and sign a second step-up challenge BEFORE the rekey (keyEpoch 0).
    advance(SECOND)
    const preRekeyChallenge = await client.challenge(
      { purpose: 'step-up' },
      web.accessToken
    )
    expect(preRekeyChallenge.status).toBe(200)
    const preClaims = await openChallengeToken(
      h.env,
      preRekeyChallenge.body.challengeToken
    )
    expect(preClaims?.keyEpoch).toBe(0)
    const preSignedResponse = await passkey.assert(
      preRekeyChallenge.body.options
    )

    // Rekey on the SAME web session (epoch 0 -> 1).
    advance(SECOND)
    const rekeyAt = Date.now()
    const { response: rekeyRes, caller: postRekeyWeb } = await rekeyFromCaller(
      web,
      0
    )
    expect(rekeyRes.status).toBe(200)
    expect(rekeyRes.body.keyEpoch).toBe(1)

    const sessionBeforeRefusal = sessionSnapshot(web.sessionId)
    const passkeyBeforeRefusal = passkeySnapshot(passkey.credentialId)
    expect(sessionBeforeRefusal).toMatchObject({
      key_epoch: 1,
      step_up_at: preRekeyStepUpAt,
      step_up_credential_id: passkey.credentialId,
    })

    // Advance past rekeyAt (still well inside the challenge's 5-minute TTL).
    advance(2 * SECOND)
    const postRekeyAuth: AccountAuth = {
      accountId: web.accountId,
      sessionId: web.sessionId,
      platform: 'web',
      keyEpoch: 1,
    }
    // Baseline: before any post-rekey step-up, #1679 freshness is false.
    expect(await checkFreshEnrollment(postRekeyAuth, 'before-replay')).toBe(
      false
    )

    // Attempt 1: redeem pre-rekey challenge using the old epoch-0 access token.
    const withOldToken = await client.assertWith(
      {
        challengeToken: preRekeyChallenge.body.challengeToken,
        response: preSignedResponse,
      },
      web.accessToken
    )
    expect(withOldToken.status).toBe(401)
    expect(withOldToken.body).toMatchObject({
      code: 'unauthorized',
      reason: 'key_changed',
    })

    // Attempt 2: redeem pre-rekey challenge using the SAME session's new epoch-1 token.
    const withNewToken = await client.assertWith(
      {
        challengeToken: preRekeyChallenge.body.challengeToken,
        response: preSignedResponse,
      },
      postRekeyWeb.accessToken
    )
    expect(withNewToken.status).toBe(403)
    expect(withNewToken.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })

    // Neither refusal mutates step_up_at, step_up_credential_id, passkey counter/last_used_at, or used_token_ids.
    expect(sessionSnapshot(web.sessionId)).toEqual(sessionBeforeRefusal)
    expect(passkeySnapshot(passkey.credentialId)).toEqual(passkeyBeforeRefusal)
    expect(
      query('SELECT id FROM used_token_ids WHERE id = ?', preClaims!.id)
    ).toEqual([])

    // GET /sessions stepUpUntil stays at the pre-rekey window.
    const sessionsView = await send(
      'GET',
      '/sessions',
      undefined,
      authorization(postRekeyWeb.accessToken)
    )
    expect(sessionsView.status).toBe(200)
    expect(sessionsView.body.stepUpUntil).toBe(preRekeyStepUpAt + 5 * MINUTE)

    // #1679 final enrollment freshness MUST still be false.
    expect(
      await checkFreshEnrollment(postRekeyAuth, 'after-pre-rekey-refusal')
    ).toBe(false)

    // A valid NEW step-up challenge issued AFTER the rekey (keyEpoch 1) succeeds and restores freshness.
    advance(SECOND)
    const postStepUp = await client.stepUp(postRekeyWeb, passkey)
    expect(postStepUp.assert.status).toBe(200)
    const postStepUpAt = postStepUp.assert.body.stepUpAt as number
    expect(postStepUpAt).toBeGreaterThan(rekeyAt)
    expect(
      (
        await openChallengeToken(
          h.env,
          postStepUp.challenge.body.challengeToken
        )
      )?.keyEpoch
    ).toBe(1)
    expect(sessionSnapshot(web.sessionId)).toMatchObject({
      key_epoch: 1,
      step_up_at: postStepUpAt,
      step_up_credential_id: passkey.credentialId,
    })
    expect(
      await checkFreshEnrollment(postRekeyAuth, 'after-valid-post-rekey-stepup')
    ).toBe(true)

    // Replaying the valid post-rekey challenge fails and does not advance step_up_at.
    advance(SECOND)
    const replayPost = await client.assertWith(
      {
        challengeToken: postStepUp.challenge.body.challengeToken,
        response: postStepUp.response,
      },
      postRekeyWeb.accessToken
    )
    expect(replayPost.status).toBe(403)
    expect(replayPost.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })
    expect(sessionSnapshot(web.sessionId).step_up_at).toBe(postStepUpAt)
  })

  it('refuses a pre-rekey challenge even when issued in the exact same millisecond as the rekey', async () => {
    const { web: initialWeb, passkey } = await setupWebAccount()
    const { web, stepUpAt: initialStepUpAt } = await prepareWebForRekey(
      initialWeb,
      passkey
    )

    // Challenge issued at the exact same timestamp `t` as the rekey.
    const sameMsChallenge = await client.challenge(
      { purpose: 'step-up' },
      web.accessToken
    )
    expect(sameMsChallenge.status).toBe(200)
    const sameMsResponse = await passkey.assert(sameMsChallenge.body.options)
    const { response: rekeyRes, caller: postRekeyWeb } = await rekeyFromCaller(
      web,
      0
    )
    expect(rekeyRes.status).toBe(200)

    advance(1)
    const refused = await client.assertWith(
      {
        challengeToken: sameMsChallenge.body.challengeToken,
        response: sameMsResponse,
      },
      postRekeyWeb.accessToken
    )
    expect(refused.status).toBe(403)
    expect(refused.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })
    expect(sessionSnapshot(web.sessionId).step_up_at).toBe(initialStepUpAt)
    expect(
      await checkFreshEnrollment(
        {
          accountId: web.accountId,
          sessionId: web.sessionId,
          platform: 'web',
          keyEpoch: 1,
        },
        'same-ms-rekey-refused'
      )
    ).toBe(false)
  })

  it('refuses pre-rekey step-up when a concurrent rekey commits right before the D1 batch (deterministic race)', async () => {
    const { web: initialWeb, passkey } = await setupWebAccount({
      synced: false,
    })
    const { web, stepUpAt: preRekeyStepUpAt } = await prepareWebForRekey(
      initialWeb,
      passkey
    )

    advance(SECOND)
    const preChallenge = await client.challenge(
      { purpose: 'step-up' },
      web.accessToken
    )
    expect(preChallenge.status).toBe(200)
    const preClaims = await openChallengeToken(
      h.env,
      preChallenge.body.challengeToken
    )
    const preResponse = await passkey.assert(preChallenge.body.options)

    // Interleave a real POST /account/rekey right before handleAssert runs its D1 batch.
    // All pre-batch reads (auth, used_token_ids, passkey, account.keyEpoch=0, WebAuthn verify)
    // succeed at epoch 0, then the rekey commits epoch 0 -> 1 before stepUpUpdate executes.
    const d1 = h.env.ACCOUNTS_DB!
    const originalBatch = d1.batch.bind(d1)
    let raceTriggered = false
    let rekeyOutcome: Awaited<ReturnType<typeof rekeyFromCaller>> | null = null
    d1.batch = (async (statements: D1PreparedStatement[]) => {
      if (!raceTriggered) {
        raceTriggered = true
        d1.batch = originalBatch
        advance(SECOND)
        rekeyOutcome = await rekeyFromCaller(web, 0)
        expect(rekeyOutcome.response.status).toBe(200)
      }
      return originalBatch(statements)
    }) as typeof d1.batch

    const passkeyBefore = passkeySnapshot(passkey.credentialId)
    const racedAssert = await client.assertWith(
      {
        challengeToken: preChallenge.body.challengeToken,
        response: preResponse,
      },
      web.accessToken
    )

    expect(raceTriggered).toBe(true)
    expect(racedAssert.status).toBe(403)
    expect(racedAssert.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })

    // Zero-change atomic batch: neither session freshness, passkey metadata, nor used_token_ids mutated.
    expect(sessionSnapshot(web.sessionId)).toMatchObject({
      key_epoch: 1,
      step_up_at: preRekeyStepUpAt,
      step_up_credential_id: passkey.credentialId,
    })
    expect(passkeySnapshot(passkey.credentialId)).toEqual(passkeyBefore)
    expect(
      query('SELECT id FROM used_token_ids WHERE id = ?', preClaims!.id)
    ).toEqual([])

    const postRekeyAuth: AccountAuth = {
      accountId: web.accountId,
      sessionId: web.sessionId,
      platform: 'web',
      keyEpoch: 1,
    }
    expect(await checkFreshEnrollment(postRekeyAuth, 'after-rekey-race')).toBe(
      false
    )

    // Subsequent step-up issued after the raced rekey succeeds cleanly.
    advance(SECOND)
    const validLater = await client.stepUp(rekeyOutcome!.caller, passkey)
    expect(validLater.assert.status).toBe(200)
    expect(
      await checkFreshEnrollment(postRekeyAuth, 'after-race-valid-stepup')
    ).toBe(true)
  })

  it('checks zero-change outcomes when session revocation, expiry, credential removal, or PQ floor commit races the D1 batch', async () => {
    // 1. Concurrent session revocation right before D1 batch -> 401 unauthorized (reason: revoked).
    {
      const { phoneSession, web, passkey } = await setupWebAccount({
        synced: false,
      })
      const initialStepUp = sessionSnapshot(web.sessionId).step_up_at
      advance(SECOND)
      const challenge = await client.challenge(
        { purpose: 'step-up' },
        web.accessToken
      )
      const response = await passkey.assert(challenge.body.options)
      const d1 = h.env.ACCOUNTS_DB!
      const originalBatch = d1.batch.bind(d1)
      let triggered = false
      d1.batch = (async (statements: D1PreparedStatement[]) => {
        if (!triggered) {
          triggered = true
          d1.batch = originalBatch
          const revoked = await send(
            'POST',
            '/sessions/revoke',
            { sessionId: web.sessionId },
            authorization(phoneSession.accessToken)
          )
          expect(revoked.status).toBe(200)
        }
        return originalBatch(statements)
      }) as typeof d1.batch

      const passkeyBefore = passkeySnapshot(passkey.credentialId)
      const raced = await client.assertWith(
        { challengeToken: challenge.body.challengeToken, response },
        web.accessToken
      )
      expect(triggered).toBe(true)
      expect(raced.status).toBe(401)
      expect(raced.body).toMatchObject({
        code: 'unauthorized',
        reason: 'revoked',
      })
      expect(sessionSnapshot(web.sessionId).step_up_at).toBe(initialStepUp)
      expect(passkeySnapshot(passkey.credentialId)).toEqual(passkeyBefore)
    }

    // 2. Concurrent passkey removal right before D1 batch -> 403 passkey_failed (reason: unknown_credential).
    {
      const { phoneSession, web, passkey } = await setupWebAccount()
      const initialStepUp = sessionSnapshot(web.sessionId).step_up_at
      advance(SECOND)
      const challenge = await client.challenge(
        { purpose: 'step-up' },
        web.accessToken
      )
      const response = await passkey.assert(challenge.body.options)
      const d1 = h.env.ACCOUNTS_DB!
      const originalBatch = d1.batch.bind(d1)
      let triggered = false
      d1.batch = (async (statements: D1PreparedStatement[]) => {
        if (!triggered) {
          triggered = true
          d1.batch = originalBatch
          expect((await client.remove(phoneSession, passkey.credentialId)).status).toBe(200)
        }
        return originalBatch(statements)
      }) as typeof d1.batch

      const raced = await client.assertWith(
        { challengeToken: challenge.body.challengeToken, response },
        web.accessToken
      )
      expect(triggered).toBe(true)
      expect(raced.status).toBe(403)
      expect(raced.body).toMatchObject({
        code: 'passkey_failed',
        reason: 'unknown_credential',
      })
      expect(sessionSnapshot(web.sessionId).step_up_at).toBe(initialStepUp)
    }

    // 3. Concurrent session expiration right before D1 batch -> 401 unauthorized (reason: expired).
    {
      const { web, passkey } = await setupWebAccount()
      const initialStepUp = sessionSnapshot(web.sessionId).step_up_at
      advance(SECOND)
      const challenge = await client.challenge(
        { purpose: 'step-up' },
        web.accessToken
      )
      const response = await passkey.assert(challenge.body.options)
      const d1 = h.env.ACCOUNTS_DB!
      const originalBatch = d1.batch.bind(d1)
      let triggered = false
      d1.batch = (async (statements: D1PreparedStatement[]) => {
        if (!triggered) {
          triggered = true
          d1.batch = originalBatch
          h.accountsDb!.db
            .prepare('UPDATE account_sessions SET expires_at = ? WHERE id = ?')
            .run(Date.now(), web.sessionId)
        }
        return originalBatch(statements)
      }) as typeof d1.batch

      const raced = await client.assertWith(
        { challengeToken: challenge.body.challengeToken, response },
        web.accessToken
      )
      expect(triggered).toBe(true)
      expect(raced.status).toBe(401)
      expect(raced.body).toMatchObject({
        code: 'unauthorized',
        reason: 'expired',
      })
      expect(sessionSnapshot(web.sessionId).step_up_at).toBe(initialStepUp)
    }

    // 4. Concurrent PQ proof floor commit (`account_proofs.minimum_version = 2`) right before D1 batch -> 426 upgrade_required.
    {
      const { web, passkey } = await setupWebAccount()
      const drain = reserveProof(h, web.accountId)
      const initialStepUp = sessionSnapshot(web.sessionId).step_up_at
      advance(SECOND)
      const challenge = await client.challenge(
        { purpose: 'step-up' },
        web.accessToken
      )
      const response = await passkey.assert(challenge.body.options)
      const d1 = h.env.ACCOUNTS_DB!
      const originalBatch = d1.batch.bind(d1)
      let triggered = false
      d1.batch = (async (statements: D1PreparedStatement[]) => {
        if (!triggered) {
          triggered = true
          d1.batch = originalBatch
          drain()
          h.accountsDb!.db
            .prepare(
              'INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at) VALUES (?, 2, ?, 1, 0, ?)'
            )
            .run(web.accountId, b64u(randomBytes(64)), Date.now())
        }
        return originalBatch(statements)
      }) as typeof d1.batch

      const raced = await client.assertWith(
        { challengeToken: challenge.body.challengeToken, response },
        web.accessToken
      )
      expect(triggered).toBe(true)
      expect(raced.status).toBe(426)
      expect(raced.body.code).toBe('upgrade_required')
      expect(sessionSnapshot(web.sessionId).step_up_at).toBe(initialStepUp)
    }
  })

  it('enforces same-account session binding without mutating either session on refusal', async () => {
    const { phoneSession, passkey, web: webA } = await setupWebAccount()
    advance(SECOND)
    const webB = await openWebSession(phoneSession.key, passkey)

    const webABefore = sessionSnapshot(webA.sessionId)
    const webBBefore = sessionSnapshot(webB.sessionId)
    const passkeyBefore = passkeySnapshot(passkey.credentialId)

    advance(SECOND)
    const challengeA = await client.challenge(
      { purpose: 'step-up' },
      webA.accessToken
    )
    expect(challengeA.status).toBe(200)
    const responseA = await passkey.assert(challengeA.body.options)

    // Another web session on the SAME account cannot redeem webA's step-up challenge.
    const crossWeb = await client.assertWith(
      { challengeToken: challengeA.body.challengeToken, response: responseA },
      webB.accessToken
    )
    expect(crossWeb.status).toBe(403)
    expect(crossWeb.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })

    // A phone session on the SAME account cannot redeem webA's step-up challenge either.
    const crossPhone = await client.assertWith(
      { challengeToken: challengeA.body.challengeToken, response: responseA },
      phoneSession.accessToken
    )
    expect(crossPhone.status).toBe(403)
    expect(crossPhone.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })

    // Neither webA nor webB had step_up_at mutated, and neither passes post-open freshness.
    expect(sessionSnapshot(webA.sessionId)).toEqual(webABefore)
    expect(sessionSnapshot(webB.sessionId)).toEqual(webBBefore)
    expect(passkeySnapshot(passkey.credentialId)).toEqual(passkeyBefore)
    expect(
      await checkFreshEnrollment(
        {
          accountId: webB.accountId,
          sessionId: webB.sessionId,
          platform: 'web',
          keyEpoch: 0,
        },
        'cross-session-refused'
      )
    ).toBe(false)

    // webA itself can still redeem its own challenge cleanly without touching webB.
    const validA = await client.assertWith(
      { challengeToken: challengeA.body.challengeToken, response: responseA },
      webA.accessToken
    )
    expect(validA.status).toBe(200)
    expect(sessionSnapshot(webA.sessionId).step_up_at).toBe(Date.now())
    expect(sessionSnapshot(webB.sessionId)).toEqual(webBBefore)
  })

  it('conservatively rejects pre-change in-flight step-up tokens minted without keyEpoch using existing challenge retry semantics', async () => {
    const { web, passkey } = await setupWebAccount({ synced: false })
    const initialSnapshot = sessionSnapshot(web.sessionId)
    const passkeyBefore = passkeySnapshot(passkey.credentialId)

    advance(SECOND)
    const legacyChallenge = await issueChallengeToken(h.env, {
      purpose: 'step-up',
      rpId: TEST_RP_ID,
      challenge: b64u(randomBytes(32)),
      sessionId: web.sessionId,
      accountId: web.accountId,
      // Intentionally omitted: models a pre-rollout in-flight step-up token.
    })
    const opened = await openChallengeToken(h.env, legacyChallenge.token)
    expect(opened?.keyEpoch).toBeUndefined()
    const response = await passkey.assert({
      challenge: legacyChallenge.claims.challenge,
      rpId: TEST_RP_ID,
    })

    // Without auth, still 401 unauthorized (preserves auth check ordering).
    const unauth = await client.assertWith({
      challengeToken: legacyChallenge.token,
      response,
    })
    expect(unauth.status).toBe(401)

    // With valid live session auth, fails closed with 403 passkey_failed (reason: challenge).
    const refused = await client.assertWith(
      { challengeToken: legacyChallenge.token, response },
      web.accessToken
    )
    expect(refused.status).toBe(403)
    expect(refused.body).toMatchObject({
      code: 'passkey_failed',
      reason: 'challenge',
    })

    // No mutation of session freshness, passkey metadata, or used_token_ids.
    expect(sessionSnapshot(web.sessionId)).toEqual(initialSnapshot)
    expect(passkeySnapshot(passkey.credentialId)).toEqual(passkeyBefore)
    expect(
      query(
        'SELECT id FROM used_token_ids WHERE id = ?',
        legacyChallenge.claims.id
      )
    ).toEqual([])
    expect(
      await checkFreshEnrollment(
        {
          accountId: web.accountId,
          sessionId: web.sessionId,
          platform: 'web',
          keyEpoch: 0,
        },
        'legacy-token-refused'
      )
    ).toBe(false)

    // Retrying with a freshly issued challenge succeeds immediately.
    advance(SECOND)
    const retry = await client.stepUp(web, passkey)
    expect(retry.assert.status).toBe(200)
    expect(
      await checkFreshEnrollment(
        {
          accountId: web.accountId,
          sessionId: web.sessionId,
          platform: 'web',
          keyEpoch: 0,
        },
        'retry-fresh-challenge'
      )
    ).toBe(true)
  })

  it('preserves ordinary v1 clients across sign-in, tickets, registration, step-up, and rekey', async () => {
    const { phoneSession, passkey, web } = await setupWebAccount()

    // Android sign-in (no ticket) and web sign-in (ticket) keep their exact wire contracts.
    const androidSignIn = await client.signIn(passkey, {
      ceremony: { origin: TEST_ANDROID_ORIGIN },
    })
    expect(androidSignIn.assert.status).toBe(200)
    expect(androidSignIn.assert.body.ticket).toBeUndefined()

    const webSignIn = await client.signIn(passkey)
    expect(webSignIn.assert.status).toBe(200)
    expect(webSignIn.assert.body.ticket).toEqual(expect.any(String))

    // Ordinary v1 web client expires its opening step-up window, steps up, and runs sensitive ops.
    advance(5 * MINUTE + 1)
    const needStepUp = await send(
      'POST',
      '/backup/delete',
      await signedEnvelope('backup/delete', web.key),
      authorization(web.accessToken)
    )
    expect(needStepUp.status).toBe(403)
    expect(needStepUp.body.code).toBe('step_up_required')

    const stepped = await client.stepUp(web, passkey)
    expect(stepped.assert.status).toBe(200)
    expect(stepped.assert.body).toEqual({
      ok: true,
      credentialId: passkey.credentialId,
      stepUpAt: Date.now(),
    })

    const deleted = await send(
      'POST',
      '/backup/delete',
      await signedEnvelope('backup/delete', web.key),
      authorization(web.accessToken)
    )
    expect(deleted.status).toBe(200)

    // Passkey registration flow on web after step-up works unchanged.
    const second = await client.register(web)
    expect(second.added.status).toBe(200)

    // Phone step-up (used by phone rekey wrap) also works unchanged.
    const phoneStepUp = await client.stepUp(phoneSession, passkey)
    expect(phoneStepUp.assert.status).toBe(200)

    // Challenge issuance refuses a stale access token after rekey with 401 key_changed.
    const { response: rekeyRes } = await rekeyFromCaller(phoneSession, 0)
    expect(rekeyRes.status).toBe(200)
    const staleChallenge = await client.challenge(
      { purpose: 'step-up' },
      phoneSession.accessToken
    )
    expect(staleChallenge.status).toBe(401)
    expect(staleChallenge.body).toMatchObject({
      code: 'unauthorized',
      reason: 'key_changed',
    })
  })

  it('rejects direct stepUpUpdate calls atomically when generation, session liveness, or credential ownership no longer hold', async () => {
    const { web, passkey } = await setupWebAccount()
    const other = await setupWebAccount()
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const initialStepUp = sessionSnapshot(web.sessionId).step_up_at

    // Wrong keyEpoch fails closed with 0 rows updated.
    const wrongEpoch = await stepUpUpdate(
      db,
      {
        accountId: web.accountId,
        sessionId: web.sessionId,
        credentialId: passkey.credentialId,
        keyEpoch: 1,
      },
      Date.now() + SECOND
    )
    expect(changes(wrongEpoch)).toBe(0)

    // Another account's credential fails closed with 0 rows updated.
    const wrongCred = await stepUpUpdate(
      db,
      {
        accountId: web.accountId,
        sessionId: web.sessionId,
        credentialId: other.passkey.credentialId,
        keyEpoch: 0,
      },
      Date.now() + SECOND
    )
    expect(changes(wrongCred)).toBe(0)

    // Negative / non-integer keyEpoch fails closed with 0 rows updated.
    const badEpoch = await stepUpUpdate(
      db,
      {
        accountId: web.accountId,
        sessionId: web.sessionId,
        credentialId: passkey.credentialId,
        keyEpoch: -1,
      },
      Date.now() + SECOND
    )
    expect(changes(badEpoch)).toBe(0)
    expect(sessionSnapshot(web.sessionId).step_up_at).toBe(initialStepUp)

    // Matching generation, live session, and live credential updates 1 row.
    const validAt = Date.now() + 2 * SECOND
    const valid = await stepUpUpdate(
      db,
      {
        accountId: web.accountId,
        sessionId: web.sessionId,
        credentialId: passkey.credentialId,
        keyEpoch: 0,
      },
      validAt
    )
    expect(changes(valid)).toBe(1)
    expect(sessionSnapshot(web.sessionId).step_up_at).toBe(validAt)
  })
})
