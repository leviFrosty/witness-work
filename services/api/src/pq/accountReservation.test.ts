import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
import {
  ACCOUNT_LIMITS,
  accountSignedMessage,
  rekeyNewKeyMessage,
} from '../accounts/contracts'
import { createAccountsRoutes } from '../accounts/route'
import { accountProofs, type SessionPlatform } from '../accounts/schema'
import { createSession, revokeSession } from '../accounts/sessionStore'
import { accountsDb, setAccountStatus } from '../accounts/store'
import {
  ACCESS_TOKEN_SECONDS,
  IAT_SKEW_SECONDS,
  accessTokenKeys,
  verifyAccessToken,
} from '../accounts/tokens'
import {
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  acknowledgeIncident,
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  continuityDb,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  pauseRollout,
  recordConfirmedIncident,
  recordRemediation,
  stageMigrationStart,
  type ContinuityPlatform,
  type StageMigrationStartResult,
} from '../continuity/index'
import {
  bearer,
  openTestSession,
  postJson,
  requestJson,
  type TestSession,
} from '../test/accounts'
import { createHarness, type Harness } from '../test/buddies'
import { SigningKey, b64u, randomBytes, randomId } from '../test/buddiesClient'
import { failQueries } from '../test/memoryD1'
import { recordSentryEvents } from '../test/sentry'
import {
  ACCOUNT_ENROLLMENT_ATTEMPT_TIMEOUT_MS,
  ACCOUNT_PROOF_DRAIN_SECONDS,
  reserveAccountProofGuard,
  stageAccountEnrollmentAttempt,
  type ReserveAccountProofGuardInput,
  type StageAccountEnrollmentAttemptInput,
} from './accountReservation'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: DurableObjectState,
      public env: unknown
    ) {}
  },
}))

const app = createAccountsRoutes() as never
const V2 = CONTINUITY_MIGRATION_VERSION
const DEFAULT_BUILD = '1.50.0+1'
const ONE_HOUR_MS = 60 * 60 * 1_000

let h: Harness
let dbClockSeconds: number

const nowMs = () => dbClockSeconds * 1_000

const setDbClock = (seconds: number) => {
  dbClockSeconds = seconds
  h.accountsDb!.db.function('unixepoch', () => dbClockSeconds)
}

const advanceDbClock = (deltaSeconds: number) => {
  dbClockSeconds += deltaSeconds
  return dbClockSeconds
}

const guardRows = () =>
  h.accountsDb!.db
    .prepare(
      'SELECT account_id, reserved_at FROM account_proof_guards ORDER BY account_id'
    )
    .all() as Array<{ account_id: string; reserved_at: number }>

const proofRows = () =>
  h.accountsDb!.db
    .prepare('SELECT account_id, minimum_version FROM account_proofs')
    .all() as Array<{ account_id: string; minimum_version: number }>

const authFromAccessToken = async (
  accessToken: string,
  atMs: number = nowMs()
): Promise<AccountAuth> => {
  const keys = (await accessTokenKeys(h.env))!
  const claims = await verifyAccessToken(keys, accessToken, atMs)
  if (!claims) throw new Error('expected valid access token in test')
  return {
    accountId: claims.accountId,
    sessionId: claims.sessionId,
    platform: claims.platform,
    keyEpoch: claims.keyEpoch,
    ...(claims.proofGuard && { proofGuard: true as const }),
    ...(claims.proofVersion === 2 && { proofVersion: 2 as const }),
    ...(claims.capabilities ? { capabilities: claims.capabilities } : {}),
  }
}

interface StagedEnrollment {
  session: TestSession
  auth: AccountAuth
  attempt: Extract<StageMigrationStartResult, { ok: true }>
  cohortId: string
  appBuild: string
}

const setupActiveCanaryEnrollment = async (options?: {
  cohortId?: string
  appBuild?: string
  platform?: ContinuityPlatform
  attemptTimeoutMs?: number
  extraAccounts?: Array<{
    accountId: string
    priorData: boolean
    isCanary: boolean
    platform: ContinuityPlatform
    appBuild: string
  }>
}): Promise<StagedEnrollment> => {
  const cohortId = options?.cohortId ?? 'canary-1'
  const appBuild = options?.appBuild ?? DEFAULT_BUILD
  const platform = options?.platform ?? 'dev'
  const session = await openTestSession(app, h.env)
  const auth = await authFromAccessToken(session.accessToken, Date.now())
  const contDb = continuityDb(h.env.ACCOUNTS_DB!)
  const extra = options?.extraAccounts ?? []
  const allMembers = [
    {
      accountId: session.accountId,
      priorData: true,
      isCanary: true,
      platform,
      appBuild,
    },
    ...extra,
  ]

  const frozenPop = await freezeMigrationPopulation(contDb, {
    eligibleWithDataPopulation: Math.max(
      10,
      allMembers.filter((m) => m.priorData).length
    ),
    eligibleNoDataPopulation: Math.max(
      5,
      allMembers.filter((m) => !m.priorData).length
    ),
    confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
    now: nowMs(),
  })
  expect(frozenPop.ok).toBe(true)

  const created = await createDraftCohort(contDb, {
    cohortId,
    plannedMemberCount: allMembers.length,
    now: nowMs(),
  })
  expect(created.ok).toBe(true)

  const added = await addDraftCohortMembers(contDb, {
    cohortId,
    members: allMembers,
    now: nowMs(),
  })
  expect(added.ok).toBe(true)

  const frozen = await freezeCohort(contDb, { cohortId, now: nowMs() })
  expect(frozen.ok).toBe(true)

  const expanded = await expandRolloutToCohort(contDb, {
    cohortId,
    expectedStateVersion: 1,
    confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
    now: nowMs(),
  })
  expect(expanded.ok).toBe(true)

  const staged =
    options?.attemptTimeoutMs === undefined
      ? await stageAccountEnrollmentAttempt(h.env, {
          auth,
          idempotencyKey: `stage-${cohortId}-1`,
          deviceMode: 'returning_device',
          appBuild,
          now: nowMs(),
        })
      : await stageMigrationStart(h.env, {
          migrationVersion: V2,
          accountId: session.accountId,
          idempotencyKey: `stage-${cohortId}-1`,
          deviceMode: 'returning_device',
          targetKeyEpoch: 0,
          platform,
          appBuild,
          attemptTimeoutMs: options.attemptTimeoutMs,
          now: nowMs(),
        })
  expect(staged.ok).toBe(true)
  if (!staged.ok) throw new Error(`staging failed: ${staged.code}`)

  return { session, auth, attempt: staged, cohortId, appBuild }
}

const commitProofDirectly = (accountId: string, keyEpoch = 0) =>
  accountsDb(h.env.ACCOUNTS_DB!)
    .insert(accountProofs)
    .values({
      accountId,
      minimumVersion: 2,
      publicKey: `test-pq-pub-${accountId}`,
      generation: 1,
      keyEpoch,
      committedAt: new Date(nowMs()),
    })
    .run()

beforeEach(async () => {
  h = await createHarness()
  setDbClock(Math.floor(Date.now() / 1_000))
})

describe('reserveAccountProofGuard', () => {
  it('fails closed by default when DB is absent, rollout is disabled/unfrozen, or account is unassigned', async () => {
    const session = await openTestSession(app, h.env)
    const auth = await authFromAccessToken(session.accessToken, Date.now())
    const dummyAttemptId = 'attempt_1234567890abcd'
    const dummyChallenge = 'challenge_1234567890abcdef123456'

    expect(
      await reserveAccountProofGuard(
        {},
        {
          auth,
          appBuild: DEFAULT_BUILD,
          attemptId: dummyAttemptId,
          challenge: dummyChallenge,
          now: nowMs(),
        }
      )
    ).toEqual({ ok: false, code: 'db_unavailable' })

    // Default off: no rollout row exists yet.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild: DEFAULT_BUILD,
        attemptId: dummyAttemptId,
        challenge: dummyChallenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'rollout_disabled' })
    expect(guardRows()).toEqual([])
    expect(proofRows()).toEqual([])

    // Rollout exists as disabled with draft/frozen cohort -> still refused, 0 writes.
    const contDb = continuityDb(h.env.ACCOUNTS_DB!)
    await createDraftCohort(contDb, {
      cohortId: 'draft-1',
      plannedMemberCount: 1,
      now: nowMs(),
    })
    await addDraftCohortMembers(contDb, {
      cohortId: 'draft-1',
      members: [
        {
          accountId: session.accountId,
          priorData: true,
          isCanary: true,
          platform: 'dev',
          appBuild: DEFAULT_BUILD,
        },
      ],
      now: nowMs(),
    })
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild: DEFAULT_BUILD,
        attemptId: dummyAttemptId,
        challenge: dummyChallenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'rollout_disabled' })
    expect(guardRows()).toEqual([])

    // Active rollout for another account -> draft-cohort account gets cohort_not_active
    // and truly unassigned account gets not_assigned; both write 0 rows.
    const enrolled = await setupActiveCanaryEnrollment({
      cohortId: 'canary-active',
    })
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild: DEFAULT_BUILD,
        attemptId: enrolled.attempt.attemptId,
        challenge: enrolled.attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'cohort_not_active' })

    const unassigned = await openTestSession(app, h.env)
    const unassignedAuth = await authFromAccessToken(
      unassigned.accessToken,
      Date.now()
    )
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: unassignedAuth,
        appBuild: DEFAULT_BUILD,
        attemptId: enrolled.attempt.attemptId,
        challenge: enrolled.attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'not_assigned' })
    expect(guardRows()).toEqual([])
    expect(proofRows()).toEqual([])
  })

  it('reserves via continuity staging, keeps reserved_at immutable on double retry, enforces 1020 vs 1021 DB clock boundary, and preserves v1 support', async () => {
    expect(ACCOUNT_PROOF_DRAIN_SECONDS).toBe(
      ACCESS_TOKEN_SECONDS + 2 * IAT_SKEW_SECONDS
    )
    expect(ACCOUNT_PROOF_DRAIN_SECONDS).toBe(1020)

    const { session, auth, attempt, appBuild } =
      await setupActiveCanaryEnrollment()
    const t0 = dbClockSeconds

    expect(attempt.deadlineAt - nowMs()).toBe((1021 + 900) * 1_000)

    // First reservation creates the immutable guard row at DB clock `t0`.
    const first = await reserveAccountProofGuard(h.env, {
      auth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(first).toEqual({
      ok: true,
      status: 'draining',
      created: true,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 1021,
      dbNowSeconds: t0,
      drainSeconds: 1020,
    })
    expect(guardRows()).toEqual([
      { account_id: session.accountId, reserved_at: t0 },
    ])
    // Reservation alone must NEVER commit or write `account_proofs`.
    expect(proofRows()).toEqual([])

    // Existing v1 support and account id remain intact; refreshed v1 bearers
    // now carry `pg: true` (`proofGuard: true`) and continue working during drain.
    const accountInfo = await requestJson(
      app,
      h.env,
      'GET',
      '/account',
      undefined,
      bearer(session.accessToken)
    )
    expect(accountInfo.status).toBe(200)
    expect(accountInfo.body).toMatchObject({
      ok: true,
      accountId: session.accountId,
      accountPub: session.key.publicKey,
    })
    const refreshed = await postJson(app, h.env, '/sessions/refresh', {
      refreshToken: session.refreshToken,
    })
    expect(refreshed.status).toBe(200)
    const guardedToken = (refreshed.body as { accessToken: string }).accessToken
    const guardedAuth = await authFromAccessToken(guardedToken, Date.now())
    expect(guardedAuth.proofGuard).toBe(true)
    expect(
      (
        await postJson(
          app,
          h.env,
          '/backup/list',
          {},
          bearer(guardedToken)
        )
      ).status
    ).toBe(200)

    // Double retry: never restarts `reserved_at` (no INSERT OR REPLACE),
    // reports decreasing DB-clock retry delay, and accepts guarded v1 auth.
    advanceDbClock(120)
    const retry1 = await reserveAccountProofGuard(h.env, {
      auth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(retry1).toEqual({
      ok: true,
      status: 'draining',
      created: false,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 901,
      dbNowSeconds: t0 + 120,
      drainSeconds: 1020,
    })

    advanceDbClock(400)
    const retry2 = await reserveAccountProofGuard(h.env, {
      auth: guardedAuth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(retry2).toEqual({
      ok: true,
      status: 'draining',
      created: false,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 501,
      dbNowSeconds: t0 + 520,
      drainSeconds: 1020,
    })
    expect(guardRows()).toEqual([
      { account_id: session.accountId, reserved_at: t0 },
    ])

    // Exact equality boundary at +1020s: still draining with 1s remaining, and
    // migration 0012's trigger still rejects any commit (`reserved_at + 1020 < unixepoch()`).
    advanceDbClock(500)
    expect(dbClockSeconds).toBe(t0 + 1020)
    const at1020 = await reserveAccountProofGuard(h.env, {
      auth: guardedAuth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(at1020).toEqual({
      ok: true,
      status: 'draining',
      created: false,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 1,
      dbNowSeconds: t0 + 1020,
      drainSeconds: 1020,
    })
    const commitAt1020 = await commitProofDirectly(session.accountId).then(
      () => null,
      (error: unknown) => error as { cause?: { message?: string } }
    )
    expect(commitAt1020?.cause?.message).toMatch(/proof reservation not ready/)

    // +1021s: drain complete, status becomes `ready` with `retryAfterSeconds: 0`.
    advanceDbClock(1)
    expect(dbClockSeconds).toBe(t0 + 1021)
    const at1021 = await reserveAccountProofGuard(h.env, {
      auth: guardedAuth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(at1021).toEqual({
      ok: true,
      status: 'ready',
      created: false,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 0,
      dbNowSeconds: t0 + 1021,
      drainSeconds: 1020,
    })
    expect(attempt.deadlineAt - nowMs()).toBe(900_000)
    const duplicate = await stageAccountEnrollmentAttempt(h.env, {
      auth: guardedAuth,
      idempotencyKey: `stage-${attempt.cohortId}-1`,
      deviceMode: 'returning_device',
      appBuild,
      now: nowMs(),
    })
    expect(duplicate).toMatchObject({
      ok: true,
      deduplicated: true,
      attemptId: attempt.attemptId,
      deadlineAt: attempt.deadlineAt,
    })
    // Still no `account_proofs` write from reservation itself.
    expect(proofRows()).toEqual([])

    // Migration 0012 trigger now allows a future coordinator commit at +1021s,
    // and once committed, retrying reservation fails closed (`already_committed`).
    await commitProofDirectly(session.accountId)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: guardedAuth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'already_committed' })
  })

  it('refuses concurrent pause atomically with zero writes, and re-enforces pause on duplicate retry', async () => {
    const { session, auth, attempt, cohortId, appBuild } =
      await setupActiveCanaryEnrollment()
    const contDb = continuityDb(h.env.ACCOUNTS_DB!)

    // Simulate a pause landing AFTER attempt lookup and right BEFORE the atomic batch.
    const d1 = h.env.ACCOUNTS_DB!
    const realBatch = d1.batch.bind(d1)
    const spy = vi
      .spyOn(d1, 'batch')
      .mockImplementationOnce(async (statements) => {
        const paused = await pauseRollout(contDb, {
          expectedStateVersion: 2,
          reason: 'operator_hold',
          now: nowMs(),
        })
        expect(paused.ok).toBe(true)
        return realBatch(statements)
      })

    const raced = await reserveAccountProofGuard(h.env, {
      auth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    spy.mockRestore()
    expect(raced).toEqual({ ok: false, code: 'rollout_paused' })
    expect(guardRows()).toEqual([])

    // Fresh harness: reserve first, then pause rollout -> duplicate retry MUST
    // still fail closed even after +1021s and must not modify `reserved_at`.
    h = await createHarness()
    setDbClock(Math.floor(Date.now() / 1_000))
    const enrolled2 = await setupActiveCanaryEnrollment({ cohortId })
    const t0 = dbClockSeconds
    const initial = await reserveAccountProofGuard(h.env, {
      auth: enrolled2.auth,
      appBuild: enrolled2.appBuild,
      attemptId: enrolled2.attempt.attemptId,
      challenge: enrolled2.attempt.challenge,
      now: nowMs(),
    })
    expect(initial).toMatchObject({ ok: true, created: true, reservedAt: t0 })

    const contDb2 = continuityDb(h.env.ACCOUNTS_DB!)
    const incident = await recordConfirmedIncident(h.env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'probe_checksum_bad',
      dedupKey: 'inc-pause-1',
      accountId: enrolled2.session.accountId,
      attemptId: enrolled2.attempt.attemptId,
      cohortId,
      platform: 'dev',
      appBuild: enrolled2.appBuild,
      hadPriorData: true,
      now: nowMs() + 1_000,
      alertSink: () => {},
    })
    expect(incident.ok).toBe(true)

    // Even after the drain period elapses, duplicate retry is refused while paused.
    advanceDbClock(1025)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: enrolled2.auth,
        appBuild: enrolled2.appBuild,
        attemptId: enrolled2.attempt.attemptId,
        challenge: enrolled2.attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'rollout_paused' })
    expect(guardRows()).toEqual([
      { account_id: enrolled2.session.accountId, reserved_at: t0 },
    ])

    // Recovery attempt opened during a remediated pause also cannot reserve while paused.
    if (incident.ok) {
      await acknowledgeIncident(contDb2, {
        incidentNumber: incident.incidentNumber,
        acknowledgedCode: 'ack_test',
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: nowMs(),
      })
      await recordRemediation(contDb2, {
        incidentNumber: incident.incidentNumber,
        remediationCode: 'fix_build',
        fixedAppBuild: '1.51.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: nowMs(),
      })
      const recovery = await beginRecoveryVerificationAttempt(h.env, {
        migrationVersion: V2,
        accountId: enrolled2.session.accountId,
        idempotencyKey: 'rec-paused-1',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        platform: 'dev',
        appBuild: '1.51.0+1',
        attemptTimeoutMs: ONE_HOUR_MS,
        now: nowMs(),
      })
      expect(recovery.ok).toBe(true)
      if (recovery.ok) {
        expect(
          await reserveAccountProofGuard(h.env, {
            auth: enrolled2.auth,
            appBuild: '1.51.0+1',
            attemptId: recovery.attemptId,
            challenge: recovery.challenge,
            now: nowMs(),
          })
        ).toEqual({ ok: false, code: 'rollout_paused' })
      }
    }
    expect(session.accountId).not.toBe(enrolled2.session.accountId)
  })

  it('rejects revoked, expired, rekeyed, suspended, and v2 sessions both before and after reservation', async () => {
    const { session, auth, attempt, appBuild } =
      await setupActiveCanaryEnrollment()
    const db = accountsDb(h.env.ACCOUNTS_DB!)

    // Concurrent revocation right before atomic batch writes nothing.
    const d1 = h.env.ACCOUNTS_DB!
    const realBatch = d1.batch.bind(d1)
    const spy = vi
      .spyOn(d1, 'batch')
      .mockImplementationOnce(async (statements) => {
        await revokeSession(db, {
          accountId: session.accountId,
          bySessionId: session.sessionId,
          sessionId: session.sessionId,
        })
        return realBatch(statements)
      })
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    spy.mockRestore()
    expect(guardRows()).toEqual([])

    // Fresh session on the same account: expired session refused.
    const fresh = await openTestSession(app, h.env, session.key)
    const freshAuth = await authFromAccessToken(fresh.accessToken, Date.now())
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: freshAuth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: fresh.sessionExpiresAt + 1_000,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    expect(guardRows()).toEqual([])

    // Forged v2 token against uncommitted account refused with zero writes.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: { ...freshAuth, proofVersion: 2 },
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    expect(guardRows()).toEqual([])

    // Suspended account refused with zero writes.
    await setAccountStatus(db, session.accountId, 'suspended', 'admin')
    const checkSuspended = (caller: AccountAuth, now = nowMs()) =>
      reserveAccountProofGuard(h.env, {
        auth: caller,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now,
      })
    for (const refusal of [
      await checkSuspended(auth),
      await checkSuspended(freshAuth, fresh.sessionExpiresAt),
      await checkSuspended({ ...freshAuth, proofVersion: 2 }),
      await checkSuspended({ ...freshAuth, platform: 'web' }),
    ]) {
      expect(refusal).toEqual({ ok: false, code: 'unauthorized' })
    }
    expect(await checkSuspended({ ...freshAuth, keyEpoch: 1 })).toEqual({
      ok: false,
      code: 'key_changed',
    })
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: freshAuth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'account_suspended' })
    expect(guardRows()).toEqual([])
    await setAccountStatus(db, session.accountId, 'active', 'appeal')

    // Reserve succeeds while active, then a real account rekey invalidates:
    // - another live session ended with `key_changed` (`unauthorized`)
    // - the rekeying session's pre-rekey epoch-0 token (`key_changed`)
    // - the rekeying session's post-rekey epoch-1 token against the epoch-0 attempt (`epoch_mismatch`)
    const otherSession = await openTestSession(app, h.env, session.key)
    const otherAuth = await authFromAccessToken(
      otherSession.accessToken,
      Date.now()
    )
    const reserved = await reserveAccountProofGuard(h.env, {
      auth: freshAuth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(reserved).toMatchObject({ ok: true, created: true })

    const newKey = await SigningKey.generate()
    const rekeyPayloadBytes = new TextEncoder().encode(
      JSON.stringify({
        accountPub: session.key.publicKey,
        newAccountPub: newKey.publicKey,
        keyEpoch: 0,
        history: b64u(randomBytes(64)),
        ts: Date.now(),
        nonce: randomId(),
      })
    )
    const rekeyRes = await postJson(
      app,
      h.env,
      '/account/rekey',
      {
        payload: b64u(rekeyPayloadBytes),
        signature: b64u(
          await session.key.sign(
            accountSignedMessage('account/rekey', rekeyPayloadBytes)
          )
        ),
        newSignature: b64u(
          await newKey.sign(rekeyNewKeyMessage(rekeyPayloadBytes))
        ),
      },
      bearer(fresh.accessToken)
    )
    expect(rekeyRes.status).toBe(200)
    const rekeyedToken = (rekeyRes.body as { accessToken: string }).accessToken
    const rekeyedAuth = await authFromAccessToken(rekeyedToken, Date.now())
    expect(rekeyedAuth.keyEpoch).toBe(1)

    // Ended sibling session is rejected on duplicate retry.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: otherAuth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Pre-rekey epoch-0 token on the surviving session is rejected (`key_changed`).
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: freshAuth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'key_changed' })

    // Post-rekey epoch-1 token against epoch-0 attempt is rejected (`epoch_mismatch`).
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: rekeyedAuth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'epoch_mismatch' })

    // Committed v2 session is also refused with `already_committed`.
    advanceDbClock(1021)
    await commitProofDirectly(session.accountId, 1)
    const keys = (await accessTokenKeys(h.env))!
    const v2Session = await createSession(db, keys.current, {
      accountId: session.accountId,
      accountPub: newKey.publicKey,
      keyEpoch: 1,
      platform: 'dev',
      method: 'dev',
      device: null,
      verifiedProof: {
        generation: 1,
        publicKey: `test-pq-pub-${session.accountId}`,
      },
    })
    expect(v2Session).not.toBeNull()
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: {
          accountId: session.accountId,
          sessionId: v2Session!.session.id,
          platform: 'dev',
          keyEpoch: 1,
          proofVersion: 2,
        },
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'already_committed' })
  })

  it('rejects stale, wrong, expired, cross-account, platform-mismatched, and replayed attempts and respects build floor', async () => {
    const secondUser = await openTestSession(app, h.env)
    const secondAuth = await authFromAccessToken(
      secondUser.accessToken,
      Date.now()
    )
    const { session, auth, attempt, appBuild } =
      await setupActiveCanaryEnrollment({
        attemptTimeoutMs: 60_000,
        extraAccounts: [
          {
            accountId: secondUser.accountId,
            priorData: true,
            isCanary: true,
            platform: 'dev',
            appBuild: DEFAULT_BUILD,
          },
        ],
      })

    const secondAttempt = await stageMigrationStart(h.env, {
      migrationVersion: V2,
      accountId: secondUser.accountId,
      idempotencyKey: 'stage-second-user-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      platform: 'dev',
      appBuild: DEFAULT_BUILD,
      attemptTimeoutMs: ONE_HOUR_MS,
      now: nowMs(),
    })
    expect(secondAttempt.ok).toBe(true)
    if (!secondAttempt.ok) throw new Error('expected second attempt')

    // Wrong challenge -> invalid_challenge, 0 writes.
    const badChallenge =
      (attempt.challenge[0] === 'A' ? 'B' : 'A') + attempt.challenge.slice(1)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: badChallenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'invalid_challenge' })

    // Cross-account attempt replay -> attempt_not_found, 0 writes.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: secondAttempt.attemptId,
        challenge: secondAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'attempt_not_found' })

    // Nonexistent attempt -> attempt_not_found, 0 writes.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: 'missing_attempt_123456',
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'attempt_not_found' })

    // Platform mismatch (attempt staged for ios vs dev session).
    h.accountsDb!.db
      .prepare('UPDATE continuity_attempts SET platform = ? WHERE id = ?')
      .run('ios', attempt.attemptId)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'platform_mismatch' })
    h.accountsDb!.db
      .prepare('UPDATE continuity_attempts SET platform = ? WHERE id = ?')
      .run('dev', attempt.attemptId)

    // Expired attempt at exact deadline boundary (`now === deadlineAt`) -> refused, 0 writes.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: attempt.deadlineAt,
      })
    ).toEqual({ ok: false, code: 'attempt_timed_out' })
    expect(guardRows()).toEqual([])

    // Reserve on attempt 1 while still live, then let attempt 1 expire and stage attempt 2.
    const t0 = dbClockSeconds
    const first = await reserveAccountProofGuard(h.env, {
      auth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    expect(first).toMatchObject({ ok: true, created: true, reservedAt: t0 })

    advanceDbClock(65)
    const attempt2 = await stageMigrationStart(h.env, {
      migrationVersion: V2,
      accountId: session.accountId,
      idempotencyKey: 'stage-attempt-2',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      platform: 'dev',
      appBuild,
      attemptTimeoutMs: ONE_HOUR_MS,
      now: nowMs(),
    })
    expect(attempt2.ok).toBe(true)
    if (!attempt2.ok) throw new Error('expected attempt 2')

    // Replaying stale attempt 1 -> stale_attempt.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'stale_attempt' })

    // Replaying attempt 1's challenge against attempt 2 -> invalid_challenge.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: attempt2.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'invalid_challenge' })

    // Current attempt 2 succeeds and preserves original `reservedAt` from attempt 1.
    const onAttempt2 = await reserveAccountProofGuard(h.env, {
      auth,
      appBuild,
      attemptId: attempt2.attemptId,
      challenge: attempt2.challenge,
      now: nowMs(),
    })
    expect(onAttempt2).toEqual({
      ok: true,
      status: 'draining',
      created: false,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 1021 - 65,
      dbNowSeconds: t0 + 65,
      drainSeconds: 1020,
    })

    // Build floor enforcement: raise durable floor to 1.51.0+1.
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_rollout_state
         SET min_app_build = '1.51.0+1',
             min_app_build_sort_key = '000001.000051.000000+000000001'
         WHERE id = 1`
      )
      .run()

    // Old caller build is denied.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: secondAuth,
        appBuild: '1.50.0+1',
        attemptId: secondAttempt.attemptId,
        challenge: secondAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'build_below_minimum' })

    // Newer caller build with stale attempt staged on old build is ALSO denied.
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: secondAuth,
        appBuild: '1.51.0+1',
        attemptId: secondAttempt.attemptId,
        challenge: secondAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'build_below_minimum' })

    // Neither denied call wrote a guard row for secondUser.
    expect(guardRows().map((r) => r.account_id)).toEqual([session.accountId])

    // Terminal attempt status (`failed`) and blocked assignment outcomes
    // (`pre_existing_issue`, `verified`) are refused with zero writes.
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_rollout_state
         SET min_app_build = NULL, min_app_build_sort_key = NULL
         WHERE id = 1`
      )
      .run()
    h.accountsDb!.db
      .prepare(`UPDATE continuity_attempts SET status = 'failed' WHERE id = ?`)
      .run(secondAttempt.attemptId)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: secondAuth,
        appBuild: DEFAULT_BUILD,
        attemptId: secondAttempt.attemptId,
        challenge: secondAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'attempt_terminal' })

    h.accountsDb!.db
      .prepare(`UPDATE continuity_attempts SET status = 'started' WHERE id = ?`)
      .run(secondAttempt.attemptId)
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_assignments SET outcome = 'pre_existing_issue' WHERE account_id = ?`
      )
      .run(secondUser.accountId)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: secondAuth,
        appBuild: DEFAULT_BUILD,
        attemptId: secondAttempt.attemptId,
        challenge: secondAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'pre_existing_issue' })

    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_assignments SET outcome = 'verified' WHERE account_id = ?`
      )
      .run(secondUser.accountId)
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: secondAuth,
        appBuild: DEFAULT_BUILD,
        attemptId: secondAttempt.attemptId,
        challenge: secondAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'already_verified' })
    expect(guardRows().map((r) => r.account_id)).toEqual([session.accountId])
  })

  it('validates all inputs before touching D1 and reports sanitized guard_error on D1 failures', async () => {
    const { auth, attempt, appBuild } = await setupActiveCanaryEnrollment()
    const prepareSpy = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')

    const badInputs: Array<Partial<ReserveAccountProofGuardInput>> = [
      { auth: { ...auth, keyEpoch: undefined }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, keyEpoch: Number.MAX_SAFE_INTEGER + 1 }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, keyEpoch: -1 }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, accountId: 'bad' }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, sessionId: 'bad' }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, platform: 'desktop' as never }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, proofVersion: 3 as never }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth: { ...auth, proofGuard: 'yes' as never }, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth, appBuild: '01.50.0', attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth, appBuild: 'not-a-build', attemptId: attempt.attemptId, challenge: attempt.challenge },
      { auth, appBuild, attemptId: 'short', challenge: attempt.challenge },
      { auth, appBuild, attemptId: attempt.attemptId, challenge: 'too-short' },
      { auth, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge, now: 0 },
      { auth, appBuild, attemptId: attempt.attemptId, challenge: attempt.challenge, now: 1.5 },
    ]

    for (const input of badInputs) {
      expect(
        await reserveAccountProofGuard(
          h.env,
          input as ReserveAccountProofGuardInput
        )
      ).toEqual({ ok: false, code: 'invalid_input' })
    }
    expect(prepareSpy).not.toHaveBeenCalled()
    prepareSpy.mockRestore()

    // D1 error returns `guard_error` and never leaks sensitive identifiers into Sentry.
    const sentry = recordSentryEvents()
    const failing = failQueries(h.accountsDb!, /account_proof_guards/)
    const failed = await reserveAccountProofGuard(h.env, {
      auth,
      appBuild,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      now: nowMs(),
    })
    failing.mockRestore()
    expect(failed).toEqual({ ok: false, code: 'guard_error' })
    const events = await sentry.events()
    expect(events.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(events)
    expect(serialized).not.toContain(auth.accountId)
    expect(serialized).not.toContain(auth.sessionId)
    expect(serialized).not.toContain(attempt.attemptId)
    expect(serialized).not.toContain(attempt.challenge)
    sentry.stop()
  })

  it('rejects recovery-only attempts (att.is_recovery=1) on reservation including retries even while rollout is active', async () => {
    const { session, auth, attempt, appBuild } =
      await setupActiveCanaryEnrollment({ attemptTimeoutMs: 60_000 })

    // Let enrollment attempt 1 expire, then open a real recovery-only attempt
    // while the rollout remains ACTIVE (no guard row exists yet).
    advanceDbClock(65)
    const recovery1 = await beginRecoveryVerificationAttempt(h.env, {
      migrationVersion: V2,
      accountId: session.accountId,
      idempotencyKey: 'rec-active-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      platform: 'dev',
      appBuild,
      attemptTimeoutMs: ONE_HOUR_MS,
      now: nowMs(),
    })
    expect(recovery1.ok).toBe(true)
    if (!recovery1.ok) throw new Error('expected recovery attempt')

    expect(
      await reserveAccountProofGuard(h.env, {
        auth,
        appBuild,
        attemptId: recovery1.attemptId,
        challenge: recovery1.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'recovery_attempt_not_allowed' })
    expect(guardRows()).toEqual([])
    expect(proofRows()).toEqual([])

    // Now test retry when a guard row ALREADY exists from a legitimate enrollment
    // attempt and a recovery attempt later becomes current while rollout is active.
    h = await createHarness()
    setDbClock(Math.floor(Date.now() / 1_000))
    const enrolled2 = await setupActiveCanaryEnrollment({
      cohortId: 'canary-rec-retry',
      attemptTimeoutMs: 60_000,
    })
    const t0 = dbClockSeconds
    const initial = await reserveAccountProofGuard(h.env, {
      auth: enrolled2.auth,
      appBuild: enrolled2.appBuild,
      attemptId: enrolled2.attempt.attemptId,
      challenge: enrolled2.attempt.challenge,
      now: nowMs(),
    })
    expect(initial).toMatchObject({ ok: true, created: true, reservedAt: t0 })

    // After the drain completes and enrollment attempt 1 expires, a recovery
    // attempt becomes current while rollout is still active.
    advanceDbClock(1025)
    const recovery2 = await beginRecoveryVerificationAttempt(h.env, {
      migrationVersion: V2,
      accountId: enrolled2.session.accountId,
      idempotencyKey: 'rec-active-2',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      platform: 'dev',
      appBuild: enrolled2.appBuild,
      attemptTimeoutMs: ONE_HOUR_MS,
      now: nowMs(),
    })
    expect(recovery2.ok).toBe(true)
    if (!recovery2.ok) throw new Error('expected recovery attempt 2')

    expect(
      await reserveAccountProofGuard(h.env, {
        auth: enrolled2.auth,
        appBuild: enrolled2.appBuild,
        attemptId: recovery2.attemptId,
        challenge: recovery2.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'recovery_attempt_not_allowed' })
    // Immutable guard row untouched and no proof written.
    expect(guardRows()).toEqual([
      { account_id: enrolled2.session.accountId, reserved_at: t0 },
    ])
    expect(proofRows()).toEqual([])
    expect(attempt.attemptId).not.toBe(recovery1.attemptId)
  })

  it('requires fresh web step-up at first guard creation (rejecting null, future, stale and pre-batch expiry), allows readiness polls after the 1021s drain, and exempts attested phone/dev platforms', async () => {
    const db2 = accountsDb(h.env.ACCOUNTS_DB!)
    const keys2 = (await accessTokenKeys(h.env))!
    const createForPlatform = async (
      base: TestSession,
      platform: SessionPlatform,
      stepUpAtMs?: number | null
    ): Promise<AccountAuth> => {
      const created = await createSession(
        db2,
        keys2.current,
        {
          accountId: base.accountId,
          accountPub: base.key.publicKey,
          keyEpoch: 0,
          platform,
          method:
            platform === 'web'
              ? 'passkey'
              : platform === 'dev'
                ? 'dev'
                : 'attestation',
          device: null,
        },
        nowMs()
      )
      expect(created).not.toBeNull()
      if (stepUpAtMs !== undefined) {
        h.accountsDb!.db
          .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
          .run(stepUpAtMs, created!.session.id)
      }
      return {
        accountId: base.accountId,
        sessionId: created!.session.id,
        platform,
        keyEpoch: 0,
      }
    }

    const sWeb = await openTestSession(app, h.env)
    const sIos = await openTestSession(app, h.env)
    const sAndroid = await openTestSession(app, h.env)
    const webAuth = await createForPlatform(sWeb, 'web', nowMs())
    const iosAuth = await createForPlatform(sIos, 'ios', null)
    const androidAuth = await createForPlatform(sAndroid, 'android', null)

    const contDb = continuityDb(h.env.ACCOUNTS_DB!)
    expect(
      (
        await freezeMigrationPopulation(contDb, {
          eligibleWithDataPopulation: 10,
          eligibleNoDataPopulation: 5,
          confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await createDraftCohort(contDb, {
          cohortId: 'canary-platforms',
          plannedMemberCount: 3,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await addDraftCohortMembers(contDb, {
          cohortId: 'canary-platforms',
          members: [
            {
              accountId: sWeb.accountId,
              priorData: true,
              isCanary: true,
              platform: 'web',
              appBuild: DEFAULT_BUILD,
            },
            {
              accountId: sIos.accountId,
              priorData: true,
              isCanary: true,
              platform: 'ios',
              appBuild: DEFAULT_BUILD,
            },
            {
              accountId: sAndroid.accountId,
              priorData: true,
              isCanary: true,
              platform: 'android',
              appBuild: DEFAULT_BUILD,
            },
          ],
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
    expect(
      (await freezeCohort(contDb, { cohortId: 'canary-platforms', now: nowMs() })).ok
    ).toBe(true)
    expect(
      (
        await expandRolloutToCohort(contDb, {
          cohortId: 'canary-platforms',
          expectedStateVersion: 1,
          confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)

    const webAttempt = await stageAccountEnrollmentAttempt(h.env, {
      auth: webAuth,
      idempotencyKey: 'stage-web-1',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(webAttempt.ok).toBe(true)
    if (!webAttempt.ok) throw new Error(`web stage failed: ${webAttempt.code}`)

    // Null, future (+1ms), and stale (5m + 1ms) web step-up all fail closed with 0 guard rows.
    for (const badStepUp of [
      null,
      nowMs() + 1,
      nowMs() - ACCOUNT_LIMITS.stepUpMs - 1,
    ]) {
      h.accountsDb!.db
        .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
        .run(badStepUp, webAuth.sessionId)
      expect(
        await reserveAccountProofGuard(h.env, {
          auth: webAuth,
          appBuild: DEFAULT_BUILD,
          attemptId: webAttempt.attemptId,
          challenge: webAttempt.challenge,
          now: nowMs(),
        })
      ).toEqual({ ok: false, code: 'step_up_required' })
      expect(guardRows()).toEqual([])
    }

    // Pre-batch web step-up invalidation before first guard creation writes nothing.
    h.accountsDb!.db
      .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
      .run(nowMs(), webAuth.sessionId)
    const d1 = h.env.ACCOUNTS_DB!
    const realBatch = d1.batch.bind(d1)
    const raceSpy = vi
      .spyOn(d1, 'batch')
      .mockImplementationOnce(async (statements) => {
        h.accountsDb!.db
          .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
          .run(nowMs() - ACCOUNT_LIMITS.stepUpMs - 1, webAuth.sessionId)
        return realBatch(statements)
      })
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: webAuth,
        appBuild: DEFAULT_BUILD,
        attemptId: webAttempt.attemptId,
        challenge: webAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'step_up_required' })
    raceSpy.mockRestore()
    expect(guardRows()).toEqual([])

    // Exact 5-minute boundary (`now - stepUpMs`) succeeds and creates the guard row.
    h.accountsDb!.db
      .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
      .run(nowMs() - ACCOUNT_LIMITS.stepUpMs, webAuth.sessionId)
    const t0 = dbClockSeconds
    const createdWeb = await reserveAccountProofGuard(h.env, {
      auth: webAuth,
      appBuild: DEFAULT_BUILD,
      attemptId: webAttempt.attemptId,
      challenge: webAttempt.challenge,
      now: nowMs(),
    })
    expect(createdWeb).toEqual({
      ok: true,
      status: 'draining',
      created: true,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 1021,
      dbNowSeconds: t0,
      drainSeconds: 1020,
    })

    // After the 1021s drain, step-up is now 1321s old (> 300s), yet readiness
    // polling on the existing guard row SUCCEEDS without requiring fresh step-up.
    advanceDbClock(1021)
    const readyWeb = await reserveAccountProofGuard(h.env, {
      auth: webAuth,
      appBuild: DEFAULT_BUILD,
      attemptId: webAttempt.attemptId,
      challenge: webAttempt.challenge,
      now: nowMs(),
    })
    expect(readyWeb).toEqual({
      ok: true,
      status: 'ready',
      created: false,
      reservedAt: t0,
      readyAt: t0 + 1021,
      retryAfterSeconds: 0,
      dbNowSeconds: t0 + 1021,
      drainSeconds: 1020,
    })

    // Even while step-up is stale on an existing guard row, session revocation
    // still fails closed on readiness poll.
    await revokeSession(db2, {
      accountId: sWeb.accountId,
      bySessionId: webAuth.sessionId,
      sessionId: webAuth.sessionId,
    })
    expect(
      await reserveAccountProofGuard(h.env, {
        auth: webAuth,
        appBuild: DEFAULT_BUILD,
        attemptId: webAttempt.attemptId,
        challenge: webAttempt.challenge,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Attested phone sessions (`ios`, `android`) are exempt from web step-up
    // (`step_up_at = null`) for both enrollment staging and first guard creation.
    for (const [phoneAuth, key] of [
      [iosAuth, 'stage-ios-1'],
      [androidAuth, 'stage-android-1'],
    ] as const) {
      const stagedPhone = await stageAccountEnrollmentAttempt(h.env, {
        auth: phoneAuth,
        idempotencyKey: key,
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
      expect(stagedPhone.ok).toBe(true)
      if (!stagedPhone.ok) throw new Error('expected phone stage')
      expect(
        await reserveAccountProofGuard(h.env, {
          auth: phoneAuth,
          appBuild: DEFAULT_BUILD,
          attemptId: stagedPhone.attemptId,
          challenge: stagedPhone.challenge,
          now: nowMs(),
        })
      ).toMatchObject({ ok: true, created: true, status: 'draining' })
    }
  })
})

describe('stageAccountEnrollmentAttempt', () => {
  const setupActiveCohortForSessions = async (
    cohortId: string,
    members: Array<{
      accountId: string
      priorData: boolean
      isCanary: boolean
      platform: ContinuityPlatform
      appBuild: string
    }>
  ) => {
    const contDb = continuityDb(h.env.ACCOUNTS_DB!)
    expect(
      (
        await freezeMigrationPopulation(contDb, {
          eligibleWithDataPopulation: Math.max(
            10,
            members.filter((m) => m.priorData).length
          ),
          eligibleNoDataPopulation: Math.max(
            5,
            members.filter((m) => !m.priorData).length
          ),
          confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await createDraftCohort(contDb, {
          cohortId,
          plannedMemberCount: members.length,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await addDraftCohortMembers(contDb, {
          cohortId,
          members,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
    expect((await freezeCohort(contDb, { cohortId, now: nowMs() })).ok).toBe(
      true
    )
    expect(
      (
        await expandRolloutToCohort(contDb, {
          cohortId,
          expectedStateVersion: 1,
          confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
          now: nowMs(),
        })
      ).ok
    ).toBe(true)
  }

  const openSessionWithPlatform = async (
    base: TestSession,
    platform: SessionPlatform,
    stepUpAtMs?: number | null
  ): Promise<AccountAuth> => {
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const keys = (await accessTokenKeys(h.env))!
    const created = await createSession(
      db,
      keys.current,
      {
        accountId: base.accountId,
        accountPub: base.key.publicKey,
        keyEpoch: 0,
        platform,
        method:
          platform === 'web'
            ? 'passkey'
            : platform === 'dev'
              ? 'dev'
              : 'attestation',
        device: null,
      },
      nowMs()
    )
    expect(created).not.toBeNull()
    if (stepUpAtMs !== undefined) {
      h.accountsDb!.db
        .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
        .run(stepUpAtMs, created!.session.id)
    }
    return {
      accountId: base.accountId,
      sessionId: created!.session.id,
      platform,
      keyEpoch: 0,
    }
  }

  const attemptCount = () =>
    (
      h.accountsDb!.db
        .prepare('SELECT COUNT(*) AS c FROM continuity_attempts')
        .get() as { c: number }
    ).c

  const webEnrollment = async () => {
    const base = await openTestSession(app, h.env)
    const auth = await openSessionWithPlatform(base, 'web', nowMs())
    await setupActiveCohortForSessions('web-enrollment-race', [
      {
        accountId: base.accountId,
        priorData: true,
        isCanary: true,
        platform: 'web',
        appBuild: DEFAULT_BUILD,
      },
    ])
    return {
      auth,
      idempotencyKey: 'web-stage-first',
      deviceMode: 'returning_device' as const,
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    }
  }

  const enrollmentSnapshot = () => ({
    attempts: h
      .accountsDb!.db.prepare(
        'SELECT * FROM continuity_attempts ORDER BY attempt_number'
      )
      .all(),
    assignments: h
      .accountsDb!.db.prepare('SELECT * FROM continuity_assignments')
      .all(),
    sessions: h
      .accountsDb!.db.prepare(
        'SELECT id, step_up_at, expires_at FROM account_sessions ORDER BY id'
      )
      .all(),
    guards: guardRows(),
  })

  it('keeps readiness read-only even if a prior attempt left the guard ready', async () => {
    const request = await webEnrollment()
    const first = await stageAccountEnrollmentAttempt(h.env, request)
    if (!first.ok) throw new Error(first.code)
    const poll = (attempt: { attemptId: string; challenge: string }) =>
      reserveAccountProofGuard(h.env, {
        auth: request.auth,
        appBuild: DEFAULT_BUILD,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        now: nowMs(),
      })
    const reservedAt = dbClockSeconds
    expect(await poll(first)).toMatchObject({
      ok: true,
      created: true,
      reservedAt,
    })
    advanceDbClock(1021)
    const beforePoll = enrollmentSnapshot()
    expect(await poll(first)).toMatchObject({
      ok: true,
      status: 'ready',
      created: false,
    })
    expect(enrollmentSnapshot()).toEqual(beforePoll)

    setDbClock(first.deadlineAt / 1000 + 1)
    const next = { ...request, idempotencyKey: 'web-stage-next', now: nowMs() }
    expect(await stageAccountEnrollmentAttempt(h.env, next)).toEqual({
      ok: false,
      code: 'step_up_required',
    })
    h.accountsDb!.db.prepare(
      'UPDATE account_sessions SET step_up_at = ? WHERE id = ?'
    ).run(nowMs(), request.auth.sessionId)
    const second = await stageAccountEnrollmentAttempt(h.env, next)
    if (!second.ok) throw new Error(second.code)
    expect(second.attemptId).not.toBe(first.attemptId)
    h.accountsDb!.db.prepare(
      'UPDATE account_sessions SET step_up_at = NULL WHERE id = ?'
    ).run(request.auth.sessionId)
    const beforeReuse = enrollmentSnapshot()
    expect(await poll(second)).toMatchObject({
      ok: true,
      status: 'ready',
      created: false,
      reservedAt,
    })
    expect(await stageAccountEnrollmentAttempt(h.env, next)).toEqual({
      ok: false,
      code: 'step_up_required',
    })
    expect(enrollmentSnapshot()).toEqual(beforeReuse)
    expect(proofRows()).toEqual([])
  })

  it.each([true, false])(
    'handles a concurrent stage with the same idempotency key (matching build: %s)',
    async (matching) => {
      const request = await webEnrollment()
      const d1 = h.env.ACCOUNTS_DB!
      const batch = d1.batch.bind(d1)
      let winner:
        | Awaited<ReturnType<typeof stageAccountEnrollmentAttempt>>
        | undefined
      let afterWinner: ReturnType<typeof enrollmentSnapshot> | undefined
      const spy = vi
        .spyOn(d1, 'batch')
        .mockImplementationOnce(async (statements) => {
          winner = await stageAccountEnrollmentAttempt(h.env, {
            ...request,
            appBuild: matching ? DEFAULT_BUILD : '1.50.0+2',
          })
          afterWinner = enrollmentSnapshot()
          return batch(statements)
        })
      const result = await stageAccountEnrollmentAttempt(h.env, request)
      spy.mockRestore()
      expect(winner).toMatchObject({ ok: true, deduplicated: false })
      expect(result).toEqual(
        matching
          ? { ...winner, deduplicated: true }
          : { ok: false, code: 'build_mismatch' }
      )
      expect(attemptCount()).toBe(1)
      expect(enrollmentSnapshot()).toEqual(afterWinner)
    }
  )

  it.each([false, true])(
    'refuses a concurrent proof commit before the stage batch (retry: %s)',
    async (retry) => {
      const request = await webEnrollment()
      h.accountsDb!.db.prepare(
        'INSERT INTO account_proof_guards (account_id) VALUES (?)'
      ).run(request.auth.accountId)
      advanceDbClock(1021)
      request.now = nowMs()
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET step_up_at = ? WHERE id = ?'
      ).run(nowMs(), request.auth.sessionId)
      if (retry)
        expect((await stageAccountEnrollmentAttempt(h.env, request)).ok).toBe(
          true
        )
      const before = enrollmentSnapshot()
      const d1 = h.env.ACCOUNTS_DB!
      const batch = d1.batch.bind(d1)
      const spy = vi
        .spyOn(d1, 'batch')
        .mockImplementationOnce(async (statements) => {
          await commitProofDirectly(request.auth.accountId)
          return batch(statements)
        })
      const result = await stageAccountEnrollmentAttempt(h.env, request)
      spy.mockRestore()
      expect(proofRows()).toHaveLength(1)
      expect(result).toEqual({ ok: false, code: 'already_committed' })
      expect(enrollmentSnapshot()).toEqual(before)
    }
  )

  it('derives account/platform/epoch from trusted live v1 AccountAuth, enforces fixed 1921s window, and validates inputs before touching D1', async () => {
    expect(ACCOUNT_ENROLLMENT_ATTEMPT_TIMEOUT_MS).toBe(1_921_000)

    const session = await openTestSession(app, h.env)
    const auth = await authFromAccessToken(session.accessToken, Date.now())

    expect(
      await stageAccountEnrollmentAttempt(
        {},
        {
          auth,
          idempotencyKey: 'stage-db-missing',
          deviceMode: 'returning_device',
          appBuild: DEFAULT_BUILD,
          now: nowMs(),
        }
      )
    ).toEqual({ ok: false, code: 'db_unavailable' })

    const prepareSpy = vi.spyOn(h.env.ACCOUNTS_DB!, 'prepare')
    const badInputs: Array<Partial<StageAccountEnrollmentAttemptInput>> = [
      { auth: { ...auth, keyEpoch: undefined }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth: { ...auth, keyEpoch: -1 }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth: { ...auth, accountId: 'bad' }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth: { ...auth, sessionId: 'bad' }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth: { ...auth, platform: 'desktop' as never }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth: { ...auth, proofVersion: 3 as never }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth: { ...auth, proofGuard: 'yes' as never }, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth, idempotencyKey: 'x', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD },
      { auth, idempotencyKey: 'stage-bad-1', deviceMode: 'unknown' as never, appBuild: DEFAULT_BUILD },
      { auth, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: '01.50.0' },
      { auth, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD, now: 0 },
      { auth, idempotencyKey: 'stage-bad-1', deviceMode: 'returning_device', appBuild: DEFAULT_BUILD, now: 1.5 },
    ]
    for (const input of badInputs) {
      expect(
        await stageAccountEnrollmentAttempt(
          h.env,
          input as StageAccountEnrollmentAttemptInput
        )
      ).toEqual({ ok: false, code: 'invalid_input' })
    }
    expect(prepareSpy).not.toHaveBeenCalled()
    prepareSpy.mockRestore()

    // Disabled rollout fails closed for a valid caller, while revoked/mismatched
    // callers are rejected as `unauthorized` ahead of rollout probing.
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth,
        idempotencyKey: 'stage-off-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'rollout_disabled' })

    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: { ...auth, platform: 'ios' },
        idempotencyKey: 'stage-off-2',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Active cohort with ios session: stage succeeds with fixed 1921s window
    // and derives platform + epoch from AccountAuth.
    const iosAuth = await openSessionWithPlatform(session, 'ios', null)
    await setupActiveCohortForSessions('stage-cohort-1', [
      {
        accountId: session.accountId,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: DEFAULT_BUILD,
      },
    ])

    const staged = await stageAccountEnrollmentAttempt(h.env, {
      auth: iosAuth,
      idempotencyKey: 'stage-ios-ok',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(staged).toMatchObject({
      ok: true,
      deduplicated: false,
      platform: 'ios',
      targetKeyEpoch: 0,
      appBuild: DEFAULT_BUILD,
      deadlineAt: nowMs() + 1_921_000,
    })

    // Deduplicated retry returns identical attempt, challenge, probeObjectToken, deadlineAt.
    advanceDbClock(30)
    const retry = await stageAccountEnrollmentAttempt(h.env, {
      auth: iosAuth,
      idempotencyKey: 'stage-ios-ok',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(retry).toEqual({
      ...staged,
      deduplicated: true,
    })
    expect(attemptCount()).toBe(1)
  })

  it('enforces web step-up 5-minute policy on first stage and deduplicated retry, and rejects null/future/stale with zero mutations', async () => {
    const base = await openTestSession(app, h.env)
    const webAuth = await openSessionWithPlatform(base, 'web', nowMs())
    await setupActiveCohortForSessions('stage-web-stepup', [
      {
        accountId: base.accountId,
        priorData: true,
        isCanary: true,
        platform: 'web',
        appBuild: DEFAULT_BUILD,
      },
    ])

    // Null, future (+1ms), and stale (5m + 1ms) step-up refused with 0 attempts written.
    for (const badStepUp of [
      null,
      nowMs() + 1,
      nowMs() - ACCOUNT_LIMITS.stepUpMs - 1,
    ]) {
      h.accountsDb!.db
        .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
        .run(badStepUp, webAuth.sessionId)
      expect(
        await stageAccountEnrollmentAttempt(h.env, {
          auth: webAuth,
          idempotencyKey: 'stage-web-bad',
          deviceMode: 'returning_device',
          appBuild: DEFAULT_BUILD,
          now: nowMs(),
        })
      ).toEqual({ ok: false, code: 'step_up_required' })
      expect(attemptCount()).toBe(0)
    }

    // Exact 5-minute boundary succeeds on first stage.
    h.accountsDb!.db
      .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
      .run(nowMs() - ACCOUNT_LIMITS.stepUpMs, webAuth.sessionId)
    const first = await stageAccountEnrollmentAttempt(h.env, {
      auth: webAuth,
      idempotencyKey: 'stage-web-ok',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(first).toMatchObject({ ok: true, deduplicated: false })
    if (!first.ok) throw new Error('expected web stage ok')

    // 1 second later, step-up is now 301s old -> deduplicated retry MUST refuse
    // with `step_up_required` and NOT return the challenge!
    advanceDbClock(1)
    const staleRetry = await stageAccountEnrollmentAttempt(h.env, {
      auth: webAuth,
      idempotencyKey: 'stage-web-ok',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(staleRetry).toEqual({ ok: false, code: 'step_up_required' })

    // Re-stepping up restores deduplicated retry access to the same challenge.
    h.accountsDb!.db
      .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
      .run(nowMs(), webAuth.sessionId)
    const freshRetry = await stageAccountEnrollmentAttempt(h.env, {
      auth: webAuth,
      idempotencyKey: 'stage-web-ok',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(freshRetry).toEqual({ ...first, deduplicated: true })
  })

  it('rechecks session, rollout, step-up, proof, and overdue-attempt immutability inside the transaction on pre-batch changes for both first stage and deduplicated retry', async () => {
    const base = await openTestSession(app, h.env)
    const webAuth = await openSessionWithPlatform(base, 'web', nowMs())
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const contDb = continuityDb(h.env.ACCOUNTS_DB!)

    await setupActiveCohortForSessions('stage-race', [
      {
        accountId: base.accountId,
        priorData: true,
        isCanary: true,
        platform: 'web',
        appBuild: DEFAULT_BUILD,
      },
    ])

    // Insert an already-overdue attempt first to prove a refused pre-batch stage
    // does NOT even expire/mutate the overdue attempt or bump timed_out_attempt_count.
    const overdue = await stageMigrationStart(h.env, {
      migrationVersion: V2,
      accountId: base.accountId,
      idempotencyKey: 'stage-overdue-seed',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      platform: 'web',
      appBuild: DEFAULT_BUILD,
      attemptTimeoutMs: 5_000,
      now: nowMs() - 10_000,
    })
    expect(overdue.ok).toBe(true)
    if (!overdue.ok) throw new Error('expected overdue seed')

    const snapshotOverdue = () => ({
      attempt: h.accountsDb!.db
        .prepare('SELECT status, completed_at FROM continuity_attempts WHERE id = ?')
        .get(overdue.attemptId),
      assignment: h.accountsDb!.db
        .prepare(
          'SELECT attempt_count, timed_out_attempt_count, current_attempt_id FROM continuity_assignments WHERE account_id = ?'
        )
        .get(base.accountId),
    })
    const beforeRefusals = snapshotOverdue()

    // 1. Pre-batch web step-up expiry on first stage -> step_up_required, 0 mutations.
    const d1 = h.env.ACCOUNTS_DB!
    const realBatch = d1.batch.bind(d1)
    let spy = vi.spyOn(d1, 'batch').mockImplementationOnce(async (stmts) => {
      h.accountsDb!.db
        .prepare('UPDATE account_sessions SET step_up_at = NULL WHERE id = ?')
        .run(webAuth.sessionId)
      return realBatch(stmts)
    })
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: webAuth,
        idempotencyKey: 'stage-race-stepup',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'step_up_required' })
    spy.mockRestore()
    expect(attemptCount()).toBe(1)
    expect(snapshotOverdue()).toEqual(beforeRefusals)

    // Restore step-up and test pre-batch session revocation -> unauthorized, 0 mutations.
    h.accountsDb!.db
      .prepare('UPDATE account_sessions SET step_up_at = ? WHERE id = ?')
      .run(nowMs(), webAuth.sessionId)
    spy = vi.spyOn(d1, 'batch').mockImplementationOnce(async (stmts) => {
      await revokeSession(db, {
        accountId: base.accountId,
        bySessionId: webAuth.sessionId,
        sessionId: webAuth.sessionId,
      })
      return realBatch(stmts)
    })
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: webAuth,
        idempotencyKey: 'stage-race-revoke',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    spy.mockRestore()
    expect(attemptCount()).toBe(1)
    expect(snapshotOverdue()).toEqual(beforeRefusals)

    // Open fresh web session and test pre-batch rollout pause -> rollout_paused, 0 mutations.
    const webAuth2 = await openSessionWithPlatform(base, 'web', nowMs())
    spy = vi.spyOn(d1, 'batch').mockImplementationOnce(async (stmts) => {
      const paused = await pauseRollout(contDb, {
        expectedStateVersion: 2,
        reason: 'pre_batch_stage_pause',
        now: nowMs(),
      })
      expect(paused.ok).toBe(true)
      return realBatch(stmts)
    })
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: webAuth2,
        idempotencyKey: 'stage-race-pause',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'rollout_paused' })
    spy.mockRestore()
    expect(attemptCount()).toBe(1)
    expect(snapshotOverdue()).toEqual(beforeRefusals)

    // Re-activate rollout, stage cleanly (which legitimately expires the overdue
    // attempt), then test pre-batch pause & revocation on DEDUPLICATED retry!
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_rollout_state
         SET status = 'active', pause_reason = NULL, paused_at = NULL
         WHERE id = 1`
      )
      .run()
    const staged = await stageAccountEnrollmentAttempt(h.env, {
      auth: webAuth2,
      idempotencyKey: 'stage-live-retry',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(staged).toMatchObject({ ok: true, deduplicated: false })
    if (!staged.ok) throw new Error('expected staged')

    // Pre-batch session revocation during deduplicated retry -> unauthorized (no challenge!).
    spy = vi.spyOn(d1, 'batch').mockImplementationOnce(async (stmts) => {
      await revokeSession(db, {
        accountId: base.accountId,
        bySessionId: webAuth2.sessionId,
        sessionId: webAuth2.sessionId,
      })
      return realBatch(stmts)
    })
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: webAuth2,
        idempotencyKey: 'stage-live-retry',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    spy.mockRestore()

    // Pre-batch rollout pause during deduplicated retry -> rollout_paused (no challenge!).
    const webAuth3 = await openSessionWithPlatform(base, 'web', nowMs())
    spy = vi.spyOn(d1, 'batch').mockImplementationOnce(async (stmts) => {
      h.accountsDb!.db
        .prepare(
          `UPDATE continuity_rollout_state SET status = 'paused' WHERE id = 1`
        )
        .run()
      return realBatch(stmts)
    })
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: webAuth3,
        idempotencyKey: 'stage-live-retry',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'rollout_paused' })
    spy.mockRestore()
  })

  it('rejects obsolete/superseded attempts, platform/build/epoch drift, committed proofs, suspended accounts, recovery attempts, and verified assignments on enrollment stage', async () => {
    const base = await openTestSession(app, h.env)
    const iosAuth = await openSessionWithPlatform(base, 'ios', null)
    const webAuth = await openSessionWithPlatform(base, 'web', nowMs())
    const db = accountsDb(h.env.ACCOUNTS_DB!)

    await setupActiveCohortForSessions('stage-drift', [
      {
        accountId: base.accountId,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: DEFAULT_BUILD,
      },
    ])

    // Stage attempt 1 on ios + 1.50.0+1.
    const a1 = await stageAccountEnrollmentAttempt(h.env, {
      auth: iosAuth,
      idempotencyKey: 'stage-drift-1',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(a1).toMatchObject({ ok: true, deduplicated: false })
    if (!a1.ok) throw new Error('expected a1')

    // Platform drift: web session retries ios attempt's idempotencyKey -> platform_mismatch.
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: webAuth,
        idempotencyKey: 'stage-drift-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'platform_mismatch' })

    // Build drift: same ios session retries with a different appBuild -> build_mismatch.
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-drift-1',
        deviceMode: 'returning_device',
        appBuild: '1.51.0+1',
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'build_mismatch' })

    // Floor raised above attempt 1's build: both old build and newer build fail with build_below_minimum.
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_rollout_state
         SET min_app_build = '1.51.0+1',
             min_app_build_sort_key = '000001.000051.000000+000000001'
         WHERE id = 1`
      )
      .run()
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-drift-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'build_below_minimum' })
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-drift-1',
        deviceMode: 'returning_device',
        appBuild: '1.51.0+1',
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'build_below_minimum' })
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_rollout_state
         SET min_app_build = NULL, min_app_build_sort_key = NULL
         WHERE id = 1`
      )
      .run()

    // Obsolete / superseded attempt: expire a1 and stage a2, then force a1's
    // status back to 'started' with future deadline so only `current_attempt_id`
    // distinguishes it -> MUST fail with `stale_attempt`!
    advanceDbClock(1922)
    const a2 = await stageAccountEnrollmentAttempt(h.env, {
      auth: iosAuth,
      idempotencyKey: 'stage-drift-2',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(a2).toMatchObject({ ok: true, deduplicated: false })
    if (!a2.ok) throw new Error('expected a2')

    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_attempts SET status = 'started', deadline_at = ? WHERE id = ?`
      )
      .run(nowMs() + 60_000, a1.attemptId)
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-drift-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'stale_attempt' })

    // Replaying a recovery attempt's idempotencyKey -> recovery_attempt_not_allowed.
    advanceDbClock(1922)
    const rec = await beginRecoveryVerificationAttempt(h.env, {
      migrationVersion: V2,
      accountId: base.accountId,
      idempotencyKey: 'rec-key-1',
      deviceMode: 'returning_device',
      targetKeyEpoch: 0,
      platform: 'ios',
      appBuild: DEFAULT_BUILD,
      attemptTimeoutMs: ONE_HOUR_MS,
      now: nowMs(),
    })
    expect(rec.ok).toBe(true)
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'rec-key-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'recovery_attempt_not_allowed' })

    // Suspended account -> account_suspended.
    await setAccountStatus(db, base.accountId, 'suspended', 'admin')
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-suspended',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'account_suspended' })
    await setAccountStatus(db, base.accountId, 'active', 'appeal')

    // Verified returning-device canary cannot stage via enrollment boundary
    // (`already_verified`), while ordinary `stageMigrationStart` still allows
    // clean_device_restore verification recheck!
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_attempts SET status = 'verified' WHERE id = ?`
      )
      .run(rec.ok ? rec.attemptId : '')
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_assignments
         SET outcome = 'verified', verified_device_mode = 'returning_device'
         WHERE account_id = ?`
      )
      .run(base.accountId)
    const countBeforeVerifiedRefusal = attemptCount()
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-canary-clean',
        deviceMode: 'clean_device_restore',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'already_verified' })
    expect(attemptCount()).toBe(countBeforeVerifiedRefusal)

    // Ordinary stageMigrationStart preserves returning-canary clean_device_restore recheck.
    const ordinaryRecheck = await stageMigrationStart(h.env, {
      migrationVersion: V2,
      accountId: base.accountId,
      idempotencyKey: 'ordinary-canary-clean',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 0,
      platform: 'ios',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(ordinaryRecheck).toMatchObject({ ok: true, deduplicated: false })

    // Committed proof -> already_committed on both v1 and v2 callers.
    h.accountsDb!.db
      .prepare(
        `UPDATE continuity_assignments SET outcome = 'in_progress' WHERE account_id = ?`
      )
      .run(base.accountId)
    h.accountsDb!.db
      .prepare(
        `INSERT INTO account_proof_guards (account_id, reserved_at) VALUES (?, unixepoch())`
      )
      .run(base.accountId)
    advanceDbClock(1021)
    await commitProofDirectly(base.accountId, 0)
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: iosAuth,
        idempotencyKey: 'stage-after-commit-v1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'already_committed' })
    // Mismatched v2 claim on a v1 session -> unauthorized.
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: { ...iosAuth, proofVersion: 2 },
        idempotencyKey: 'stage-after-commit-v2-mismatch',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Real committed v2 session -> already_committed.
    const keys = (await accessTokenKeys(h.env))!
    const v2Session = await createSession(
      db,
      keys.current,
      {
        accountId: base.accountId,
        accountPub: base.key.publicKey,
        keyEpoch: 0,
        platform: 'ios',
        method: 'attestation',
        device: null,
        verifiedProof: {
          generation: 1,
          publicKey: `test-pq-pub-${base.accountId}`,
        },
      },
      nowMs()
    )
    expect(v2Session).not.toBeNull()
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: {
          accountId: base.accountId,
          sessionId: v2Session!.session.id,
          platform: 'ios',
          keyEpoch: 0,
          proofVersion: 2,
        },
        idempotencyKey: 'stage-after-commit-v2',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'already_committed' })

    // D1 error on enrollment stage returns sanitized guard_error without leaking IDs.
    const sentry = recordSentryEvents()
    const failing = failQueries(h.accountsDb!, /continuity_rollout_state/)
    const failed = await stageAccountEnrollmentAttempt(h.env, {
      auth: iosAuth,
      idempotencyKey: 'stage-d1-error',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    failing.mockRestore()
    expect(failed).toEqual({ ok: false, code: 'guard_error' })
    const serialized = JSON.stringify(await sentry.events())
    expect(serialized).not.toContain(iosAuth.accountId)
    expect(serialized).not.toContain(iosAuth.sessionId)
    expect(serialized).not.toContain('stage-d1-error')
    sentry.stop()
  })

  it('rejects rekeyed sessions and epoch drift on enrollment stage and deduplicated retry', async () => {
    const base = await openTestSession(app, h.env)
    const auth = await authFromAccessToken(base.accessToken, Date.now())
    await setupActiveCohortForSessions('stage-rekey', [
      {
        accountId: base.accountId,
        priorData: true,
        isCanary: true,
        platform: 'dev',
        appBuild: DEFAULT_BUILD,
      },
    ])

    const staged = await stageAccountEnrollmentAttempt(h.env, {
      auth,
      idempotencyKey: 'stage-rekey-1',
      deviceMode: 'returning_device',
      appBuild: DEFAULT_BUILD,
      now: nowMs(),
    })
    expect(staged).toMatchObject({ ok: true, deduplicated: false })

    // Perform a real account rekey from epoch 0 to epoch 1.
    const newKey = await SigningKey.generate()
    const rekeyPayloadBytes = new TextEncoder().encode(
      JSON.stringify({
        accountPub: base.key.publicKey,
        newAccountPub: newKey.publicKey,
        keyEpoch: 0,
        history: b64u(randomBytes(64)),
        ts: Date.now(),
        nonce: randomId(),
      })
    )
    const rekeyRes = await postJson(
      app,
      h.env,
      '/account/rekey',
      {
        payload: b64u(rekeyPayloadBytes),
        signature: b64u(
          await base.key.sign(
            accountSignedMessage('account/rekey', rekeyPayloadBytes)
          )
        ),
        newSignature: b64u(
          await newKey.sign(rekeyNewKeyMessage(rekeyPayloadBytes))
        ),
      },
      bearer(base.accessToken)
    )
    expect(rekeyRes.status).toBe(200)
    const rekeyedToken = (rekeyRes.body as { accessToken: string }).accessToken
    const rekeyedAuth = await authFromAccessToken(rekeyedToken, Date.now())
    expect(rekeyedAuth.keyEpoch).toBe(1)

    // Stale epoch-0 token fails with key_changed.
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth,
        idempotencyKey: 'stage-rekey-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'key_changed' })

    // Post-rekey epoch-1 token retrying epoch-0 attempt's idempotencyKey fails with epoch_mismatch.
    expect(
      await stageAccountEnrollmentAttempt(h.env, {
        auth: rekeyedAuth,
        idempotencyKey: 'stage-rekey-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: nowMs(),
      })
    ).toEqual({ ok: false, code: 'epoch_mismatch' })
  })
})
