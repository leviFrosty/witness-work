import { sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import {
  SQLiteSyncDialect,
  integer,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
import { parseRefreshToken, rekeyNewKeyMessage } from '../accounts/contracts'
import { issueTicket } from '../accounts/passkeyTokens'
import { createAccountsRoutes } from '../accounts/route'
import {
  accountProofGuards,
  accountProofs,
  accountSessions,
  accounts,
  passkeys,
  retiredAccountKeys,
  type SessionMethod,
  type SessionPlatform,
} from '../accounts/schema'
import {
  createSession,
  refreshSession,
  stepUpUpdate,
  type IssuedSession,
} from '../accounts/sessionStore'
import {
  accountsDb,
  changes,
  newAccountId,
  registerAccount,
  setAccountStatus,
} from '../accounts/store'
import {
  accessTokenKeys,
  refreshKeys,
  signAccessToken,
  verifyAccessToken,
} from '../accounts/tokens'
import {
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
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
  type ContinuityPlatform,
  type StageMigrationStartResult,
} from '../continuity/index'
import {
  continuityAssignments,
  continuityAttempts,
  continuityIncidents,
  continuityRolloutState,
} from '../continuity/schema'
import {
  accountEnvelope,
  bearer,
  openTestSession,
  postJson,
  requestJson,
} from '../test/accounts'
import { createHarness, type Harness } from '../test/buddies'
import { SigningKey, b64u, randomBytes, randomId } from '../test/buddiesClient'
import { PasskeyClient } from '../test/passkeys'
import {
  ACCOUNT_ENROLLMENT_ATTEMPT_TIMEOUT_MS,
  ACCOUNT_PROOF_DRAIN_SECONDS,
  reserveAccountProofGuard,
  stageAccountEnrollmentAttempt,
  validateReserveInput,
} from './accountReservation'
import type { FinalEnrollmentPlatform } from './enrollmentFreshness'
import {
  finalEnrollmentEligibleSql,
  type FinalEnrollmentEligibilityInput,
} from './finalEnrollmentEligibility'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: DurableObjectState,
      public env: unknown
    ) {}
  },
}))

const app = createAccountsRoutes() as never
const BASE_NOW = 1_760_000_000_000
const DRAIN_AFTER_MS = (ACCOUNT_PROOF_DRAIN_SECONDS + 1) * 1_000
const DEFAULT_COHORT = 'canary-final-1'
const DEFAULT_BUILD = '1.50.0+1'

/** Documented Cloudflare D1 per-statement hard limits. */
const D1_MAX_SQL_BYTES = 100_000
const D1_MAX_BOUND_PARAMS = 100

let h: Harness
let dbClockSeconds: number

const setDbClockMs = (ms: number) => {
  dbClockSeconds = Math.floor(ms / 1_000)
  h.accountsDb!.db.function('unixepoch', () => dbClockSeconds)
}

interface SyntheticCommitRow {
  id: number
  account_id: string
  session_id: string
  key_epoch: number
  attempt_id: string
  note: string
}

const syntheticFinalEnrollmentLog = sqliteTable(
  'synthetic_final_enrollment_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountId: text('account_id').notNull(),
    sessionId: text('session_id').notNull(),
    keyEpoch: integer('key_epoch').notNull(),
    attemptId: text('attempt_id').notNull(),
    note: text('note').notNull(),
  }
)

const initSyntheticCommitTable = () => {
  h.accountsDb!.db.exec(`
    CREATE TABLE synthetic_final_enrollment_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      key_epoch INTEGER NOT NULL,
      attempt_id TEXT NOT NULL,
      note TEXT NOT NULL
    )
  `)
}

const syntheticRows = (): SyntheticCommitRow[] =>
  h
    .accountsDb!.db.prepare(
      'SELECT id, account_id, session_id, key_epoch, attempt_id, note FROM synthetic_final_enrollment_log ORDER BY id'
    )
    .all() as unknown as SyntheticCommitRow[]

const committedProofRows = () =>
  h
    .accountsDb!.db.prepare('SELECT account_id FROM account_proofs')
    .all() as Array<{ account_id: string }>

const attemptGuardedInsert = async (
  input: FinalEnrollmentEligibilityInput,
  note = 'commit'
): Promise<{ written: boolean; changed: number }> => {
  const db = accountsDb(h.env.ACCOUNTS_DB!)
  const raw =
    input && typeof input === 'object'
      ? (input as unknown as Record<string, unknown>)
      : {}
  const rawAuth =
    raw.auth && typeof raw.auth === 'object'
      ? (raw.auth as Record<string, unknown>)
      : {}
  const accountId = String(raw.accountId ?? rawAuth.accountId ?? 'invalid')
  const sessionId = String(rawAuth.sessionId ?? 'invalid')
  const epochNum = Number(raw.keyEpoch ?? rawAuth.keyEpoch ?? -1)
  const safeEpoch = Number.isSafeInteger(epochNum) ? epochNum : -1
  const attemptId = String(raw.attemptId ?? 'invalid')

  const result = await db.run(
    sql`INSERT INTO synthetic_final_enrollment_log (account_id, session_id, key_epoch, attempt_id, note)
      SELECT ${accountId}, ${sessionId}, ${safeEpoch}, ${attemptId}, ${note}
      WHERE ${finalEnrollmentEligibleSql(input)}`
  )
  const changed = changes(result)
  return { written: changed === 1, changed }
}

const createTestAccount = async () => {
  const key = await SigningKey.generate()
  const db = accountsDb(h.env.ACCOUNTS_DB!)
  const registered = await registerAccount(db, key.publicKey, newAccountId)
  if ('retired' in registered) throw new Error('unexpected retired key')
  return { accountId: registered.account.id, key }
}

const seedPasskey = async (accountId: string, createdAt = BASE_NOW) => {
  const credentialId = randomId()
  await accountsDb(h.env.ACCOUNTS_DB!)
    .insert(passkeys)
    .values({
      credentialId,
      accountId,
      publicKey: b64u(randomBytes(32)),
      deviceType: 'multiDevice',
      backedUp: true,
      rpId: 'example.test',
      createdPlatform: 'web',
      createdAt: new Date(createdAt),
    })
  return credentialId
}

const createRealSessionWithAuth = async (options: {
  accountId: string
  accountPub: string
  keyEpoch?: number
  platform: SessionPlatform
  method: SessionMethod
  stepUpCredentialId?: string | null
  renews?: string | null
  proofGuard?: true
  now: number
}): Promise<{ issued: IssuedSession; auth: AccountAuth }> => {
  const db = accountsDb(h.env.ACCOUNTS_DB!)
  const keys = (await accessTokenKeys(h.env))!
  const issued = await createSession(
    db,
    keys.current,
    {
      accountId: options.accountId,
      accountPub: options.accountPub,
      keyEpoch: options.keyEpoch ?? 0,
      platform: options.platform,
      device: null,
      method: options.method,
      stepUpCredentialId: options.stepUpCredentialId ?? null,
      renews: options.renews ?? null,
    },
    options.now
  )
  if (!issued) throw new Error('expected createSession to succeed')

  const { accessToken } = await signAccessToken(
    keys,
    {
      accountId: issued.session.accountId,
      sessionId: issued.session.id,
      platform: issued.session.platform,
      keyEpoch: issued.session.keyEpoch,
      ...(options.proofGuard ? { proofGuard: true as const } : {}),
      sessionExpiresAt: issued.session.expiresAt,
    },
    options.now
  )
  const claims = await verifyAccessToken(keys, accessToken, options.now)
  if (!claims) throw new Error('expected signed access token to verify')
  const auth: AccountAuth = {
    accountId: claims.accountId,
    sessionId: claims.sessionId,
    platform: claims.platform,
    keyEpoch: claims.keyEpoch,
    ...(claims.proofGuard ? { proofGuard: true as const } : {}),
    ...(claims.proofVersion === 2 ? { proofVersion: 2 as const } : {}),
  }
  return { issued, auth }
}

const setupActiveCohort = async (options: {
  members: Array<{
    accountId: string
    priorData: boolean
    isCanary: boolean
    platform: ContinuityPlatform
    appBuild: string
  }>
  cohortId?: string
  now: number
}) => {
  const cohortId = options.cohortId ?? DEFAULT_COHORT
  const contDb = continuityDb(h.env.ACCOUNTS_DB!)
  const withDataCount = Math.max(
    1,
    options.members.filter((m) => m.priorData).length
  )
  const noDataCount = options.members.filter((m) => !m.priorData).length

  expect(
    (
      await freezeMigrationPopulation(contDb, {
        eligibleWithDataPopulation: withDataCount,
        eligibleNoDataPopulation: noDataCount,
        confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
        now: options.now,
      })
    ).ok
  ).toBe(true)
  expect(
    (
      await createDraftCohort(contDb, {
        cohortId,
        plannedMemberCount: options.members.length,
        now: options.now,
      })
    ).ok
  ).toBe(true)
  expect(
    (
      await addDraftCohortMembers(contDb, {
        cohortId,
        members: options.members,
        now: options.now,
      })
    ).ok
  ).toBe(true)
  expect((await freezeCohort(contDb, { cohortId, now: options.now })).ok).toBe(
    true
  )
  expect(
    (
      await expandRolloutToCohort(contDb, {
        cohortId,
        expectedStateVersion: 1,
        confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
        now: options.now,
      })
    ).ok
  ).toBe(true)
  return cohortId
}

interface DrainedFixture {
  accountId: string
  key: SigningKey
  platform: FinalEnrollmentPlatform
  cohortId: string
  appBuild: string
  initialAuth: AccountAuth
  freshAuth: AccountAuth
  freshIssued: IssuedSession
  passkeyCredentialId: string | null
  attempt: Extract<StageMigrationStartResult, { ok: true }>
  stageAt: number
  readyAtMs: number
  eligibleInput: FinalEnrollmentEligibilityInput
}

/**
 * Sets up a complete realistic staged + reserved + 1021s-drained enrollment
 * fixture for `ios`, `android`, or `web`:
 * - Phone (`ios`/`android`): opens attested session at T0, stages, reserves,
 *   advances DB clock past 1021s, then opens a fresh re-attested renewal
 *   session after the drain.
 * - Web (`web`): opens web session at T0 with a seeded passkey, stages,
 *   reserves, advances DB clock past 1021s, then performs an explicit fresh
 *   passkey step-up (`step_up_at` strictly after web open and after drain).
 */
const setupStagedAndDrainedFixture = async (options?: {
  platform?: FinalEnrollmentPlatform
  cohortId?: string
  appBuild?: string
  deviceMode?: 'returning_device' | 'clean_device_restore'
  extraMembers?: Array<{
    accountId: string
    priorData: boolean
    isCanary: boolean
    platform: ContinuityPlatform
    appBuild: string
  }>
}): Promise<DrainedFixture> => {
  const platform = options?.platform ?? 'ios'
  const appBuild = options?.appBuild ?? DEFAULT_BUILD
  const deviceMode = options?.deviceMode ?? 'returning_device'
  const stageAt = BASE_NOW
  setDbClockMs(stageAt)

  const { accountId, key } = await createTestAccount()
  const passkeyCredentialId =
    platform === 'web' ? await seedPasskey(accountId, stageAt - 1_000) : null

  const initial = await createRealSessionWithAuth({
    accountId,
    accountPub: key.publicKey,
    platform,
    method: platform === 'web' ? 'passkey' : 'attestation',
    stepUpCredentialId: passkeyCredentialId,
    now: stageAt,
  })

  const cohortId = await setupActiveCohort({
    cohortId: options?.cohortId ?? DEFAULT_COHORT,
    members: [
      {
        accountId,
        priorData: true,
        isCanary: true,
        platform,
        appBuild,
      },
      ...(options?.extraMembers ?? []),
    ],
    now: stageAt,
  })

  const staged = await stageAccountEnrollmentAttempt(h.env, {
    auth: initial.auth,
    idempotencyKey: `stage-${platform}-1`,
    deviceMode,
    appBuild,
    now: stageAt,
  })
  if (!staged.ok) throw new Error(`staging failed: ${staged.code}`)

  const reserved = await reserveAccountProofGuard(h.env, {
    auth: initial.auth,
    appBuild,
    attemptId: staged.attemptId,
    challenge: staged.challenge,
    now: stageAt,
  })
  expect(reserved).toMatchObject({
    ok: true,
    status: 'draining',
    created: true,
  })

  // Advance past the strict 1021s D1 drain while remaining well inside the 1921s attempt window.
  const readyAtMs = stageAt + DRAIN_AFTER_MS + 5_000
  setDbClockMs(readyAtMs)

  let freshAuth: AccountAuth
  let freshIssued: IssuedSession
  if (platform === 'web') {
    // Explicit fresh passkey step-up occurring strictly after web open (`step_up_at > created_at`).
    await stepUpUpdate(
      accountsDb(h.env.ACCOUNTS_DB!),
      {
        accountId,
        sessionId: initial.auth.sessionId,
        credentialId: passkeyCredentialId!,
      },
      readyAtMs
    )
    freshAuth = { ...initial.auth, proofGuard: true }
    freshIssued = initial.issued
  } else {
    const renewed = await createRealSessionWithAuth({
      accountId,
      accountPub: key.publicKey,
      platform,
      method: 'attestation',
      renews: initial.auth.sessionId,
      proofGuard: true,
      now: readyAtMs,
    })
    freshAuth = renewed.auth
    freshIssued = renewed.issued
  }

  const eligibleInput: FinalEnrollmentEligibilityInput = {
    auth: freshAuth,
    accountId,
    accountPub: key.publicKey,
    keyEpoch: 0,
    cohortId,
    attemptId: staged.attemptId,
    challenge: staged.challenge,
    platform,
    appBuild,
    now: readyAtMs + 1_000,
  }

  return {
    accountId,
    key,
    platform,
    cohortId,
    appBuild,
    initialAuth: initial.auth,
    freshAuth,
    freshIssued,
    passkeyCredentialId,
    attempt: staged,
    stageAt,
    readyAtMs,
    eligibleInput,
  }
}

beforeEach(async () => {
  h = await createHarness()
  setDbClockMs(BASE_NOW)
  initSyntheticCommitTable()
})

describe('finalEnrollmentEligibleSql', () => {
  describe('valid staged and drained paths & reservation polling continuity', () => {
    it.each(['ios', 'android'] as const)(
      '%s: completes stage -> reserve -> poll -> 1021s drain -> re-attestation -> guarded commit',
      async (platform) => {
        const fx = await setupStagedAndDrainedFixture({ platform })

        // Superseded pre-drain session must fail closed even after drain.
        expect(
          (
            await attemptGuardedInsert(
              { ...fx.eligibleInput, auth: fx.initialAuth },
              'stale-pre-drain-phone'
            )
          ).written
        ).toBe(false)

        // Freshly re-attested phone session after drain passes guarded INSERT.
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, `${platform}-started`))
            .written
        ).toBe(true)

        // Also passes when attempt is in `verifying` status and when optional `platform` is omitted.
        await continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityAttempts)
          .set({ status: 'verifying' })
          .where(sql`${continuityAttempts.id} = ${fx.attempt.attemptId}`)

        const withoutOptionalPlatform: FinalEnrollmentEligibilityInput = {
          auth: fx.freshAuth,
          accountId: fx.accountId,
          accountPub: fx.key.publicKey,
          keyEpoch: 0,
          cohortId: fx.cohortId,
          attemptId: fx.attempt.attemptId,
          challenge: fx.attempt.challenge,
          appBuild: fx.appBuild,
          now: fx.readyAtMs + 2_000,
        }
        expect(
          (
            await attemptGuardedInsert(
              withoutOptionalPlatform,
              `${platform}-verifying`
            )
          ).written
        ).toBe(true)

        // Guarded UPDATE ... WHERE also composes cleanly.
        const updated = await accountsDb(h.env.ACCOUNTS_DB!)
          .update(syntheticFinalEnrollmentLog)
          .set({ note: `${platform}-updated` })
          .where(
            sql`${syntheticFinalEnrollmentLog.note} = ${`${platform}-verifying`}
              AND ${finalEnrollmentEligibleSql(withoutOptionalPlatform)}`
          )
        expect(changes(updated)).toBe(1)

        // Dormant guarantee: `account_proofs` was never written.
        expect(committedProofRows()).toHaveLength(0)
        expect(syntheticRows().map((r) => r.note)).toEqual([
          `${platform}-started`,
          `${platform}-updated`,
        ])
      }
    )

    it('web: real HTTP passkeys/assert step-up strictly after web open succeeds after drain while polling stays step-up-free', async () => {
      const baseNow = Date.now()
      vi.useFakeTimers()
      try {
        vi.setSystemTime(baseNow)
        setDbClockMs(baseNow)

        const client = new PasskeyClient((method, path, body, headers) =>
          requestJson(app, h.env, method, path, body, headers)
        )
        const phone = await openTestSession(app, h.env)
        const { added, passkey } = await client.register(phone)
        expect(added.status).toBe(200)

        // Open a web session via real HTTP passkey sign-in.
        const { assert } = await client.signIn(passkey)
        expect(assert.status).toBe(200)
        const { reply } = await client.openWeb(phone.key, assert.body.ticket)
        expect(reply.status).toBe(201)
        const webSession = { key: phone.key, ...reply.body }

        const keys = (await accessTokenKeys(h.env))!
        const webClaims = await verifyAccessToken(
          keys,
          webSession.accessToken,
          baseNow
        )
        expect(webClaims).not.toBeNull()
        const webAuth: AccountAuth = {
          accountId: webClaims!.accountId,
          sessionId: webClaims!.sessionId,
          platform: webClaims!.platform,
          keyEpoch: webClaims!.keyEpoch,
        }

        const cohortId = await setupActiveCohort({
          members: [
            {
              accountId: phone.accountId,
              priorData: true,
              isCanary: true,
              platform: 'web',
              appBuild: DEFAULT_BUILD,
            },
          ],
          now: baseNow,
        })

        // Stage and reserve with fresh web session.
        const staged = await stageAccountEnrollmentAttempt(h.env, {
          auth: webAuth,
          idempotencyKey: 'web-http-flow-1',
          deviceMode: 'returning_device',
          appBuild: DEFAULT_BUILD,
          now: baseNow,
        })
        if (!staged.ok) throw new Error(staged.code)

        const firstReserve = await reserveAccountProofGuard(h.env, {
          auth: webAuth,
          appBuild: DEFAULT_BUILD,
          attemptId: staged.attemptId,
          challenge: staged.challenge,
          now: baseNow,
        })
        expect(firstReserve).toMatchObject({
          ok: true,
          status: 'draining',
          created: true,
        })

        // Advance past the 300s web step-up window and past the 1021s drain.
        const afterDrain = baseNow + DRAIN_AFTER_MS + 5_000
        vi.setSystemTime(afterDrain)
        setDbClockMs(afterDrain)

        // Reservation readiness polling MUST still work without fresh web step-up.
        const polled = await reserveAccountProofGuard(h.env, {
          auth: webAuth,
          appBuild: DEFAULT_BUILD,
          attemptId: staged.attemptId,
          challenge: staged.challenge,
          now: afterDrain,
        })
        expect(polled).toMatchObject({
          ok: true,
          status: 'ready',
          created: false,
          retryAfterSeconds: 0,
        })

        const baseInput: FinalEnrollmentEligibilityInput = {
          auth: webAuth,
          accountId: phone.accountId,
          accountPub: phone.key.publicKey,
          keyEpoch: 0,
          cohortId,
          attemptId: staged.attemptId,
          challenge: staged.challenge,
          platform: 'web',
          appBuild: DEFAULT_BUILD,
          now: afterDrain,
        }

        // Stale initial web open fails final enrollment eligibility.
        expect((await attemptGuardedInsert(baseInput, 'web-stale')).written).toBe(
          false
        )

        // Sliding web session refresh does NOT grant final enrollment freshness.
        const refreshed = await refreshSession(
          accountsDb(h.env.ACCOUNTS_DB!),
          refreshKeys(keys),
          parseRefreshToken(webSession.refreshToken)!,
          afterDrain
        )
        expect('issued' in refreshed).toBe(true)
        expect(
          (await attemptGuardedInsert(baseInput, 'web-refreshed-only')).written
        ).toBe(false)

        // Explicit fresh HTTP POST /passkeys/assert step-up strictly after web open!
        const stepUpAt = afterDrain + 2_000
        vi.setSystemTime(stepUpAt)
        setDbClockMs(stepUpAt)
        const stepped = await client.stepUp(
          {
            ...webSession,
            accessToken:
              'issued' in refreshed
                ? (
                    await signAccessToken(
                      keys,
                      {
                        accountId: refreshed.issued.session.accountId,
                        sessionId: refreshed.issued.session.id,
                        platform: refreshed.issued.session.platform,
                        keyEpoch: refreshed.issued.session.keyEpoch,
                        proofGuard: true,
                        sessionExpiresAt: refreshed.issued.session.expiresAt,
                      },
                      stepUpAt
                    )
                  ).accessToken
                : webSession.accessToken,
          },
          passkey
        )
        expect(stepped.assert.status).toBe(200)

        // Verify step_up_at is strictly greater than web session created_at.
        const sessRow = h
          .accountsDb!.db.prepare(
            'SELECT created_at, step_up_at, step_up_credential_id FROM account_sessions WHERE id = ?'
          )
          .get(webAuth.sessionId) as {
          created_at: number
          step_up_at: number
          step_up_credential_id: string
        }
        expect(sessRow.step_up_at).toBeGreaterThan(sessRow.created_at)
        expect(sessRow.step_up_credential_id).toBe(passkey.credentialId)

        // Now final enrollment eligibility passes!
        expect(
          (
            await attemptGuardedInsert(
              { ...baseInput, now: stepUpAt + 1_000 },
              'web-post-assert-stepup'
            )
          ).written
        ).toBe(true)

        // Removing the passkey immediately invalidates eligibility.
        const freshPhoneToken = (
          await signAccessToken(
            keys,
            {
              accountId: phone.accountId,
              sessionId: phone.sessionId,
              platform: 'dev',
              keyEpoch: 0,
              proofGuard: true,
              sessionExpiresAt: stepUpAt + 60_000,
            },
            stepUpAt + 1_500
          )
        ).accessToken
        expect(
          (
            await client.remove(
              { ...phone, accessToken: freshPhoneToken },
              passkey.credentialId
            )
          ).status
        ).toBe(200)
        expect(
          (
            await attemptGuardedInsert(
              { ...baseInput, now: stepUpAt + 2_000 },
              'web-after-passkey-remove'
            )
          ).written
        ).toBe(false)

        expect(committedProofRows()).toHaveLength(0)
        expect(syntheticRows().map((r) => r.note)).toEqual([
          'web-post-assert-stepup',
        ])
      } finally {
        vi.useRealTimers()
      }
    })

    it('web recovery open requires explicit fresh passkeys/assert step-up strictly after open', async () => {
      const baseNow = Date.now()
      vi.useFakeTimers()
      try {
        vi.setSystemTime(baseNow)
        setDbClockMs(baseNow)

        const client = new PasskeyClient((method, path, body, headers) =>
          requestJson(app, h.env, method, path, body, headers)
        )
        const phone = await openTestSession(app, h.env)
        const { added, passkey } = await client.register(phone)
        expect(added.status).toBe(200)

        const { ticket } = await issueTicket(
          h.env,
          { kind: 'recovery', accountId: phone.accountId },
          baseNow
        )
        const { reply } = await client.openWeb(phone.key, ticket)
        expect(reply.status).toBe(201)
        const webSession = { key: phone.key, ...reply.body }
        const keys = (await accessTokenKeys(h.env))!
        const claims = await verifyAccessToken(
          keys,
          webSession.accessToken,
          baseNow
        )
        const webAuth: AccountAuth = {
          accountId: claims!.accountId,
          sessionId: claims!.sessionId,
          platform: claims!.platform,
          keyEpoch: claims!.keyEpoch,
        }

        const cohortId = await setupActiveCohort({
          members: [
            {
              accountId: phone.accountId,
              priorData: true,
              isCanary: true,
              platform: 'web',
              appBuild: DEFAULT_BUILD,
            },
          ],
          now: baseNow,
        })

        // Seed an already-drained guard row before this attempt (e.g. from an abandoned attempt).
        setDbClockMs(baseNow - DRAIN_AFTER_MS)
        await accountsDb(h.env.ACCOUNTS_DB!)
          .insert(accountProofGuards)
          .values({ accountId: phone.accountId })
        setDbClockMs(baseNow)

        const staged = await stageAccountEnrollmentAttempt(h.env, {
          auth: webAuth,
          idempotencyKey: 'web-recovery-1',
          deviceMode: 'clean_device_restore',
          appBuild: DEFAULT_BUILD,
          now: baseNow,
        })
        if (!staged.ok) throw new Error(staged.code)

        // Recovery open has no step_up_credential_id -> fails closed even with drained guard.
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: webAuth,
                accountId: phone.accountId,
                accountPub: phone.key.publicKey,
                keyEpoch: 0,
                cohortId,
                attemptId: staged.attemptId,
                challenge: staged.challenge,
                platform: 'web',
                appBuild: DEFAULT_BUILD,
                now: baseNow + 1_000,
              },
              'recovery-open-no-stepup'
            )
          ).written
        ).toBe(false)

        // Explicit fresh passkeys/assert strictly after web open succeeds.
        const stepUpAt = baseNow + 5_000
        vi.setSystemTime(stepUpAt)
        setDbClockMs(stepUpAt)
        const stepped = await client.stepUp(webSession, passkey)
        expect(stepped.assert.status).toBe(200)

        expect(
          (
            await attemptGuardedInsert(
              {
                auth: webAuth,
                accountId: phone.accountId,
                accountPub: phone.key.publicKey,
                keyEpoch: 0,
                cohortId,
                attemptId: staged.attemptId,
                challenge: staged.challenge,
                platform: 'web',
                appBuild: DEFAULT_BUILD,
                now: stepUpAt + 1_000,
              },
              'recovery-open-with-stepup'
            )
          ).written
        ).toBe(true)

        expect(syntheticRows().map((r) => r.note)).toEqual([
          'recovery-open-with-stepup',
        ])
      } finally {
        vi.useRealTimers()
      }
    })

    it('web delayed passkey redemption and same-ms step-up fail already-drained final eligibility until strictly later explicit passkeys/assert', async () => {
      const assertAt = Date.now()
      vi.useFakeTimers()
      try {
        vi.setSystemTime(assertAt)
        setDbClockMs(assertAt)

        const client = new PasskeyClient((method, path, body, headers) =>
          requestJson(app, h.env, method, path, body, headers)
        )
        const phone = await openTestSession(app, h.env)
        const { added, passkey } = await client.register(phone)
        expect(added.status).toBe(200)

        const cohortId = await setupActiveCohort({
          members: [
            {
              accountId: phone.accountId,
              priorData: true,
              isCanary: true,
              platform: 'web',
              appBuild: DEFAULT_BUILD,
            },
          ],
          now: assertAt,
        })

        // Seed an already-drained immutable guard row before the web session opens.
        setDbClockMs(assertAt - DRAIN_AFTER_MS)
        await accountsDb(h.env.ACCOUNTS_DB!)
          .insert(accountProofGuards)
          .values({ accountId: phone.accountId })
        setDbClockMs(assertAt)

        // 1. Assert passkey at T0, then delay ticket redemption by 60 seconds (within ticket TTL).
        const { assert } = await client.signIn(passkey)
        expect(assert.status).toBe(200)

        const openAt = assertAt + 60_000
        vi.setSystemTime(openAt)
        setDbClockMs(openAt)
        const { reply } = await client.openWeb(phone.key, assert.body.ticket)
        expect(reply.status).toBe(201)
        const webSession = { key: phone.key, ...reply.body }

        const keys = (await accessTokenKeys(h.env))!
        const claims = await verifyAccessToken(
          keys,
          webSession.accessToken,
          openAt
        )
        expect(claims).not.toBeNull()
        const webAuth: AccountAuth = {
          accountId: claims!.accountId,
          sessionId: claims!.sessionId,
          platform: claims!.platform,
          keyEpoch: claims!.keyEpoch,
          ...(claims!.proofGuard ? { proofGuard: true as const } : {}),
        }

        // Ordinary staging and readiness polling remain unchanged and succeed on the freshly opened web session.
        const staged = await stageAccountEnrollmentAttempt(h.env, {
          auth: webAuth,
          idempotencyKey: 'web-delayed-redemption-1',
          deviceMode: 'returning_device',
          appBuild: DEFAULT_BUILD,
          now: openAt,
        })
        if (!staged.ok) throw new Error(staged.code)

        const polled = await reserveAccountProofGuard(h.env, {
          auth: webAuth,
          appBuild: DEFAULT_BUILD,
          attemptId: staged.attemptId,
          challenge: staged.challenge,
          now: openAt,
        })
        expect(polled).toMatchObject({
          ok: true,
          status: 'ready',
          created: false,
          retryAfterSeconds: 0,
        })

        const inputAt = (now: number): FinalEnrollmentEligibilityInput => ({
          auth: webAuth,
          accountId: phone.accountId,
          accountPub: phone.key.publicKey,
          keyEpoch: 0,
          cohortId,
          attemptId: staged.attemptId,
          challenge: staged.challenge,
          platform: 'web',
          appBuild: DEFAULT_BUILD,
          now,
        })

        // Delayed passkey redemption sets step_up_at = created_at -> MUST fail already-drained final eligibility!
        expect(
          (await attemptGuardedInsert(inputAt(openAt), 'delayed-open-at-0ms'))
            .written
        ).toBe(false)
        expect(
          (
            await attemptGuardedInsert(
              inputAt(openAt + 1_000),
              'delayed-open-at-1s'
            )
          ).written
        ).toBe(false)

        // 2. Explicit POST /passkeys/assert at the EXACT same millisecond as web open (`step_up_at === created_at`):
        //    MUST still fail closed!
        const sameMsStep = await client.stepUp(webSession, passkey)
        expect(sameMsStep.assert.status).toBe(200)
        const sameMsRow = h
          .accountsDb!.db.prepare(
            'SELECT created_at, step_up_at FROM account_sessions WHERE id = ?'
          )
          .get(webAuth.sessionId) as { created_at: number; step_up_at: number }
        expect(sameMsRow.step_up_at).toBe(sameMsRow.created_at)

        expect(
          (await attemptGuardedInsert(inputAt(openAt), 'same-ms-stepup-at-0ms'))
            .written
        ).toBe(false)
        expect(
          (
            await attemptGuardedInsert(
              inputAt(openAt + 1_000),
              'same-ms-stepup-at-1s'
            )
          ).written
        ).toBe(false)

        // 3. Explicit POST /passkeys/assert strictly later (`openAt + 1` ms, `step_up_at > created_at`): SUCCEEDS!
        const strictlyLaterAt = openAt + 1
        vi.setSystemTime(strictlyLaterAt)
        setDbClockMs(strictlyLaterAt)
        const laterStep = await client.stepUp(webSession, passkey)
        expect(laterStep.assert.status).toBe(200)
        const laterRow = h
          .accountsDb!.db.prepare(
            'SELECT created_at, step_up_at FROM account_sessions WHERE id = ?'
          )
          .get(webAuth.sessionId) as { created_at: number; step_up_at: number }
        expect(laterRow.step_up_at).toBeGreaterThan(laterRow.created_at)

        expect(
          (
            await attemptGuardedInsert(
              inputAt(strictlyLaterAt),
              'strictly-later-stepup'
            )
          ).written
        ).toBe(true)

        expect(committedProofRows()).toHaveLength(0)
        expect(syntheticRows().map((r) => r.note)).toEqual([
          'strictly-later-stepup',
        ])
      } finally {
        vi.useRealTimers()
      }
    })

    it('allows retry attempt #2 after an abandoned/timed-out attempt #1 left an already-drained guard row', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })

      // Advance past attempt #1's 1921s deadline so attempt #1 expires.
      const retryAt = fx.stageAt + ACCOUNT_ENROLLMENT_ATTEMPT_TIMEOUT_MS + 5_000
      setDbClockMs(retryAt)

      // Freshly re-attested phone session stages attempt #2.
      const retrySession = await createRealSessionWithAuth({
        accountId: fx.accountId,
        accountPub: fx.key.publicKey,
        platform: 'ios',
        method: 'attestation',
        renews: fx.freshAuth.sessionId,
        proofGuard: true,
        now: retryAt,
      })

      const retryStaged = await stageAccountEnrollmentAttempt(h.env, {
        auth: retrySession.auth,
        idempotencyKey: 'stage-ios-retry-2',
        deviceMode: 'returning_device',
        appBuild: fx.appBuild,
        now: retryAt,
      })
      if (!retryStaged.ok) throw new Error(retryStaged.code)
      expect(retryStaged.attemptNumber).toBe(2)

      // Old timed-out attempt #1 fails closed.
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: retrySession.auth,
              now: retryAt + 1_000,
            },
            'attempt-1-stale'
          )
        ).written
      ).toBe(false)

      // Current attempt #2 reuses the already-drained immutable guard and succeeds.
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: retrySession.auth,
              attemptId: retryStaged.attemptId,
              challenge: retryStaged.challenge,
              now: retryAt + 1_000,
            },
            'attempt-2-valid'
          )
        ).written
      ).toBe(true)

      expect(syntheticRows().map((r) => r.note)).toEqual(['attempt-2-valid'])
    })
  })

  describe('immutable account_proof_guards drain using strict D1 unixepoch()', () => {
    it('enforces missing guard, other-account guard, 1020s equality block, 1021s ready, and DB-clock authority over JS now', async () => {
      const { accountId, key } = await createTestAccount()
      const other = await createTestAccount()
      const stageAt = BASE_NOW
      setDbClockMs(stageAt)

      const cohortId = await setupActiveCohort({
        members: [
          {
            accountId,
            priorData: true,
            isCanary: true,
            platform: 'ios',
            appBuild: DEFAULT_BUILD,
          },
        ],
        now: stageAt,
      })

      const initial = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: stageAt,
      })

      const staged = await stageAccountEnrollmentAttempt(h.env, {
        auth: initial.auth,
        idempotencyKey: 'drain-boundary-1',
        deviceMode: 'returning_device',
        appBuild: DEFAULT_BUILD,
        now: stageAt,
      })
      if (!staged.ok) throw new Error(staged.code)

      const inputAt = (auth: AccountAuth, now: number) => ({
        auth,
        accountId,
        accountPub: key.publicKey,
        keyEpoch: 0,
        cohortId,
        attemptId: staged.attemptId,
        challenge: staged.challenge,
        platform: 'ios' as const,
        appBuild: DEFAULT_BUILD,
        now,
      })

      // 1. No guard row at all -> fails closed even with fresh session.
      expect(
        (await attemptGuardedInsert(inputAt(initial.auth, stageAt), 'no-guard'))
          .written
      ).toBe(false)

      // 2. Drained guard row belonging to a different account -> still fails closed.
      setDbClockMs(stageAt - DRAIN_AFTER_MS)
      await accountsDb(h.env.ACCOUNTS_DB!)
        .insert(accountProofGuards)
        .values({ accountId: other.accountId })
      setDbClockMs(stageAt)
      expect(
        (
          await attemptGuardedInsert(
            inputAt(initial.auth, stageAt),
            'other-account-guard'
          )
        ).written
      ).toBe(false)

      // 3. Reserve guard at T0 = stageAt (unixepoch = reservedAt).
      const reserved = await reserveAccountProofGuard(h.env, {
        auth: initial.auth,
        appBuild: DEFAULT_BUILD,
        attemptId: staged.attemptId,
        challenge: staged.challenge,
        now: stageAt,
      })
      if (!reserved.ok) throw new Error(reserved.code)
      const reservedAtMs = reserved.reservedAt * 1_000

      // At 0s, 1019s, and exact 1020s equality boundary (with fresh renewed phone session): MUST fail closed.
      const at1020Ms = reservedAtMs + ACCOUNT_PROOF_DRAIN_SECONDS * 1_000
      const renewedAt1020 = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        renews: initial.auth.sessionId,
        proofGuard: true,
        now: at1020Ms,
      })

      setDbClockMs(reservedAtMs)
      expect(
        (
          await attemptGuardedInsert(
            inputAt(renewedAt1020.auth, at1020Ms),
            'at-0s'
          )
        ).written
      ).toBe(false)

      setDbClockMs(at1020Ms - 1_000)
      expect(
        (
          await attemptGuardedInsert(
            inputAt(renewedAt1020.auth, at1020Ms),
            'at-1019s'
          )
        ).written
      ).toBe(false)

      setDbClockMs(at1020Ms)
      expect(
        (
          await attemptGuardedInsert(
            inputAt(renewedAt1020.auth, at1020Ms),
            'at-1020s-equality'
          )
        ).written
      ).toBe(false)

      // Clock skew: JS `now` is 1025s after reservation while D1 `unixepoch()` is still at 1020s -> MUST fail closed!
      expect(
        (
          await attemptGuardedInsert(
            inputAt(renewedAt1020.auth, at1020Ms + 5_000),
            'js-ahead-of-db-clock'
          )
        ).written
      ).toBe(false)

      // At 1021s (strict inequality `reserved_at + 1020 < unixepoch()`): SUCCEEDS!
      const at1021Ms = at1020Ms + 1_000
      setDbClockMs(at1021Ms)
      expect(
        (
          await attemptGuardedInsert(
            inputAt(renewedAt1020.auth, at1021Ms),
            'at-1021s-ready'
          )
        ).written
      ).toBe(true)

      expect(syntheticRows().map((r) => r.note)).toEqual(['at-1021s-ready'])
    })

    it('fails closed on corrupted non-positive or non-integer reserved_at values', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      // Bypass migration 0012's immutability trigger only via trigger drop in synthetic test DB to simulate corrupt rows.
      h.accountsDb!.db.exec('DROP TRIGGER account_proof_guard_immutable')

      for (const badReservedAt of [
        0,
        -100,
        'not-a-number',
        1750000000.5,
        dbClockSeconds + 60,
      ]) {
        h.accountsDb!.db
          .prepare(
            'UPDATE account_proof_guards SET reserved_at = ? WHERE account_id = ?'
          )
          .run(badReservedAt, fx.accountId)
        expect(
          (
            await attemptGuardedInsert(
              fx.eligibleInput,
              `bad-reserved-${String(badReservedAt)}`
            )
          ).written
        ).toBe(false)
      }
      expect(syntheticRows()).toHaveLength(0)
    })
  })

  describe('exact binding, rollout guards, non-recovery, build floors, and uncommitted v1 checks', () => {
    it('rejects wrong accountId, accountPub, retired key, keyEpoch, cohortId, attemptId, challenge, platform, and appBuild', async () => {
      const other = await createTestAccount()
      const fx = await setupStagedAndDrainedFixture({
        platform: 'ios',
        extraMembers: [
          {
            accountId: other.accountId,
            priorData: true,
            isCanary: true,
            platform: 'ios',
            appBuild: DEFAULT_BUILD,
          },
        ],
      })

      // Wrong accountId (mismatched with auth.accountId).
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, accountId: other.accountId },
            'wrong-accountId'
          )
        ).written
      ).toBe(false)

      // Wrong Ed25519 accountPub (another valid 32-byte key).
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, accountPub: other.key.publicKey },
            'wrong-accountPub'
          )
        ).written
      ).toBe(false)

      // Wrong keyEpoch (mismatched with auth and DB).
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, keyEpoch: 1 },
            'wrong-keyEpoch'
          )
        ).written
      ).toBe(false)
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: { ...fx.freshAuth, keyEpoch: 1 },
              keyEpoch: 1,
            },
            'wrong-keyEpoch-both'
          )
        ).written
      ).toBe(false)

      // Wrong cohortId.
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, cohortId: 'other-cohort-9' },
            'wrong-cohortId'
          )
        ).written
      ).toBe(false)

      // Wrong attemptId.
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, attemptId: 'wrong_attempt_id_123456' },
            'wrong-attemptId'
          )
        ).written
      ).toBe(false)

      // Wrong challenge.
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              challenge: 'wrong_challenge_nonce_1234567890',
            },
            'wrong-challenge'
          )
        ).written
      ).toBe(false)

      // Wrong platform assertion (mismatched with auth.platform).
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, platform: 'android' },
            'wrong-platform-opt'
          )
        ).written
      ).toBe(false)
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: { ...fx.freshAuth, platform: 'android' },
              platform: 'android',
            },
            'wrong-platform-auth'
          )
        ).written
      ).toBe(false)

      // Wrong appBuild (differs from staged `1.50.0+1`, even when higher).
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, appBuild: '1.51.0+1' },
            'wrong-appBuild-higher'
          )
        ).written
      ).toBe(false)

      // Raw build mismatch with identical sort key (`1.50.0` vs `1.50.0+0`).
      h.accountsDb!.db
        .prepare(
          "UPDATE continuity_attempts SET app_build = '1.50.0+0', app_build_sort_key = '000001.000050.000000+000000000' WHERE id = ?"
        )
        .run(fx.attempt.attemptId)
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, appBuild: '1.50.0' },
            'same-sortkey-raw-mismatch'
          )
        ).written
      ).toBe(false)

      // Restore build and verify retired account key check blocks even if account_pub appears in retired_account_keys.
      h.accountsDb!.db
        .prepare(
          "UPDATE continuity_attempts SET app_build = ?, app_build_sort_key = '000001.000050.000000+000000001' WHERE id = ?"
        )
        .run(DEFAULT_BUILD, fx.attempt.attemptId)
      await accountsDb(h.env.ACCOUNTS_DB!).insert(retiredAccountKeys).values({
        accountPub: fx.key.publicKey,
        accountId: fx.accountId,
        keyEpoch: 0,
        retiredAt: new Date(fx.readyAtMs),
      })
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'retired-account-pub'))
          .written
      ).toBe(false)

      expect(syntheticRows()).toHaveLength(0)
    })

    it('rejects recovery attempts (`is_recovery = 1`) even when rollout is active and guard is drained', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })

      // Mark attempt #1 failed so we can legitimately start a recovery attempt via beginRecoveryVerificationAttempt.
      const contDb = continuityDb(h.env.ACCOUNTS_DB!)
      await contDb
        .update(continuityAttempts)
        .set({ status: 'failed', completedAt: new Date(fx.readyAtMs) })
        .where(sql`${continuityAttempts.id} = ${fx.attempt.attemptId}`)
      await contDb
        .update(continuityAssignments)
        .set({ outcome: 'failed' })
        .where(sql`${continuityAssignments.accountId} = ${fx.accountId}`)

      const recovery = await beginRecoveryVerificationAttempt(h.env, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        accountId: fx.accountId,
        idempotencyKey: 'recovery-attempt-1',
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 0,
        platform: 'ios',
        appBuild: fx.appBuild,
        now: fx.readyAtMs + 1_000,
      })
      if (!recovery.ok) throw new Error(recovery.code)

      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              attemptId: recovery.attemptId,
              challenge: recovery.challenge,
              now: fx.readyAtMs + 2_000,
            },
            'recovery-attempt'
          )
        ).written
      ).toBe(false)
      expect(syntheticRows()).toHaveLength(0)
    })

    it('rejects disabled, paused, unfrozen, incident-blocked, and build-floor-blocked rollout states', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      const db = h.accountsDb!.db

      // Helper to restore valid rollout & cohort rows between sub-checks.
      const snapshotRollout = db
        .prepare('SELECT * FROM continuity_rollout_state WHERE id = 1')
        .get() as Record<string, unknown>
      const snapshotCohort = db
        .prepare('SELECT * FROM continuity_cohorts WHERE cohort_id = ?')
        .get(fx.cohortId) as Record<string, unknown>

      const restoreState = () => {
        db.prepare(
          `UPDATE continuity_rollout_state SET
            status = ?, active_cohort_id = ?, population_frozen_at = ?,
            eligible_with_data_population = ?, min_app_build = ?, min_app_build_sort_key = ?,
            pause_reason = ?, paused_at = ?, pause_incident_id = ?, pause_first_incident_id = ?,
            sticky_incident_total = ?
           WHERE id = 1`
        ).run(
          snapshotRollout.status,
          snapshotRollout.active_cohort_id,
          snapshotRollout.population_frozen_at,
          snapshotRollout.eligible_with_data_population,
          snapshotRollout.min_app_build,
          snapshotRollout.min_app_build_sort_key,
          snapshotRollout.pause_reason,
          snapshotRollout.paused_at,
          snapshotRollout.pause_incident_id,
          snapshotRollout.pause_first_incident_id,
          snapshotRollout.sticky_incident_total
        )
        db.prepare(
          `UPDATE continuity_cohorts SET status = ?, frozen_at = ?, frozen_member_count = ? WHERE cohort_id = ?`
        ).run(
          snapshotCohort.status,
          snapshotCohort.frozen_at,
          snapshotCohort.frozen_member_count,
          fx.cohortId
        )
        db.prepare('DELETE FROM continuity_remediations').run()
        db.prepare('DELETE FROM continuity_incidents').run()
        db.prepare(
          'UPDATE continuity_attempts SET remediation_watermark = 0 WHERE id = ?'
        ).run(fx.attempt.attemptId)
      }

      const mutations: Array<{ name: string; run: () => void }> = [
        {
          name: 'rollout-disabled',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET status = 'disabled' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'rollout-paused',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET status = 'paused', pause_reason = 'manual', paused_at = ? WHERE id = 1"
              )
              .run(fx.readyAtMs),
        },
        {
          name: 'population-unfrozen',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_rollout_state SET population_frozen_at = NULL WHERE id = 1'
              )
              .run(),
        },
        {
          name: 'population-zero',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_rollout_state SET eligible_with_data_population = 0 WHERE id = 1'
              )
              .run(),
        },
        {
          name: 'residual-pause-reason',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET pause_reason = 'manual' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'residual-paused-at',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_rollout_state SET paused_at = ? WHERE id = 1'
              )
              .run(fx.readyAtMs),
        },
        {
          name: 'residual-pause-incident-id',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_rollout_state SET pause_incident_id = 1 WHERE id = 1'
              )
              .run(),
        },
        {
          name: 'residual-pause-first-incident-id',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_rollout_state SET pause_first_incident_id = 1 WHERE id = 1'
              )
              .run(),
        },
        {
          name: 'cohort-frozen-not-active',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_cohorts SET status = 'frozen' WHERE cohort_id = ?"
              )
              .run(fx.cohortId),
        },
        {
          name: 'cohort-completed',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_cohorts SET status = 'completed' WHERE cohort_id = ?"
              )
              .run(fx.cohortId),
        },
        {
          name: 'cohort-unfrozen',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_cohorts SET frozen_at = NULL WHERE cohort_id = ?'
              )
              .run(fx.cohortId),
        },
        {
          name: 'cohort-zero-members',
          run: () =>
            db
              .prepare(
                'UPDATE continuity_cohorts SET frozen_member_count = 0 WHERE cohort_id = ?'
              )
              .run(fx.cohortId),
        },
        {
          name: 'build-floor-above-staged',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+2', min_app_build_sort_key = '000001.000050.000000+000000002' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-missing-sort-key',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+1', min_app_build_sort_key = NULL WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-empty-sort-key',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+1', min_app_build_sort_key = '' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-non-canonical-sort-key',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+1', min_app_build_sort_key = '1.50.0+1' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-integer-sort-key',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+1', min_app_build_sort_key = 0 WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-extra-char-sort-key',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+1', min_app_build_sort_key = '000001.000050.000000+000000001x' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-sort-key-without-min-build',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = NULL, min_app_build_sort_key = '000001.000050.000000+000000001' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'build-floor-empty-min-build',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_rollout_state SET min_app_build = '', min_app_build_sort_key = '000001.000050.000000+000000001' WHERE id = 1"
              )
              .run(),
        },
        {
          name: 'unacknowledged-incident',
          run: () =>
            db
              .prepare(
                `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at)
                 VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-dedup-1', 1, ?)`
              )
              .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs),
        },
        {
          name: 'acknowledged-but-unremediated-incident',
          run: () =>
            db
              .prepare(
                `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
                 VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-dedup-2', 1, ?, ?, 'ack_ok')`
              )
              .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs),
        },
        ...([
          { label: 'zero', val: 0 },
          { label: 'negative', val: -5 },
          { label: 'text', val: 'not-a-ts' },
          { label: 'real', val: 1760000000000.5 },
        ] as const).map(({ label, val }) => ({
          name: `incident-malformed-acknowledged-at-${label}`,
          run: () => {
            const ins = db
              .prepare(
                `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
                 VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, ?, 1, ?, ?, 'ack_ok')`
              )
              .run(
                fx.cohortId,
                DEFAULT_BUILD,
                `inc-bad-ack-${label}`,
                fx.readyAtMs,
                val
              )
            const rem = db
              .prepare(
                `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
                 VALUES (?, 'fix_1', ?, '000001.000050.000000+000000001', ?)`
              )
              .run(ins.lastInsertRowid, DEFAULT_BUILD, fx.readyAtMs)
            db.prepare(
              'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
            ).run(rem.lastInsertRowid, fx.attempt.attemptId)
          },
        })),
        {
          name: 'incident-malformed-remediated-at-text',
          run: () => {
            const ins = db
              .prepare(
                `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
                 VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-bad-rem-text', 1, ?, ?, 'ack_ok')`
              )
              .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs)
            const rem = db
              .prepare(
                `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
                 VALUES (?, 'fix_1', ?, '000001.000050.000000+000000001', 'bad-ts')`
              )
              .run(ins.lastInsertRowid, DEFAULT_BUILD)
            db.prepare(
              'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
            ).run(rem.lastInsertRowid, fx.attempt.attemptId)
          },
        },
        {
          name: 'pre-remediation-attempt-watermark-behind',
          run: () => {
            const ins = db
              .prepare(
                `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
                 VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-dedup-3', 1, ?, ?, 'ack_ok')`
              )
              .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs)
            db.prepare(
              `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
               VALUES (?, 'fix_1', ?, '000001.000050.000000+000000001', ?)`
            ).run(ins.lastInsertRowid, DEFAULT_BUILD, fx.readyAtMs)
          },
        },
        ...([
          { label: 'text-bad', val: 'bad' },
          { label: 'text-empty', val: '' },
          { label: 'text-alphanumeric', val: '999x' },
          { label: 'real', val: 1.5 },
          { label: 'negative', val: -1 },
        ] as const).map(({ label, val }) => ({
          name: `malformed-remediation-watermark-${label}`,
          run: () => {
            const ins = db
              .prepare(
                `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
                 VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, ?, 1, ?, ?, 'ack_ok')`
              )
              .run(
                fx.cohortId,
                DEFAULT_BUILD,
                `inc-wm-${label}`,
                fx.readyAtMs,
                fx.readyAtMs
              )
            db.prepare(
              `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
               VALUES (?, 'fix_1', ?, '000001.000050.000000+000000001', ?)`
            ).run(ins.lastInsertRowid, DEFAULT_BUILD, fx.readyAtMs)
            db.prepare(
              'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
            ).run(val, fx.attempt.attemptId)
          },
        })),
        {
          name: 'malformed-remediation-watermark-text-no-remediations',
          run: () =>
            db
              .prepare(
                "UPDATE continuity_attempts SET remediation_watermark = 'bad' WHERE id = ?"
              )
              .run(fx.attempt.attemptId),
        },
      ]

      for (const m of mutations) {
        restoreState()
        m.run()
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, m.name)).written,
          `mutation ${m.name} must block commit`
        ).toBe(false)
      }

      // Valid canonical build floor + properly acknowledged & remediated incident with matching sticky_incident_total and watermark succeeds.
      restoreState()
      db.prepare(
        "UPDATE continuity_rollout_state SET sticky_incident_total = 1, min_app_build = '1.50.0+1', min_app_build_sort_key = '000001.000050.000000+000000001' WHERE id = 1"
      ).run()
      const validInc = db
        .prepare(
          `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
           VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-valid-remediated', 1, ?, ?, 'ack_ok')`
        )
        .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs)
      const validRem = db
        .prepare(
          `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
           VALUES (?, 'fix_1', ?, '000001.000050.000000+000000001', ?)`
        )
        .run(validInc.lastInsertRowid, DEFAULT_BUILD, fx.readyAtMs)
      db.prepare(
        'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
      ).run(validRem.lastInsertRowid, fx.attempt.attemptId)
      expect(
        (
          await attemptGuardedInsert(
            fx.eligibleInput,
            'valid-canonical-floor-and-remediated'
          )
        ).written
      ).toBe(true)

      // Valid canonical build floor forms with zero build suffix: both no-suffix (`1.50.0`) and `+0` (`1.50.0+0`) succeed.
      restoreState()
      db.prepare(
        "UPDATE continuity_rollout_state SET min_app_build = '1.50.0', min_app_build_sort_key = '000001.000050.000000+000000000' WHERE id = 1"
      ).run()
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'valid-floor-no-suffix'))
          .written
      ).toBe(true)

      db.prepare(
        "UPDATE continuity_rollout_state SET min_app_build = '1.50.0+0', min_app_build_sort_key = '000001.000050.000000+000000000' WHERE id = 1"
      ).run()
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'valid-floor-plus-zero'))
          .written
      ).toBe(true)

      // Restore valid state -> verify baseline still succeeds.
      restoreState()
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'restored-valid')).written
      ).toBe(true)

      // Deleting rollout row entirely also fails closed.
      db.prepare('DELETE FROM continuity_rollout_state').run()
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'missing-rollout'))
          .written
      ).toBe(false)

      expect(syntheticRows().map((r) => r.note)).toEqual([
        'valid-canonical-floor-and-remediated',
        'valid-floor-no-suffix',
        'valid-floor-plus-zero',
        'restored-valid',
      ])
    })

    it.each([
      [
        'raw build and sort floor mismatch',
        "UPDATE continuity_rollout_state SET min_app_build='1.50.0+2',min_app_build_sort_key='000001.000050.000000+000000001' WHERE id=1",
      ],
      [
        'sticky total with lost incident',
        'UPDATE continuity_rollout_state SET sticky_incident_total=1 WHERE id=1',
      ],
      [
        'future remediation watermark',
        'UPDATE continuity_attempts SET remediation_watermark=99',
      ],
      [
        'lost rollout floor after remediation',
        'UPDATE continuity_rollout_state SET sticky_incident_total=1, min_app_build=NULL,min_app_build_sort_key=NULL WHERE id=1',
      ],
    ])(
      'regression: blocks %s',
      async (name, mutation) => {
        const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
        const db = h.accountsDb!.db
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, 'baseline')).written
        ).toBe(true)
        if (name === 'lost rollout floor after remediation') {
          const inc = db
            .prepare(
              "INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code) VALUES ('lockout','lockout_test',?,2,'ios',?,1,'lead-rem',1,?,?,'ack_ok')"
            )
            .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs)
          const rem = db
            .prepare(
              "INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at) VALUES (?, 'fix_1', '1.50.0+2', '000001.000050.000000+000000002', ?)"
            )
            .run(inc.lastInsertRowid, fx.readyAtMs)
          db.prepare(
            'UPDATE continuity_attempts SET remediation_watermark=? WHERE id=?'
          ).run(rem.lastInsertRowid, fx.attempt.attemptId)
        }
        db.prepare(mutation).run()
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, 'mutation')).written
        ).toBe(false)
      }
    )

    it('enforces exact canonical build pairs (including NUL/leading-zero rejection), sticky incident parity, exact watermark equality, and durable remediation build floors', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      const db = h.accountsDb!.db

      const reset = () => {
        db.prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = 0, min_app_build = NULL, min_app_build_sort_key = NULL WHERE id = 1'
        ).run()
        db.prepare('DELETE FROM continuity_remediations').run()
        db.prepare('DELETE FROM continuity_incidents').run()
        db.prepare(
          'UPDATE continuity_attempts SET remediation_watermark = 0 WHERE id = ?'
        ).run(fx.attempt.attemptId)
      }

      // 1. Rollout min_app_build vs sort key corruption (NUL bytes, leading zeros, missing +build for non-zero build).
      const badRolloutPairs: Array<[string, string, string]> = [
        ['nul-in-raw', '1.50.0+1\0', '000001.000050.000000+000000001'],
        ['nul-in-sort-key', '1.50.0+1', '000001.000050.000000+00000000\0'],
        ['leading-zero-major', '01.50.0+1', '000001.000050.000000+000000001'],
        ['leading-zero-build', '1.50.0+01', '000001.000050.000000+000000001'],
        ['missing-nonzero-suffix', '1.50.0', '000001.000050.000000+000000001'],
        ['whitespace-in-raw', ' 1.50.0+1', '000001.000050.000000+000000001'],
      ]
      for (const [label, raw, sortKey] of badRolloutPairs) {
        reset()
        db.prepare(
          'UPDATE continuity_rollout_state SET min_app_build = ?, min_app_build_sort_key = ? WHERE id = 1'
        ).run(raw, sortKey)
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, `rollout-${label}`))
            .written,
          `rollout pair ${label} must fail closed`
        ).toBe(false)
      }

      // 2. Malformed or mismatched sticky_incident_total.
      for (const badSticky of [-1, 1.5, 'bad']) {
        reset()
        db.prepare(
          'UPDATE continuity_rollout_state SET sticky_incident_total = ? WHERE id = 1'
        ).run(badSticky)
        expect(
          (
            await attemptGuardedInsert(
              fx.eligibleInput,
              `sticky-${String(badSticky)}`
            )
          ).written
        ).toBe(false)
      }

      // Uncounted incident row (sticky_incident_total = 0 while 1 remediated incident exists).
      reset()
      const uncountedInc = db
        .prepare(
          `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
           VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-uncounted', 1, ?, ?, 'ack_ok')`
        )
        .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs)
      const uncountedRem = db
        .prepare(
          `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
           VALUES (?, 'fix_1', ?, '000001.000050.000000+000000001', ?)`
        )
        .run(uncountedInc.lastInsertRowid, DEFAULT_BUILD, fx.readyAtMs)
      db.prepare(
        "UPDATE continuity_rollout_state SET sticky_incident_total = 0, min_app_build = '1.50.0+1', min_app_build_sort_key = '000001.000050.000000+000000001' WHERE id = 1"
      ).run()
      db.prepare(
        'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
      ).run(uncountedRem.lastInsertRowid, fx.attempt.attemptId)
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'sticky-undercount'))
          .written
      ).toBe(false)

      // 3. Future watermark when a remediation exists (watermark = MAX(id) + 1).
      db.prepare(
        'UPDATE continuity_rollout_state SET sticky_incident_total = 1 WHERE id = 1'
      ).run()
      db.prepare(
        'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
      ).run(Number(uncountedRem.lastInsertRowid) + 1, fx.attempt.attemptId)
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'watermark-ahead-of-max'))
          .written
      ).toBe(false)

      // 4. Lowered rollout floor below remediation fixed_app_build (`1.50.0+1` < `1.50.0+2`) AND malformed remediation build pairs.
      reset()
      const remInc = db
        .prepare(
          `INSERT INTO continuity_incidents (incident_class, summary_code, cohort_id, migration_version, platform, app_build, had_prior_data, dedup_key, triggered_pause, created_at, acknowledged_at, acknowledged_code)
           VALUES ('lockout', 'lockout_test', ?, 2, 'ios', ?, 1, 'inc-floor-check', 1, ?, ?, 'ack_ok')`
        )
        .run(fx.cohortId, DEFAULT_BUILD, fx.readyAtMs, fx.readyAtMs)
      const higherRem = db
        .prepare(
          `INSERT INTO continuity_remediations (incident_id, remediation_code, fixed_app_build, fixed_app_build_sort_key, remediated_at)
           VALUES (?, 'fix_higher', '1.50.0+2', '000001.000050.000000+000000002', ?)`
        )
        .run(remInc.lastInsertRowid, fx.readyAtMs)
      db.prepare(
        "UPDATE continuity_rollout_state SET sticky_incident_total = 1, min_app_build = '1.50.0+1', min_app_build_sort_key = '000001.000050.000000+000000001' WHERE id = 1"
      ).run()
      db.prepare(
        'UPDATE continuity_attempts SET remediation_watermark = ? WHERE id = ?'
      ).run(higherRem.lastInsertRowid, fx.attempt.attemptId)
      expect(
        (
          await attemptGuardedInsert(
            fx.eligibleInput,
            'rollout-floor-lowered-below-remediation'
          )
        ).written
      ).toBe(false)

      const badRemPairs: Array<[string, string, string]> = [
        ['raw-sort-mismatch', '1.50.0+2', '000001.000050.000000+000000001'],
        ['nul-in-rem-raw', '1.50.0+1\0', '000001.000050.000000+000000001'],
        ['non-canonical-rem-sk', '1.50.0+1', '1.50.0+1'],
        ['empty-rem-sk', '1.50.0+1', ''],
      ]
      for (const [label, raw, sortKey] of badRemPairs) {
        db.prepare(
          'UPDATE continuity_remediations SET fixed_app_build = ?, fixed_app_build_sort_key = ? WHERE id = ?'
        ).run(raw, sortKey, higherRem.lastInsertRowid)
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, `rem-pair-${label}`))
            .written,
          `remediation pair ${label} must fail closed`
        ).toBe(false)
      }

      // 5. Real writer end-to-end positive receipt: recordConfirmedIncident -> acknowledgeIncident ->
      //    recordRemediation (monotonic multi-remediation) -> resumed rollout -> real stageAccountEnrollmentAttempt.
      reset()
      const contDb = continuityDb(h.env.ACCOUNTS_DB!)
      const inc1 = await recordConfirmedIncident(h.env, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'writer_inc_1',
        dedupKey: 'writer-inc-1',
        accountId: fx.accountId,
        attemptId: fx.attempt.attemptId,
        cohortId: fx.cohortId,
        platform: 'ios',
        appBuild: DEFAULT_BUILD,
        hadPriorData: true,
        now: fx.readyAtMs + 100,
      })
      if (!inc1.ok) throw new Error(inc1.code)
      expect(
        (
          await acknowledgeIncident(contDb, {
            incidentNumber: inc1.incidentNumber,
            acknowledgedCode: 'ack_1',
            confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
            now: fx.readyAtMs + 200,
          })
        ).ok
      ).toBe(true)
      expect(
        (
          await recordRemediation(contDb, {
            incidentNumber: inc1.incidentNumber,
            remediationCode: 'fix_1',
            fixedAppBuild: '1.50.0+2',
            confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
            now: fx.readyAtMs + 300,
          })
        ).ok
      ).toBe(true)

      // Second incident remediated with lower build (`1.50.0`) keeps monotonic rollout floor at `1.50.0+2`.
      const inc2 = await recordConfirmedIncident(h.env, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        incidentClass: 'lockout',
        summaryCode: 'writer_inc_2',
        dedupKey: 'writer-inc-2',
        cohortId: fx.cohortId,
        platform: 'ios',
        appBuild: DEFAULT_BUILD,
        hadPriorData: true,
        now: fx.readyAtMs + 400,
      })
      if (!inc2.ok) throw new Error(inc2.code)
      expect(
        (
          await acknowledgeIncident(contDb, {
            incidentNumber: inc2.incidentNumber,
            acknowledgedCode: 'ack_2',
            confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
            now: fx.readyAtMs + 500,
          })
        ).ok
      ).toBe(true)
      expect(
        (
          await recordRemediation(contDb, {
            incidentNumber: inc2.incidentNumber,
            remediationCode: 'fix_2',
            fixedAppBuild: '1.50.0',
            confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
            now: fx.readyAtMs + 600,
          })
        ).ok
      ).toBe(true)

      // Rollout is still paused -> must block!
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'still-paused')).written
      ).toBe(false)

      // Simulate resumed rollout (preserving sticky_incident_total=2 and monotonic min_app_build='1.50.0+2'),
      // expire old pre-remediation attempt, and stage a genuine post-remediation attempt on '1.50.0+2'.
      const postResumeAt = fx.readyAtMs + 2_000
      setDbClockMs(postResumeAt)
      db.prepare(
        "UPDATE continuity_rollout_state SET status = 'active', pause_reason = NULL, paused_at = NULL, pause_incident_id = NULL, pause_first_incident_id = NULL WHERE id = 1"
      ).run()
      db.prepare(
        "UPDATE continuity_attempts SET status = 'timed_out', completed_at = ? WHERE id = ?"
      ).run(postResumeAt, fx.attempt.attemptId)

      const postRemStaged = await stageAccountEnrollmentAttempt(h.env, {
        auth: fx.freshAuth,
        idempotencyKey: 'post-remediation-fixed-build',
        deviceMode: 'returning_device',
        appBuild: '1.50.0+2',
        now: postResumeAt,
      })
      if (!postRemStaged.ok) throw new Error(postRemStaged.code)

      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              attemptId: postRemStaged.attemptId,
              challenge: postRemStaged.challenge,
              appBuild: '1.50.0+2',
              now: postResumeAt + 500,
            },
            'real-writer-post-remediation-valid'
          )
        ).written
      ).toBe(true)

      expect(syntheticRows().map((r) => r.note)).toEqual([
        'real-writer-post-remediation-valid',
      ])
    })

    it('rejects non-in_progress assignment outcomes, terminal/expired/future attempts, completed_at, and conflicting active attempts', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      const db = h.accountsDb!.db

      // Non-in_progress assignment outcomes.
      for (const badOutcome of [
        'not_started',
        'start_failed',
        'stalled',
        'failed',
        'pre_existing_issue',
        'verified',
      ]) {
        db.prepare(
          'UPDATE continuity_assignments SET outcome = ? WHERE account_id = ?'
        ).run(badOutcome, fx.accountId)
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, `outcome-${badOutcome}`))
            .written
        ).toBe(false)
      }
      db.prepare(
        "UPDATE continuity_assignments SET outcome = 'in_progress' WHERE account_id = ?"
      ).run(fx.accountId)

      // Terminal attempt statuses.
      for (const badStatus of ['verified', 'failed', 'timed_out', 'superseded']) {
        db.prepare('UPDATE continuity_attempts SET status = ? WHERE id = ?').run(
          badStatus,
          fx.attempt.attemptId
        )
        expect(
          (await attemptGuardedInsert(fx.eligibleInput, `status-${badStatus}`))
            .written
        ).toBe(false)
      }
      db.prepare(
        "UPDATE continuity_attempts SET status = 'started' WHERE id = ?"
      ).run(fx.attempt.attemptId)

      // Active status with non-null completed_at.
      db.prepare(
        'UPDATE continuity_attempts SET completed_at = ? WHERE id = ?'
      ).run(fx.readyAtMs, fx.attempt.attemptId)
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'completed-at-set'))
          .written
      ).toBe(false)
      db.prepare(
        'UPDATE continuity_attempts SET completed_at = NULL WHERE id = ?'
      ).run(fx.attempt.attemptId)

      // Exact deadline expiry boundary (`now === deadlineAt`) and after expiry (`now > deadlineAt`).
      const deadlineAt = fx.attempt.deadlineAt
      const freshAtDeadline = await createRealSessionWithAuth({
        accountId: fx.accountId,
        accountPub: fx.key.publicKey,
        platform: 'ios',
        method: 'attestation',
        renews: fx.freshAuth.sessionId,
        proofGuard: true,
        now: deadlineAt,
      })
      setDbClockMs(deadlineAt)
      expect(
        (
          await attemptGuardedInsert(
            { ...fx.eligibleInput, auth: freshAtDeadline.auth, now: deadlineAt },
            'at-deadline'
          )
        ).written
      ).toBe(false)
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: freshAtDeadline.auth,
              now: deadlineAt + 1,
            },
            'past-deadline'
          )
        ).written
      ).toBe(false)

      // Future-started attempt (`now < started_at`).
      setDbClockMs(fx.readyAtMs)
      db.prepare(
        'UPDATE continuity_attempts SET started_at = ? WHERE id = ?'
      ).run(fx.readyAtMs + 10_000, fx.attempt.attemptId)
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: freshAtDeadline.auth,
              now: fx.readyAtMs + 1_000,
            },
            'future-started'
          )
        ).written
      ).toBe(false)
      db.prepare(
        'UPDATE continuity_attempts SET started_at = ? WHERE id = ?'
      ).run(fx.stageAt, fx.attempt.attemptId)

      // Conflicting second active ('started') attempt on the same assignment blocks commit.
      const assignRow = db
        .prepare(
          'SELECT id FROM continuity_assignments WHERE account_id = ?'
        )
        .get(fx.accountId) as { id: number }
      db.prepare(
        `INSERT INTO continuity_attempts (
          id, assignment_id, account_id, cohort_id, migration_version,
          attempt_number, is_retry, is_recovery, device_mode, target_key_epoch,
          had_prior_data, platform, app_build, app_build_sort_key, idempotency_key,
          challenge, probe_object_token, status, started_at, deadline_at
        ) VALUES (?, ?, ?, ?, 2, 99, 1, 0, 'returning_device', 0, 1, 'ios', ?, '000001.000050.000000+000000001', 'conflict-idem-1', ?, 'probe_tok_1234567890', 'started', ?, ?)`
      ).run(
        'conflict_attempt_123456',
        assignRow.id,
        fx.accountId,
        fx.cohortId,
        DEFAULT_BUILD,
        'conflict_challenge_12345678901234',
        fx.stageAt,
        fx.attempt.deadlineAt
      )
      // Renew a session valid at fx.readyAtMs + 1_000 to verify the conflicting attempt is what blocks.
      const liveNowSession = await createRealSessionWithAuth({
        accountId: fx.accountId,
        accountPub: fx.key.publicKey,
        platform: 'ios',
        method: 'attestation',
        renews: freshAtDeadline.auth.sessionId,
        proofGuard: true,
        now: fx.readyAtMs,
      })
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: liveNowSession.auth,
              now: fx.readyAtMs + 1_000,
            },
            'conflicting-active-attempt'
          )
        ).written
      ).toBe(false)

      // Once the conflicting attempt is terminal ('superseded'), the current attempt succeeds again.
      db.prepare(
        "UPDATE continuity_attempts SET status = 'superseded', completed_at = ? WHERE id = ?"
      ).run(fx.readyAtMs, 'conflict_attempt_123456')
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: liveNowSession.auth,
              now: fx.readyAtMs + 1_000,
            },
            'conflict-resolved'
          )
        ).written
      ).toBe(true)

      expect(syntheticRows().map((r) => r.note)).toEqual(['conflict-resolved'])
    })

    it('rejects already-committed v2 accounts, v2 sessions, suspended accounts, and dev platform', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })

      // Suspended account fails closed.
      await setAccountStatus(
        accountsDb(h.env.ACCOUNTS_DB!),
        fx.accountId,
        'suspended',
        'admin'
      )
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'suspended')).written
      ).toBe(false)
      await setAccountStatus(
        accountsDb(h.env.ACCOUNTS_DB!),
        fx.accountId,
        'active',
        'appeal'
      )

      // Dev platform fails closed even with a dev session in DB.
      const devSession = await createRealSessionWithAuth({
        accountId: fx.accountId,
        accountPub: fx.key.publicKey,
        platform: 'dev',
        method: 'dev',
        now: fx.readyAtMs,
      })
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: devSession.auth,
              platform: 'dev' as unknown as FinalEnrollmentPlatform,
            },
            'dev-platform'
          )
        ).written
      ).toBe(false)

      // Committed account_proofs row fails closed for v1 and v2 sessions alike.
      await accountsDb(h.env.ACCOUNTS_DB!).insert(accountProofs).values({
        accountId: fx.accountId,
        minimumVersion: 2,
        publicKey: b64u(randomBytes(32)),
        generation: 1,
        keyEpoch: 0,
        committedAt: new Date(fx.readyAtMs),
      })
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'committed-v1')).written
      ).toBe(false)
      h.accountsDb!.db
        .prepare('UPDATE account_sessions SET proof_version = 2 WHERE id = ?')
        .run(fx.freshAuth.sessionId)
      expect(
        (
          await attemptGuardedInsert(
            {
              ...fx.eligibleInput,
              auth: { ...fx.freshAuth, proofVersion: 2 },
            },
            'committed-v2'
          )
        ).written
      ).toBe(false)

      expect(syntheticRows()).toHaveLength(0)
    })
  })

  describe('rekey lifecycle and post-remediation recovery', () => {
    it('blocks old pubkey/epoch and old epoch-0 attempt after real POST /account/rekey, then allows fresh epoch-1 re-staged attempt', async () => {
      const baseNow = Date.now()
      vi.useFakeTimers()
      try {
        vi.setSystemTime(baseNow)
        setDbClockMs(baseNow)

        const { accountId, key } = await createTestAccount()
        const cohortId = await setupActiveCohort({
          members: [
            {
              accountId,
              priorData: true,
              isCanary: true,
              platform: 'ios',
              appBuild: DEFAULT_BUILD,
            },
          ],
          now: baseNow,
        })

        const initial = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform: 'ios',
          method: 'attestation',
          now: baseNow,
        })

        const staged0 = await stageAccountEnrollmentAttempt(h.env, {
          auth: initial.auth,
          idempotencyKey: 'rekey-stage-epoch-0',
          deviceMode: 'returning_device',
          appBuild: DEFAULT_BUILD,
          now: baseNow,
        })
        if (!staged0.ok) throw new Error(staged0.code)

        const reserved = await reserveAccountProofGuard(h.env, {
          auth: initial.auth,
          appBuild: DEFAULT_BUILD,
          attemptId: staged0.attemptId,
          challenge: staged0.challenge,
          now: baseNow,
        })
        expect(reserved.ok).toBe(true)

        // Advance past drain and perform a real POST /account/rekey.
        const rekeyAt = baseNow + DRAIN_AFTER_MS + 5_000
        vi.setSystemTime(rekeyAt)
        setDbClockMs(rekeyAt)

        const freshPreRekey = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform: 'ios',
          method: 'attestation',
          renews: initial.auth.sessionId,
          proofGuard: true,
          now: rekeyAt,
        })

        const newKey = await SigningKey.generate()
        const keys = (await accessTokenKeys(h.env))!
        const { accessToken } = await signAccessToken(
          keys,
          {
            accountId,
            sessionId: freshPreRekey.auth.sessionId,
            platform: 'ios',
            keyEpoch: 0,
            proofGuard: true,
            sessionExpiresAt: freshPreRekey.issued.session.expiresAt,
          },
          rekeyAt
        )
        const envelope = await accountEnvelope('account/rekey', key, {
          newAccountPub: newKey.publicKey,
          keyEpoch: 0,
          history: b64u(randomBytes(64)),
        })
        const payloadBytes = Buffer.from(envelope.payload, 'base64url')
        const newSignature = b64u(
          await newKey.sign(rekeyNewKeyMessage(new Uint8Array(payloadBytes)))
        )
        const rekeyRes = await postJson(
          app,
          h.env,
          '/account/rekey',
          { ...envelope, newSignature },
          bearer(accessToken)
        )
        expect(rekeyRes.status).toBe(200)

        // 1. Old pubkey + epoch 0 fails closed.
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: freshPreRekey.auth,
                accountId,
                accountPub: key.publicKey,
                keyEpoch: 0,
                cohortId,
                attemptId: staged0.attemptId,
                challenge: staged0.challenge,
                platform: 'ios',
                appBuild: DEFAULT_BUILD,
                now: rekeyAt + 1_000,
              },
              'old-pubkey-epoch0'
            )
          ).written
        ).toBe(false)

        // 2. Post-rekey freshly re-attested epoch-1 session STILL fails closed against epoch-0 attempt.
        const postRekeyAt = rekeyAt + 5_000
        vi.setSystemTime(postRekeyAt)
        setDbClockMs(postRekeyAt)
        const postRekeyPhone = await createRealSessionWithAuth({
          accountId,
          accountPub: newKey.publicKey,
          keyEpoch: 1,
          platform: 'ios',
          method: 'attestation',
          renews: freshPreRekey.auth.sessionId,
          proofGuard: true,
          now: postRekeyAt,
        })
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyPhone.auth,
                accountId,
                accountPub: newKey.publicKey,
                keyEpoch: 1,
                cohortId,
                attemptId: staged0.attemptId,
                challenge: staged0.challenge,
                platform: 'ios',
                appBuild: DEFAULT_BUILD,
                now: postRekeyAt + 1_000,
              },
              'epoch1-against-epoch0-attempt'
            )
          ).written
        ).toBe(false)

        // 3. Expire epoch-0 attempt, stage a fresh epoch-1 attempt -> succeeds with new pubkey & drained guard!
        h.accountsDb!.db
          .prepare(
            "UPDATE continuity_attempts SET status = 'timed_out', completed_at = ? WHERE id = ?"
          )
          .run(postRekeyAt, staged0.attemptId)
        const staged1 = await stageAccountEnrollmentAttempt(h.env, {
          auth: postRekeyPhone.auth,
          idempotencyKey: 'rekey-stage-epoch-1',
          deviceMode: 'returning_device',
          appBuild: DEFAULT_BUILD,
          now: postRekeyAt + 1_000,
        })
        if (!staged1.ok) throw new Error(staged1.code)

        // Old pubkey still rejected against epoch-1 attempt.
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyPhone.auth,
                accountId,
                accountPub: key.publicKey,
                keyEpoch: 1,
                cohortId,
                attemptId: staged1.attemptId,
                challenge: staged1.challenge,
                platform: 'ios',
                appBuild: DEFAULT_BUILD,
                now: postRekeyAt + 2_000,
              },
              'old-pubkey-epoch1-attempt'
            )
          ).written
        ).toBe(false)

        // Exact new pubkey + epoch-1 attempt + post-rekey fresh session succeeds!
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyPhone.auth,
                accountId,
                accountPub: newKey.publicKey,
                keyEpoch: 1,
                cohortId,
                attemptId: staged1.attemptId,
                challenge: staged1.challenge,
                platform: 'ios',
                appBuild: DEFAULT_BUILD,
                now: postRekeyAt + 2_000,
              },
              'rekey-epoch1-valid'
            )
          ).written
        ).toBe(true)

        expect(syntheticRows().map((r) => r.note)).toEqual([
          'rekey-epoch1-valid',
        ])
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('malformed input fail-closed rejection', () => {
    it('returns fail-closed SQL (`0` with 0 bound params) on malformed inputs and getter tricks', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      const dialect = new SQLiteSyncDialect()

      // Craft a 43-char b64u string with non-zero trailing bits (last char 'B' = 0b000001).
      const nonCanonicalPub = `${'A'.repeat(42)}B`

      const malformedInputs: Array<{ name: string; value: unknown }> = [
        { name: 'null', value: null },
        { name: 'undefined', value: undefined },
        { name: 'array', value: [] },
        { name: 'string', value: 'bad' },
        { name: 'missing-auth', value: { ...fx.eligibleInput, auth: null } },
        {
          name: 'bad-auth-accountId',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, accountId: 'short' },
          },
        },
        {
          name: 'bad-auth-sessionId',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, sessionId: '../bad' },
          },
        },
        {
          name: 'dev-auth-platform',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, platform: 'dev' },
            platform: undefined,
          },
        },
        {
          name: 'v2-auth-proofVersion',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, proofVersion: 2 },
          },
        },
        {
          name: 'bad-auth-proofVersion',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, proofVersion: 1 as never },
          },
        },
        {
          name: 'bad-auth-proofGuard',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, proofGuard: false as never },
          },
        },
        {
          name: 'missing-auth-keyEpoch',
          value: {
            ...fx.eligibleInput,
            auth: { ...fx.freshAuth, keyEpoch: undefined },
          },
        },
        {
          name: 'bad-accountId',
          value: { ...fx.eligibleInput, accountId: '' },
        },
        {
          name: 'bad-accountPub-short',
          value: { ...fx.eligibleInput, accountPub: b64u(randomBytes(16)) },
        },
        {
          name: 'bad-accountPub-padded',
          value: { ...fx.eligibleInput, accountPub: `${fx.key.publicKey}=` },
        },
        {
          name: 'bad-accountPub-non-canonical-bits',
          value: { ...fx.eligibleInput, accountPub: nonCanonicalPub },
        },
        {
          name: 'bad-accountPub-non-string',
          value: { ...fx.eligibleInput, accountPub: 12345 },
        },
        {
          name: 'bad-keyEpoch-negative',
          value: { ...fx.eligibleInput, keyEpoch: -1 },
        },
        {
          name: 'bad-keyEpoch-float',
          value: { ...fx.eligibleInput, keyEpoch: 0.5 },
        },
        {
          name: 'bad-keyEpoch-NaN',
          value: { ...fx.eligibleInput, keyEpoch: Number.NaN },
        },
        {
          name: 'bad-cohortId',
          value: { ...fx.eligibleInput, cohortId: 'INVALID COHORT!' },
        },
        {
          name: 'bad-attemptId',
          value: { ...fx.eligibleInput, attemptId: 'x' },
        },
        {
          name: 'bad-challenge',
          value: { ...fx.eligibleInput, challenge: 'too-short' },
        },
        {
          name: 'bad-platform-null',
          value: { ...fx.eligibleInput, platform: null },
        },
        {
          name: 'bad-platform-dev',
          value: { ...fx.eligibleInput, platform: 'dev' },
        },
        {
          name: 'bad-appBuild-leading-zero',
          value: { ...fx.eligibleInput, appBuild: '01.50.0+1' },
        },
        {
          name: 'bad-appBuild-whitespace',
          value: { ...fx.eligibleInput, appBuild: ' 1.50.0+1 ' },
        },
        {
          name: 'bad-now-zero',
          value: { ...fx.eligibleInput, now: 0 },
        },
        {
          name: 'bad-now-negative',
          value: { ...fx.eligibleInput, now: -100 },
        },
        {
          name: 'bad-now-float',
          value: { ...fx.eligibleInput, now: fx.readyAtMs + 0.5 },
        },
        {
          name: 'bad-now-null',
          value: { ...fx.eligibleInput, now: null },
        },
      ]

      for (const tc of malformedInputs) {
        const predicate = finalEnrollmentEligibleSql(
          tc.value as FinalEnrollmentEligibilityInput
        )
        const compiled = dialect.sqlToQuery(predicate)
        expect(compiled.sql, `${tc.name} must fail closed to 0`).toBe('0')
        expect(compiled.params, `${tc.name} must bind 0 params`).toHaveLength(0)
        expect(
          (
            await attemptGuardedInsert(
              tc.value as FinalEnrollmentEligibilityInput,
              tc.name
            )
          ).written
        ).toBe(false)
      }

      // Getter TOCTOU on auth: flipping accountId between reads cannot bypass validation.
      let reads = 0
      const trickyAuth = {
        get accountId() {
          reads += 1
          return reads === 1 ? fx.accountId : 'other_account_id_123456'
        },
        sessionId: fx.freshAuth.sessionId,
        platform: fx.freshAuth.platform,
        keyEpoch: fx.freshAuth.keyEpoch,
      }
      const getterPred = finalEnrollmentEligibleSql({
        ...fx.eligibleInput,
        auth: trickyAuth as unknown as AccountAuth,
      })
      const compiledGetter = dialect.sqlToQuery(getterPred)
      // `validateAuth` reads `accountId` exactly once, so no second read ever happens.
      expect(reads).toBe(1)
      expect(compiledGetter.params.includes('other_account_id_123456')).toBe(
        false
      )

      // Getter TOCTOU on `attemptId` and `challenge` in `validateReserveInput` and `finalEnrollmentEligibleSql`:
      // each property is snapshotted once so flipping on a second read cannot smuggle unvalidated values.
      let attemptIdReads = 0
      let challengeReads = 0
      const trickyReserveInput = {
        auth: fx.freshAuth,
        appBuild: fx.appBuild,
        get attemptId() {
          attemptIdReads += 1
          return attemptIdReads === 1
            ? fx.attempt.attemptId
            : 'smuggled_attempt_1234567'
        },
        get challenge() {
          challengeReads += 1
          return challengeReads === 1
            ? fx.attempt.challenge
            : 'smuggled_challenge_12345678901234'
        },
        now: fx.readyAtMs + 1_000,
      }
      const validatedReserve = validateReserveInput(trickyReserveInput)
      expect(validatedReserve).not.toBeNull()
      expect(attemptIdReads).toBe(1)
      expect(challengeReads).toBe(1)
      expect(validatedReserve!.attemptId).toBe(fx.attempt.attemptId)
      expect(validatedReserve!.challenge).toBe(fx.attempt.challenge)

      attemptIdReads = 0
      challengeReads = 0
      const trickyFinalPred = finalEnrollmentEligibleSql({
        ...fx.eligibleInput,
        get attemptId() {
          attemptIdReads += 1
          return attemptIdReads === 1
            ? fx.attempt.attemptId
            : 'smuggled_attempt_1234567'
        },
        get challenge() {
          challengeReads += 1
          return challengeReads === 1
            ? fx.attempt.challenge
            : 'smuggled_challenge_12345678901234'
        },
      })
      const compiledFinalGetter = dialect.sqlToQuery(trickyFinalPred)
      expect(attemptIdReads).toBe(1)
      expect(challengeReads).toBe(1)
      expect(
        compiledFinalGetter.params.includes('smuggled_attempt_1234567')
      ).toBe(false)
      expect(
        compiledFinalGetter.params.includes('smuggled_challenge_12345678901234')
      ).toBe(false)

      expect(syntheticRows()).toHaveLength(0)
    })
  })

  describe('same-batch atomic D1 races', () => {
    it('blocks guarded writes atomically in the same D1 batch across pause, incident, build floor, rekey, revoke, suspend, delete, passkey removal, supersession, expiry, terminalization, proof floor, and guard deletion', async () => {
      const runRace = async (
        name: string,
        platform: FinalEnrollmentPlatform,
        racingOp: (
          fx: DrainedFixture
        ) => readonly [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
      ) => {
        // Fresh harness per race for complete isolation.
        h = await createHarness()
        setDbClockMs(BASE_NOW)
        initSyntheticCommitTable()

        const fx = await setupStagedAndDrainedFixture({ platform })
        const localDb = accountsDb(h.env.ACCOUNTS_DB!)
        const [firstItem, ...restItems] = racingOp(fx)
        const results = await localDb.batch([
          firstItem,
          ...restItems,
          localDb.insert(syntheticFinalEnrollmentLog).select(
            sql`SELECT NULL, ${fx.accountId}, ${fx.freshAuth.sessionId}, ${fx.eligibleInput.keyEpoch}, ${fx.attempt.attemptId}, ${`race-${name}`}
              WHERE ${finalEnrollmentEligibleSql(fx.eligibleInput)}`
          ),
        ])
        const writeResult = results[results.length - 1]
        expect(changes(writeResult), `race ${name} must write 0 rows`).toBe(0)
        expect(syntheticRows(), `race ${name} must leave log empty`).toHaveLength(
          0
        )
      }

      await runRace('manual-pause', 'ios', (fx) => [
        continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityRolloutState)
          .set({
            status: 'paused',
            pauseReason: 'manual',
            pausedAt: new Date(fx.readyAtMs),
          })
          .where(sql`${continuityRolloutState.id} = ${CONTINUITY_ROLLOUT_STATE_ID}`),
      ])

      await runRace('incident-insert', 'ios', (fx) => [
        continuityDb(h.env.ACCOUNTS_DB!).insert(continuityIncidents).values({
          incidentClass: 'data_loss',
          summaryCode: 'race_incident',
          cohortId: fx.cohortId,
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          platform: 'ios',
          appBuild: fx.appBuild,
          hadPriorData: true,
          dedupKey: 'race-incident-1',
          triggeredPause: true,
          createdAt: new Date(fx.readyAtMs),
        }),
      ])

      await runRace('build-floor-raised', 'ios', () => [
        continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityRolloutState)
          .set({
            minAppBuild: '1.50.0+2',
            minAppBuildSortKey: '000001.000050.000000+000000002',
          })
          .where(sql`${continuityRolloutState.id} = ${CONTINUITY_ROLLOUT_STATE_ID}`),
      ])

      await runRace('rekey', 'ios', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!)
          .update(accounts)
          .set({
            accountPub: b64u(randomBytes(32)),
            keyEpoch: 1,
            keyChangedAt: new Date(fx.readyAtMs),
          })
          .where(sql`${accounts.id} = ${fx.accountId}`),
      ])

      await runRace('session-revoke', 'ios', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!)
          .update(accountSessions)
          .set({
            revokedAt: new Date(fx.readyAtMs),
            endedReason: 'revoked',
          })
          .where(sql`${accountSessions.id} = ${fx.freshAuth.sessionId}`),
      ])

      await runRace('account-suspend', 'ios', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!)
          .update(accounts)
          .set({ status: 'suspended' })
          .where(sql`${accounts.id} = ${fx.accountId}`),
      ])

      await runRace('account-delete', 'ios', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!)
          .delete(accounts)
          .where(sql`${accounts.id} = ${fx.accountId}`),
      ])

      await runRace('web-passkey-remove', 'web', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!)
          .delete(passkeys)
          .where(sql`${passkeys.credentialId} = ${fx.passkeyCredentialId!}`),
      ])

      await runRace('attempt-supersession', 'ios', (fx) => [
        continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityAttempts)
          .set({
            status: 'superseded',
            completedAt: new Date(fx.readyAtMs),
          })
          .where(sql`${continuityAttempts.id} = ${fx.attempt.attemptId}`),
        continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityAssignments)
          .set({ currentAttemptId: 'superseding_attempt_123456' })
          .where(sql`${continuityAssignments.accountId} = ${fx.accountId}`),
      ])

      await runRace('attempt-expiry', 'ios', (fx) => [
        continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityAttempts)
          .set({ deadlineAt: new Date(fx.readyAtMs) })
          .where(sql`${continuityAttempts.id} = ${fx.attempt.attemptId}`),
      ])

      await runRace('attempt-terminal-failed', 'ios', (fx) => [
        continuityDb(h.env.ACCOUNTS_DB!)
          .update(continuityAttempts)
          .set({ status: 'failed', completedAt: new Date(fx.readyAtMs) })
          .where(sql`${continuityAttempts.id} = ${fx.attempt.attemptId}`),
      ])

      await runRace('proof-floor-committed', 'ios', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!).insert(accountProofs).values({
          accountId: fx.accountId,
          minimumVersion: 2,
          publicKey: b64u(randomBytes(32)),
          generation: 1,
          keyEpoch: 0,
          committedAt: new Date(fx.readyAtMs),
        }),
      ])

      await runRace('guard-deleted', 'ios', (fx) => [
        accountsDb(h.env.ACCOUNTS_DB!)
          .delete(accountProofGuards)
          .where(sql`${accountProofGuards.accountId} = ${fx.accountId}`),
      ])
    })

    it('blocks rollout paused via real pauseRollout and recordConfirmedIncident APIs', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      const contDb = continuityDb(h.env.ACCOUNTS_DB!)

      const paused = await pauseRollout(contDb, {
        expectedStateVersion: 2,
        reason: 'manual_check',
        now: fx.readyAtMs,
      })
      expect(paused.ok).toBe(true)
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'after-pause-api'))
          .written
      ).toBe(false)

      // Confirmed incident also keeps enrollment blocked even after acknowledging without remediating.
      const inc = await recordConfirmedIncident(h.env, {
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        incidentClass: 'checksum_mismatch',
        summaryCode: 'test_inc',
        dedupKey: 'inc-api-1',
        accountId: fx.accountId,
        attemptId: fx.attempt.attemptId,
        cohortId: fx.cohortId,
        platform: 'ios',
        appBuild: fx.appBuild,
        hadPriorData: true,
        now: fx.readyAtMs + 100,
      })
      if (!inc.ok) throw new Error(inc.code)
      const ack = await acknowledgeIncident(contDb, {
        incidentNumber: inc.incidentNumber,
        acknowledgedCode: 'ack_1',
        confirm: CONTINUITY_CONFIRMATIONS.acknowledgeIncident,
        now: fx.readyAtMs + 200,
      })
      expect(ack.ok).toBe(true)
      const rem = await recordRemediation(contDb, {
        incidentNumber: inc.incidentNumber,
        remediationCode: 'fix_1',
        fixedAppBuild: '1.51.0+1',
        confirm: CONTINUITY_CONFIRMATIONS.recordRemediation,
        now: fx.readyAtMs + 300,
      })
      expect(rem.ok).toBe(true)
      expect(
        (await attemptGuardedInsert(fx.eligibleInput, 'after-incident-api'))
          .written
      ).toBe(false)
      expect(syntheticRows()).toHaveLength(0)
    })
  })

  describe('SQL composition, alias safety, and Cloudflare D1 limits headroom', () => {
    it('composes cleanly inside outer queries using common aliases without SQL alias collisions', async () => {
      const fx = await setupStagedAndDrainedFixture({ platform: 'ios' })
      const db = accountsDb(h.env.ACCOUNTS_DB!)

      const result = await db.run(
        sql`INSERT INTO synthetic_final_enrollment_log (account_id, session_id, key_epoch, attempt_id, note)
          SELECT acct.id, sess.id, acct.key_epoch, att.id, 'alias-safe'
          FROM accounts AS acct
          INNER JOIN account_sessions AS sess ON sess.account_id = acct.id
          INNER JOIN continuity_assignments AS assign ON assign.account_id = acct.id
          INNER JOIN continuity_attempts AS att ON att.assignment_id = assign.id
          INNER JOIN account_proof_guards AS final_guard ON final_guard.account_id = acct.id
          LEFT JOIN account_proofs AS proof ON proof.account_id = acct.id
          INNER JOIN account_sessions AS actor ON actor.id = sess.id
          INNER JOIN continuity_rollout_state AS rollout ON rollout.id = ${CONTINUITY_ROLLOUT_STATE_ID}
          WHERE acct.id = ${fx.accountId}
            AND sess.id = ${fx.freshAuth.sessionId}
            AND att.id = ${fx.attempt.attemptId}
            AND ${finalEnrollmentEligibleSql(fx.eligibleInput)}`
      )
      expect(changes(result)).toBe(1)
      expect(syntheticRows().map((r) => r.note)).toEqual(['alias-safe'])
    })

    it('stays well below Cloudflare D1 SQL byte (100 KB) and bound parameter (100) limits with large headroom', async () => {
      const dialect = new SQLiteSyncDialect()
      const encoder = new TextEncoder()

      const measurements: Record<
        string,
        {
          predicateBytes: number
          predicateParams: number
          composedInsertBytes: number
          composedInsertParams: number
          remainingByteHeadroom: number
          remainingParamHeadroom: number
        }
      > = {}

      for (const platform of ['ios', 'web'] as const) {
        h = await createHarness()
        setDbClockMs(BASE_NOW)
        initSyntheticCommitTable()
        const fx = await setupStagedAndDrainedFixture({ platform })

        const predicate = finalEnrollmentEligibleSql(fx.eligibleInput)
        const predQuery = dialect.sqlToQuery(predicate)
        const predicateBytes = encoder.encode(predQuery.sql).byteLength
        const predicateParams = predQuery.params.length

        // Measure a realistic eventual guarded INSERT INTO account_proofs (6 bound values + predicate).
        const composedInsert = sql`INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at)
          SELECT ${fx.accountId}, 2, ${'A'.repeat(2603)}, 1, ${fx.eligibleInput.keyEpoch}, ${fx.eligibleInput.now}
          WHERE ${predicate}`
        const insertQuery = dialect.sqlToQuery(composedInsert)
        const composedInsertBytes = encoder.encode(insertQuery.sql).byteLength
        const composedInsertParams = insertQuery.params.length

        measurements[platform] = {
          predicateBytes,
          predicateParams,
          composedInsertBytes,
          composedInsertParams,
          remainingByteHeadroom: D1_MAX_SQL_BYTES - composedInsertBytes,
          remainingParamHeadroom: D1_MAX_BOUND_PARAMS - composedInsertParams,
        }

        // Verify strict D1 compliance AND substantial headroom for caller-added dual-ownership / recovery SQL.
        expect(predicateBytes).toBeGreaterThan(1_000)
        expect(predicateBytes).toBeLessThan(15_000)
        expect(composedInsertBytes).toBeLessThan(15_000)
        expect(D1_MAX_SQL_BYTES - composedInsertBytes).toBeGreaterThan(85_000)

        expect(predicateParams).toBeLessThanOrEqual(45)
        expect(composedInsertParams).toBeLessThanOrEqual(50)
        expect(D1_MAX_BOUND_PARAMS - composedInsertParams).toBeGreaterThanOrEqual(
          50
        )
      }

      // Sanity check that web binds at most 1 more parameter than phone.
      expect(measurements.web.predicateParams).toBeLessThanOrEqual(
        measurements.ios.predicateParams + 2
      )
    })
  })
})
