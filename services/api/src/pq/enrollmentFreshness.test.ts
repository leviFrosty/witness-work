import { sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { PasskeyClient } from '../test/passkeys'
import {
  CONTINUITY_CONFIRMATIONS,
  addDraftCohortMembers,
  continuityDb,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
} from '../continuity/index'
import {
  reserveAccountProofGuard,
  stageAccountEnrollmentAttempt,
  ACCOUNT_PROOF_DRAIN_SECONDS,
} from './accountReservation'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
import {
  ACCOUNT_LIMITS,
  parseRefreshToken,
  rekeyNewKeyMessage,
} from '../accounts/contracts'
import { createAccountsRoutes } from '../accounts/route'
import {
  accountProofGuards,
  accountProofs,
  accountSessions,
  accounts,
  passkeys,
  type SessionMethod,
  type SessionPlatform,
} from '../accounts/schema'
import {
  closeSession,
  createSession,
  refreshSession,
  revokeSession,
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
import { issueTicket } from '../accounts/passkeyTokens'
import {
  accountEnvelope,
  bearer,
  openTestSession,
  postJson,
  requestJson,
} from '../test/accounts'
import { createHarness, type Harness } from '../test/buddies'
import { SigningKey, b64u, randomBytes, randomId } from '../test/buddiesClient'
import {
  FINAL_ENROLLMENT_ALLOWED_PLATFORMS,
  FINAL_ENROLLMENT_FRESHNESS_WINDOW_MS,
  FINAL_ENROLLMENT_PHONE_PLATFORMS,
  FINAL_ENROLLMENT_WEB_METHODS,
  freshFinalEnrollmentAuthSql,
  type FinalEnrollmentFreshnessInput,
} from './enrollmentFreshness'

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
const WINDOW_MS = ACCOUNT_LIMITS.stepUpMs

let h: Harness
let dbClockSeconds: number

const setDbClock = (ms: number) => {
  dbClockSeconds = Math.floor(ms / 1_000)
  h.accountsDb!.db.function('unixepoch', () => dbClockSeconds)
}

interface SyntheticCommitRow {
  id: number
  account_id: string
  session_id: string
  key_epoch: number
  note: string
}

const syntheticFinalCommitLog = sqliteTable('synthetic_final_commit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: text('account_id').notNull(),
  sessionId: text('session_id').notNull(),
  keyEpoch: integer('key_epoch').notNull(),
  note: text('note').notNull(),
})

/**
 * Creates a synthetic, test-only table inside in-memory MemoryD1 so tests can
 * verify real guarded SQL mutations (`INSERT ... SELECT ... WHERE` and
 * `UPDATE ... WHERE`) without touching any production D1 table or schema
 * migration.
 */
const initSyntheticCommitTable = () => {
  h.accountsDb!.db.exec(`
    CREATE TABLE synthetic_final_commit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      key_epoch INTEGER NOT NULL,
      note TEXT NOT NULL
    )
  `)
}

const syntheticCommitRows = (): SyntheticCommitRow[] =>
  h
    .accountsDb!.db.prepare(
      'SELECT id, account_id, session_id, key_epoch, note FROM synthetic_final_commit_log ORDER BY id'
    )
    .all() as unknown as SyntheticCommitRow[]

/**
 * Executes a real guarded D1 `INSERT ... SELECT ... WHERE` composing
 * `freshFinalEnrollmentAuthSql(input)` and returns whether the guarded write
 * actually landed (1 row written vs. 0 rows written).
 */
const attemptGuardedInsert = async (
  input: FinalEnrollmentFreshnessInput,
  note = 'commit'
): Promise<{ written: boolean; changed: number }> => {
  const db = accountsDb(h.env.ACCOUNTS_DB!)
  const accountId =
    input &&
    typeof input === 'object' &&
    input.auth &&
    typeof input.auth === 'object'
      ? String((input.auth as { accountId?: unknown }).accountId ?? 'invalid')
      : 'invalid'
  const sessionId =
    input &&
    typeof input === 'object' &&
    input.auth &&
    typeof input.auth === 'object'
      ? String((input.auth as { sessionId?: unknown }).sessionId ?? 'invalid')
      : 'invalid'
  const keyEpoch =
    input &&
    typeof input === 'object' &&
    input.auth &&
    typeof input.auth === 'object'
      ? Number((input.auth as { keyEpoch?: unknown }).keyEpoch ?? -1)
      : -1
  const safeEpoch = Number.isSafeInteger(keyEpoch) ? keyEpoch : -1

  const result = await db.run(
    sql`INSERT INTO synthetic_final_commit_log (account_id, session_id, key_epoch, note)
      SELECT ${accountId}, ${sessionId}, ${safeEpoch}, ${note}
      WHERE ${freshFinalEnrollmentAuthSql(input)}`
  )
  const changed = changes(result)
  return { written: changed === 1, changed }
}

/** Creates an active v1 account in MemoryD1 and returns its id and signing key. */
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

/**
 * Opens a session via real `sessionStore.createSession` (the exact writer used
 * by `session.ts` and `webSignup.ts`) and mints a verified `AccountAuth` from
 * `signAccessToken` + `verifyAccessToken`.
 */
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

const withFakeDate = async <T>(
  startMs: number,
  fn: (advance: (ms: number) => void) => Promise<T>
): Promise<T> => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(startMs)
  try {
    return await fn((ms) => vi.setSystemTime(Date.now() + ms))
  } finally {
    vi.useRealTimers()
  }
}

const verifyTokenAuth = async (
  accessToken: string,
  now: number
): Promise<AccountAuth> => {
  const claims = await verifyAccessToken(
    (await accessTokenKeys(h.env))!,
    accessToken,
    now
  )
  if (!claims) throw new Error('expected access token to verify')
  return {
    accountId: claims.accountId,
    sessionId: claims.sessionId,
    platform: claims.platform,
    keyEpoch: claims.keyEpoch,
    ...(claims.proofGuard ? { proofGuard: true as const } : {}),
    ...(claims.proofVersion === 2 ? { proofVersion: 2 as const } : {}),
  }
}

beforeEach(async () => {
  h = await createHarness()
  setDbClock(BASE_NOW)
  initSyntheticCommitTable()
})

describe('freshFinalEnrollmentAuthSql', () => {
  it('requires live account-owned passkey membership at the guarded write, including same-batch removal', async () => {
    const db = accountsDb(h.env.ACCOUNTS_DB!)
    const { accountId, key } = await createTestAccount()
    const other = await createTestAccount()
    const credentialId = await seedPasskey(accountId, BASE_NOW)
    const laterRegistration = await seedPasskey(accountId, BASE_NOW + 2)
    const unrelated = await seedPasskey(other.accountId, BASE_NOW)
    const { auth } = await createRealSessionWithAuth({
      accountId,
      accountPub: key.publicKey,
      platform: 'web',
      method: 'passkey',
      stepUpCredentialId: credentialId,
      now: BASE_NOW,
    })
    // Post-open step-up with another account's credential fails closed (isolated to ownership).
    await stepUpUpdate(
      db,
      { accountId, sessionId: auth.sessionId, credentialId: unrelated },
      BASE_NOW + 1
    )
    expect(
      (await attemptGuardedInsert({ auth, now: BASE_NOW + 1 })).written
    ).toBe(false)
    // Post-open step-up predating the passkey's created_at fails closed (isolated to passkey age).
    await stepUpUpdate(
      db,
      { accountId, sessionId: auth.sessionId, credentialId: laterRegistration },
      BASE_NOW + 1
    )
    expect(
      (await attemptGuardedInsert({ auth, now: BASE_NOW + 2 })).written
    ).toBe(false)
    // Post-open step-up with the account's live passkey succeeds.
    await stepUpUpdate(
      db,
      { accountId, sessionId: auth.sessionId, credentialId },
      BASE_NOW + 1
    )
    const input = { auth, now: BASE_NOW + 1 }
    expect((await attemptGuardedInsert(input, 'initial')).written).toBe(true)
    const update = () =>
      db
        .update(syntheticFinalCommitLog)
        .set({ note: 'updated' })
        .where(freshFinalEnrollmentAuthSql(input))
    expect(changes(await update())).toBe(1)
    const [removed, raced] = await db.batch([
      db
        .delete(passkeys)
        .where(sql`${passkeys.credentialId} = ${credentialId}`),
      update(),
    ])
    expect(changes(removed)).toBe(1)
    expect(changes(raced)).toBe(0)
    expect((await attemptGuardedInsert(input)).written).toBe(false)
  })

  it('requires an explicit post-open HTTP passkey step-up on web, refuses ticket redemption and same-ms ambiguity, and honors removal immediately', async () => {
    await withFakeDate(BASE_NOW, async (advance) => {
      const client = new PasskeyClient((method, path, body, headers) =>
        requestJson(app, h.env, method, path, body, headers)
      )
      const phone = await openTestSession(app, h.env)
      const { added, passkey } = await client.register(phone)
      expect(added.status).toBe(200)

      const open = async (ticket: string) => {
        const { reply } = await client.openWeb(phone.key, ticket)
        expect(reply.status).toBe(201)
        const session = { key: phone.key, ...reply.body }
        const auth = await verifyTokenAuth(session.accessToken, Date.now())
        return { session, auth }
      }
      const allowed = async (auth: AccountAuth, now = Date.now()) =>
        (await attemptGuardedInsert({ auth, now })).written

      // Immediate passkey ticket open sets step_up_at === created_at and is refused.
      const immediateSignIn = await client.signIn(passkey)
      expect(immediateSignIn.assert.status).toBe(200)
      const immediateWeb = await open(immediateSignIn.assert.body.ticket)
      expect(await allowed(immediateWeb.auth)).toBe(false)

      // Delayed ("old") passkey ticket redemption 90s after assertion (within 2m TTL):
      // nominal step_up_at === created_at is refused both at open and once assertion > 5m old.
      advance(1_000)
      const assertionAt = Date.now()
      const delayedSignIn = await client.signIn(passkey)
      expect(delayedSignIn.assert.status).toBe(200)
      advance(90_000)
      const openAt = Date.now()
      const signedIn = await open(delayedSignIn.assert.body.ticket)
      const signedInRow = h
        .accountsDb!.db.prepare(
          'SELECT created_at, step_up_at, step_up_credential_id FROM account_sessions WHERE id = ?'
        )
        .get(signedIn.auth.sessionId) as {
        created_at: number
        step_up_at: number
        step_up_credential_id: string | null
      }
      expect(signedInRow).toEqual({
        created_at: openAt,
        step_up_at: openAt,
        step_up_credential_id: passkey.credentialId,
      })
      expect(await allowed(signedIn.auth, openAt)).toBe(false)
      expect(await allowed(signedIn.auth, assertionAt + WINDOW_MS + 1)).toBe(
        false
      )

      // Same-ms HTTP step-up (step_up_at === created_at) is ambiguous and refused.
      const sameMsStep = await client.stepUp(signedIn.session, passkey)
      expect(sameMsStep.assert.status).toBe(200)
      expect(sameMsStep.assert.body.stepUpAt).toBe(openAt)
      expect(await allowed(signedIn.auth, openAt)).toBe(false)

      // Explicit HTTP passkey step-up strictly after open (+1 ms) grants eligibility
      // for the exact 5-minute window.
      advance(1)
      const stepUpAt = Date.now()
      const postOpenStep = await client.stepUp(signedIn.session, passkey)
      expect(postOpenStep.assert.status).toBe(200)
      expect(postOpenStep.assert.body.stepUpAt).toBe(stepUpAt)
      expect(await allowed(signedIn.auth, stepUpAt)).toBe(true)
      expect(await allowed(immediateWeb.auth, stepUpAt)).toBe(false)
      expect(await allowed(signedIn.auth, stepUpAt + WINDOW_MS)).toBe(true)
      expect(await allowed(signedIn.auth, stepUpAt + WINDOW_MS + 1)).toBe(false)

      // Recovery open is refused on open and on same-ms step-up, and accepted after +1 ms step-up.
      const { ticket } = await issueTicket(
        h.env,
        { kind: 'recovery', accountId: phone.accountId },
        Date.now()
      )
      const recovered = await open(ticket)
      expect(await allowed(recovered.auth)).toBe(false)
      const recoveredSameMs = await client.stepUp(recovered.session, passkey)
      expect(recoveredSameMs.assert.status).toBe(200)
      expect(await allowed(recovered.auth)).toBe(false)
      advance(1)
      const recoveredStep = await client.stepUp(recovered.session, passkey)
      expect(recoveredStep.assert.status).toBe(200)
      expect(await allowed(recovered.auth)).toBe(true)

      // Removing the passkey immediately invalidates both stepped-up web sessions.
      expect((await client.remove(phone, passkey.credentialId)).status).toBe(
        200
      )
      expect(await allowed(signedIn.auth)).toBe(false)
      expect(await allowed(recovered.auth)).toBe(false)
    })
  })

  it('refuses a pre-rekey passkey ticket redeemed after account rekey until a fresh post-open HTTP step-up completes', async () => {
    await withFakeDate(BASE_NOW, async (advance) => {
      const client = new PasskeyClient((method, path, body, headers) =>
        requestJson(app, h.env, method, path, body, headers)
      )
      const phone = await openTestSession(app, h.env)
      const { added, passkey } = await client.register(phone)
      expect(added.status).toBe(200)

      // Passkey assertion occurs BEFORE account rekey (ticket valid for 2 minutes).
      advance(1_000)
      const preRekeySignIn = await client.signIn(passkey)
      expect(preRekeySignIn.assert.status).toBe(200)

      // Account rekeys to a new key (keyEpoch = 1) 9s after the passkey assertion.
      advance(9_000)
      const rekeyAt = Date.now()
      const newKey = await SigningKey.generate()
      const envelope = await accountEnvelope('account/rekey', phone.key, {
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
        bearer(phone.accessToken)
      )
      expect(rekeyRes.status).toBe(200)

      // 90s after rekey (99s after assertion, within 2m ticket TTL), redeeming the
      // pre-rekey passkey ticket with newKey succeeds and sets step_up_at = created_at > key_changed_at.
      advance(90_000)
      const openAt = Date.now()
      const opened = await client.openWeb(newKey, preRekeySignIn.assert.body.ticket)
      expect(opened.reply.status).toBe(201)
      const webSession = { key: newKey, ...opened.reply.body }
      const webAuth = await verifyTokenAuth(webSession.accessToken, openAt)
      expect(webAuth.keyEpoch).toBe(1)

      const row = h
        .accountsDb!.db.prepare(
          'SELECT key_epoch, created_at, step_up_at, step_up_credential_id FROM account_sessions WHERE id = ?'
        )
        .get(webAuth.sessionId) as {
        key_epoch: number
        created_at: number
        step_up_at: number
        step_up_credential_id: string | null
      }
      expect(row).toEqual({
        key_epoch: 1,
        created_at: openAt,
        step_up_at: openAt,
        step_up_credential_id: passkey.credentialId,
      })
      expect(row.step_up_at).toBeGreaterThan(rekeyAt)

      // Ticket redemption alone MUST be refused despite step_up_at > key_changed_at.
      expect(
        (
          await attemptGuardedInsert(
            {
              auth: webAuth,
              accountId: phone.accountId,
              keyEpoch: 1,
              now: openAt,
            },
            'pre-rekey-ticket-redeemed-post-rekey'
          )
        ).written
      ).toBe(false)

      // Same-ms HTTP step-up at openAt is also refused.
      const sameMsStep = await client.stepUp(webSession, passkey)
      expect(sameMsStep.assert.status).toBe(200)
      expect(
        (
          await attemptGuardedInsert(
            {
              auth: webAuth,
              accountId: phone.accountId,
              keyEpoch: 1,
              now: openAt,
            },
            'pre-rekey-same-ms-stepup'
          )
        ).written
      ).toBe(false)

      // Real HTTP passkey step-up strictly after open (+1 ms) and after rekey succeeds.
      advance(1)
      const stepUpAt = Date.now()
      const freshStep = await client.stepUp(webSession, passkey)
      expect(freshStep.assert.status).toBe(200)
      expect(freshStep.assert.body.stepUpAt).toBe(stepUpAt)
      expect(
        (
          await attemptGuardedInsert(
            {
              auth: webAuth,
              accountId: phone.accountId,
              keyEpoch: 1,
              now: stepUpAt,
            },
            'post-rekey-http-stepup'
          )
        ).written
      ).toBe(true)
      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        'post-rekey-http-stepup',
      ])
    })
  })

  it.each(['ios', 'android', 'web'] as const)(
    'rejects platform drift, same-ms rekey and deleted %s accounts',
    async (platform) => {
      const { accountId, key } = await createTestAccount()
      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const credentialId =
        platform === 'web' ? await seedPasskey(accountId, BASE_NOW - 1) : null
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform,
        method: platform === 'web' ? 'passkey' : 'attestation',
        stepUpCredentialId: credentialId,
        now: platform === 'web' ? BASE_NOW - 1 : BASE_NOW,
      })
      if (platform === 'web') {
        await stepUpUpdate(
          db,
          { accountId, sessionId: auth.sessionId, credentialId: credentialId! },
          BASE_NOW
        )
      }
      for (const claimed of ['ios', 'android', 'web'] as const) {
        expect(
          (
            await attemptGuardedInsert({
              auth: { ...auth, platform: claimed },
              now: BASE_NOW,
            })
          ).written
        ).toBe(claimed === platform)
      }
      await db
        .update(accounts)
        .set({ keyChangedAt: new Date(BASE_NOW) })
        .where(sql`${accounts.id} = ${accountId}`)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW })).written
      ).toBe(false)
      await db
        .update(accounts)
        .set({ keyChangedAt: new Date(BASE_NOW - 1) })
        .where(sql`${accounts.id} = ${accountId}`)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW })).written
      ).toBe(true)
      await db.delete(accounts).where(sql`${accounts.id} = ${accountId}`)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW })).written
      ).toBe(false)
    }
  )

  it.each(['ios', 'web'] as const)(
    'requires fresh %s evidence after enrollment staging and the database drain',
    async (platform) => {
      const { accountId, key } = await createTestAccount()
      const accountPub = key.publicKey
      const credentialId = await seedPasskey(accountId, BASE_NOW - 1)
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub,
        platform,
        now: platform === 'web' ? BASE_NOW - 1 : BASE_NOW,
        method: platform === 'web' ? 'passkey' : 'attestation',
        stepUpCredentialId: platform === 'web' ? credentialId : null,
      })
      if (platform === 'web') {
        await stepUpUpdate(
          accountsDb(h.env.ACCOUNTS_DB!),
          { accountId, sessionId: auth.sessionId, credentialId },
          BASE_NOW
        )
      }
      // Positive control: before the drain, the auth predicate itself is eligible,
      // so the 0-row write below isolates the incomplete database-clock drain.
      expect(
        (
          await attemptGuardedInsert(
            { auth, accountId, keyEpoch: 0, now: BASE_NOW },
            'pre-drain-auth-eligible'
          )
        ).written
      ).toBe(true)
      const db = continuityDb(h.env.ACCOUNTS_DB!)
      const cohortId = 'freshness-test'
      const appBuild = '1.50.0+1'
      const now = BASE_NOW
      expect(
        (
          await freezeMigrationPopulation(db, {
            eligibleWithDataPopulation: 1,
            eligibleNoDataPopulation: 0,
            confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
            now,
          })
        ).ok
      ).toBe(true)
      expect(
        (await createDraftCohort(db, { cohortId, plannedMemberCount: 1, now }))
          .ok
      ).toBe(true)
      expect(
        (
          await addDraftCohortMembers(db, {
            cohortId,
            members: [
              {
                accountId,
                priorData: true,
                isCanary: true,
                platform,
                appBuild,
              },
            ],
            now,
          })
        ).ok
      ).toBe(true)
      expect((await freezeCohort(db, { cohortId, now })).ok).toBe(true)
      expect(
        (
          await expandRolloutToCohort(db, {
            cohortId,
            expectedStateVersion: 1,
            confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
            now,
          })
        ).ok
      ).toBe(true)
      const staged = await stageAccountEnrollmentAttempt(h.env, {
        auth,
        idempotencyKey: 'freshness-reservation',
        deviceMode: 'returning_device',
        appBuild,
        now,
      })
      if (!staged.ok) throw new Error(staged.code)
      const { attemptId, challenge } = staged
      const reserve = (caller: AccountAuth, at: number) =>
        reserveAccountProofGuard(h.env, {
          auth: caller,
          appBuild,
          attemptId,
          challenge,
          now: at,
        })
      const write = async (caller: AccountAuth, at: number) =>
        changes(
          await accountsDb(h.env.ACCOUNTS_DB!).run(
            sql`INSERT INTO synthetic_final_commit_log (account_id, session_id, key_epoch, note)
        SELECT account_id, ${caller.sessionId}, 0, 'after-drain' FROM account_proof_guards
        WHERE account_id = ${accountId} AND reserved_at + ${ACCOUNT_PROOF_DRAIN_SECONDS} < unixepoch()
          AND ${freshFinalEnrollmentAuthSql({ auth: caller, accountId, keyEpoch: 0, now: at })}`
          )
        )
      expect(await reserve(auth, now)).toMatchObject({
        ok: true,
        status: 'draining',
      })
      expect(await write(auth, now)).toBe(0)
      const later = now + DRAIN_AFTER_MS
      setDbClock(later)
      expect(await reserve(auth, later)).toMatchObject({
        ok: true,
        status: 'ready',
      })
      expect(await write(auth, later)).toBe(0)
      let current = auth
      if (platform === 'web') {
        await stepUpUpdate(
          accountsDb(h.env.ACCOUNTS_DB!),
          { accountId, sessionId: auth.sessionId, credentialId },
          later
        )
      } else {
        current = (
          await createRealSessionWithAuth({
            accountId,
            accountPub,
            platform,
            method: 'attestation',
            renews: auth.sessionId,
            now: later,
            proofGuard: true,
          })
        ).auth
      }
      expect(await reserve(current, later)).toMatchObject({
        ok: true,
        status: 'ready',
        created: false,
      })
      expect(await write(current, later)).toBe(1)
    }
  )

  it('reuses ACCOUNT_LIMITS.stepUpMs (5 minutes) and excludes dev platform', () => {
    expect(FINAL_ENROLLMENT_FRESHNESS_WINDOW_MS).toBe(ACCOUNT_LIMITS.stepUpMs)
    expect(FINAL_ENROLLMENT_FRESHNESS_WINDOW_MS).toBe(300_000)
    expect(FINAL_ENROLLMENT_PHONE_PLATFORMS).toEqual(['ios', 'android'])
    expect(FINAL_ENROLLMENT_ALLOWED_PLATFORMS).toEqual([
      'ios',
      'android',
      'web',
    ])
    expect(FINAL_ENROLLMENT_WEB_METHODS).toEqual([
      'passkey',
      'approval',
      'recovery',
      'signup',
    ])
  })

  describe('phone provenance (ios & android)', () => {
    for (const platform of ['ios', 'android'] as const) {
      it(`${platform}: enforces exact 5-minute window on server created_at with explicit method=attestation`, async () => {
        const { accountId, key } = await createTestAccount()
        const { auth } = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform,
          method: 'attestation',
          proofGuard: true,
          now: BASE_NOW,
        })

        // Future timestamp (created_at = BASE_NOW > now = BASE_NOW - 1) fails closed.
        expect(
          (await attemptGuardedInsert({ auth, now: BASE_NOW - 1 }, 'future'))
            .written
        ).toBe(false)

        // Exact 0 ms age succeeds.
        expect(
          (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'age-0')).written
        ).toBe(true)

        // Exact 5-minute boundary (300_000 ms) succeeds, matching stepUp.ts.
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW + WINDOW_MS },
              'age-300000'
            )
          ).written
        ).toBe(true)

        // 1 ms past the 5-minute window fails closed.
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW + WINDOW_MS + 1 },
              'age-300001'
            )
          ).written
        ).toBe(false)

        // After the 1021-second drain, the pre-drain session is stale and fails closed.
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW + DRAIN_AFTER_MS },
              'after-drain'
            )
          ).written
        ).toBe(false)

        expect(syntheticCommitRows().map((r) => r.note)).toEqual([
          'age-0',
          'age-300000',
        ])
      })

      it(`${platform}: rejects stale phone session even after refreshSession updates rotated_at, or step_up_at is set, or client claims biometric presence`, async () => {
        const { accountId, key } = await createTestAccount()
        const { issued, auth } = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform,
          method: 'attestation',
          now: BASE_NOW,
        })

        const afterDrain = BASE_NOW + DRAIN_AFTER_MS
        const db = accountsDb(h.env.ACCOUNTS_DB!)
        const keys = (await accessTokenKeys(h.env))!

        // Refresh the stale phone session via real refreshSession: updates rotated_at to afterDrain.
        const parsed = parseRefreshToken(issued.refreshToken)!
        const refreshed = await refreshSession(
          db,
          refreshKeys(keys),
          parsed,
          afterDrain
        )
        expect('issued' in refreshed).toBe(true)

        const rowAfterRefresh = h
          .accountsDb!.db.prepare(
            'SELECT created_at, rotated_at FROM account_sessions WHERE id = ?'
          )
          .get(auth.sessionId) as { created_at: number; rotated_at: number }
        expect(rowAfterRefresh.created_at).toBe(BASE_NOW)
        expect(rowAfterRefresh.rotated_at).toBe(afterDrain)

        // Refresh time (`rotated_at`) MUST NOT prove freshness.
        expect(
          (await attemptGuardedInsert({ auth, now: afterDrain }, 'rotated'))
            .written
        ).toBe(false)

        // Writing a fresh step_up_at onto a phone session MUST NOT substitute for phone attestation.
        await stepUpUpdate(
          db,
          {
            accountId,
            sessionId: auth.sessionId,
            credentialId: randomId(),
          },
          afterDrain
        )
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: afterDrain },
              'phone-step-up'
            )
          ).written
        ).toBe(false)

        // Client-claimed extra properties / capabilities / biometric flags are ignored.
        const clientClaimedAuth = {
          ...auth,
          capabilities: ['sync-everyone'],
          biometricVerified: true,
          userPresenceVerified: true,
          freshAt: afterDrain,
        } as AccountAuth
        expect(
          (
            await attemptGuardedInsert(
              { auth: clientClaimedAuth, now: afterDrain },
              'client-claim'
            )
          ).written
        ).toBe(false)

        expect(syntheticCommitRows()).toHaveLength(0)
      })

      it(`${platform}: accepts a genuinely re-attested renewal after the 1021s drain while rejecting the superseded session`, async () => {
        const { accountId, key } = await createTestAccount()
        const initial = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform,
          method: 'attestation',
          now: BASE_NOW,
        })

        // Refreshing a *fresh* attested session does not invalidate its fresh created_at.
        const db = accountsDb(h.env.ACCOUNTS_DB!)
        const keys = (await accessTokenKeys(h.env))!
        const earlyRefreshAt = BASE_NOW + 60_000
        const earlyRefresh = await refreshSession(
          db,
          refreshKeys(keys),
          parseRefreshToken(initial.issued.refreshToken)!,
          earlyRefreshAt
        )
        expect('issued' in earlyRefresh).toBe(true)
        expect(
          (
            await attemptGuardedInsert(
              { auth: initial.auth, now: earlyRefreshAt },
              'fresh-with-refresh'
            )
          ).written
        ).toBe(true)

        // After 1021s drain, phone re-attests by renewing its live session (`renews`).
        const renewAt = BASE_NOW + DRAIN_AFTER_MS + 5_000
        const renewed = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform,
          method: 'attestation',
          renews: initial.auth.sessionId,
          now: renewAt,
        })

        // Old session was revoked (`ended_reason = 'renewed'`) and stale -> fails closed.
        expect(
          (
            await attemptGuardedInsert(
              { auth: initial.auth, now: renewAt },
              'old-renewed'
            )
          ).written
        ).toBe(false)

        // New genuinely re-attested session succeeds within 5 minutes and fails 1 ms later.
        expect(
          (
            await attemptGuardedInsert(
              { auth: renewed.auth, now: renewAt + WINDOW_MS },
              'new-renewed-boundary'
            )
          ).written
        ).toBe(true)
        expect(
          (
            await attemptGuardedInsert(
              { auth: renewed.auth, now: renewAt + WINDOW_MS + 1 },
              'new-renewed-stale'
            )
          ).written
        ).toBe(false)

        expect(syntheticCommitRows().map((r) => r.note)).toEqual([
          'fresh-with-refresh',
          'new-renewed-boundary',
        ])
      })

      it(`${platform}: rejects null/legacy, dev, web, and unknown session methods even with fresh created_at`, async () => {
        const { accountId, key } = await createTestAccount()
        const { auth } = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform,
          method: 'attestation',
          now: BASE_NOW,
        })

        for (const badMethod of [
          null,
          'dev',
          'passkey',
          'approval',
          'recovery',
          'signup',
          'biometric',
          '',
        ]) {
          h.accountsDb!.db.prepare(
            'UPDATE account_sessions SET method = ? WHERE id = ?'
          ).run(badMethod, auth.sessionId)
          expect(
            (
              await attemptGuardedInsert(
                { auth, now: BASE_NOW + 1_000 },
                `bad-method-${String(badMethod)}`
              )
            ).written
          ).toBe(false)
        }
        expect(syntheticCommitRows()).toHaveLength(0)
      })
    }
  })

  describe('web provenance (post-open session-bound step_up_at & server-authorized open)', () => {
    it('refuses all web open methods and same-ms step-up, and enforces exact 5-minute bounds after post-open step-up', async () => {
      const { accountId, key } = await createTestAccount()
      const db = accountsDb(h.env.ACCOUNTS_DB!)

      const cases: Array<{
        method: (typeof FINAL_ENROLLMENT_WEB_METHODS)[number]
        stepUpCredentialId: string | null
      }> = [
        { method: 'passkey', stepUpCredentialId: await seedPasskey(accountId) },
        { method: 'signup', stepUpCredentialId: await seedPasskey(accountId) },
        { method: 'approval', stepUpCredentialId: null },
        { method: 'recovery', stepUpCredentialId: null },
      ]

      for (const testCase of cases) {
        const { auth } = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform: 'web',
          method: testCase.method,
          stepUpCredentialId: testCase.stepUpCredentialId,
          now: BASE_NOW,
        })

        // Initial web open (step_up_at === created_at) never qualifies, across all methods.
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW - 1 },
              `${testCase.method}-open-future`
            )
          ).written
        ).toBe(false)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW },
              `${testCase.method}-open-0`
            )
          ).written
        ).toBe(false)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW + 1 },
              `${testCase.method}-open-1`
            )
          ).written
        ).toBe(false)

        // Same-ms step-up (step_up_at === created_at) remains ambiguous and refused.
        const stepCred =
          testCase.stepUpCredentialId ?? (await seedPasskey(accountId))
        await stepUpUpdate(
          db,
          { accountId, sessionId: auth.sessionId, credentialId: stepCred },
          BASE_NOW
        )
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW },
              `${testCase.method}-same-ms-stepup`
            )
          ).written
        ).toBe(false)

        // Explicit post-open step-up (step_up_at = BASE_NOW + 1 > created_at) qualifies
        // for the exact 5-minute window and fails outside it.
        const stepUpAt = BASE_NOW + 1
        await stepUpUpdate(
          db,
          { accountId, sessionId: auth.sessionId, credentialId: stepCred },
          stepUpAt
        )
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: stepUpAt - 1 },
              `${testCase.method}-stepup-future`
            )
          ).written
        ).toBe(false)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: stepUpAt },
              `${testCase.method}-stepup-0`
            )
          ).written
        ).toBe(true)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: stepUpAt + WINDOW_MS },
              `${testCase.method}-stepup-boundary`
            )
          ).written
        ).toBe(true)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: stepUpAt + WINDOW_MS + 1 },
              `${testCase.method}-stepup-stale`
            )
          ).written
        ).toBe(false)
      }

      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        'passkey-stepup-0',
        'passkey-stepup-boundary',
        'signup-stepup-0',
        'signup-stepup-boundary',
        'approval-stepup-0',
        'approval-stepup-boundary',
        'recovery-stepup-0',
        'recovery-stepup-boundary',
      ])
    })

    it('after 1021s drain: initially eligible stepped-up web session is not extended by sliding refresh, while fresh stepUpUpdate restores exact 5-minute bounds', async () => {
      const { accountId, key } = await createTestAccount()
      const credentialId = await seedPasskey(accountId, BASE_NOW)
      const { issued, auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'web',
        method: 'passkey',
        stepUpCredentialId: credentialId,
        now: BASE_NOW,
      })

      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const keys = (await accessTokenKeys(h.env))!

      // Step up strictly after open to establish initial eligibility before the drain.
      const initialStepUpAt = BASE_NOW + 1_000
      await stepUpUpdate(
        db,
        { accountId, sessionId: auth.sessionId, credentialId },
        initialStepUpAt
      )
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: initialStepUpAt },
            'web-initial-eligible'
          )
        ).written
      ).toBe(true)

      const afterDrain = initialStepUpAt + DRAIN_AFTER_MS

      // Sliding web refresh moves rotated_at and expires_at, NOT step_up_at.
      const refreshed = await refreshSession(
        db,
        refreshKeys(keys),
        parseRefreshToken(issued.refreshToken)!,
        afterDrain
      )
      expect('issued' in refreshed).toBe(true)
      const rowAfterRefresh = h
        .accountsDb!.db.prepare(
          'SELECT created_at, rotated_at, expires_at, step_up_at FROM account_sessions WHERE id = ?'
        )
        .get(auth.sessionId) as {
        created_at: number
        rotated_at: number
        expires_at: number
        step_up_at: number
      }
      expect(rowAfterRefresh).toEqual({
        created_at: BASE_NOW,
        rotated_at: afterDrain,
        expires_at: afterDrain + ACCOUNT_LIMITS.webSessionMs,
        step_up_at: initialStepUpAt,
      })
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: afterDrain },
            'web-refreshed-only'
          )
        ).written
      ).toBe(false)

      // Server-verified WebAuthn step-up (`stepUpUpdate`) restores freshness for 5 minutes.
      const stepUpAt = afterDrain + 2_000
      await stepUpUpdate(
        db,
        {
          accountId,
          sessionId: auth.sessionId,
          credentialId,
        },
        stepUpAt
      )

      expect(
        (
          await attemptGuardedInsert(
            { auth, now: stepUpAt - 1 },
            'web-stepup-future'
          )
        ).written
      ).toBe(false)
      expect(
        (await attemptGuardedInsert({ auth, now: stepUpAt }, 'web-stepup-0'))
          .written
      ).toBe(true)
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: stepUpAt + WINDOW_MS },
            'web-stepup-boundary'
          )
        ).written
      ).toBe(true)
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: stepUpAt + WINDOW_MS + 1 },
            'web-stepup-stale'
          )
        ).written
      ).toBe(false)

      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        'web-initial-eligible',
        'web-stepup-0',
        'web-stepup-boundary',
      ])
    })

    it('rejects missing, future, inconsistent, or malformed web step-up and method provenance', async () => {
      const { accountId, key } = await createTestAccount()
      const credentialId = await seedPasskey(accountId, BASE_NOW - 10)
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'web',
        method: 'passkey',
        stepUpCredentialId: credentialId,
        now: BASE_NOW - 10,
      })

      const resetValid = () => {
        h.accountsDb!.db.prepare(
          `UPDATE account_sessions
             SET method = 'passkey', created_at = ?, step_up_at = ?, step_up_credential_id = ?
             WHERE id = ?`
        ).run(BASE_NOW - 10, BASE_NOW, credentialId, auth.sessionId)
      }

      // Positive control: valid post-open step-up passes before single-field corruptions.
      resetValid()
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'baseline'))
          .written
      ).toBe(true)

      // Missing step_up_at even when created_at is fresh.
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET step_up_at = NULL WHERE id = ?'
      ).run(auth.sessionId)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'null-stepup'))
          .written
      ).toBe(false)

      // Future step_up_at (+1 ms).
      resetValid()
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET step_up_at = ? WHERE id = ?'
      ).run(BASE_NOW + 1, auth.sessionId)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'future-stepup'))
          .written
      ).toBe(false)

      // Future created_at (+1 ms) with step_up_at equal to now.
      resetValid()
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET created_at = ?, step_up_at = ? WHERE id = ?'
      ).run(BASE_NOW + 1, BASE_NOW, auth.sessionId)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'future-created'))
          .written
      ).toBe(false)

      // Same-millisecond ambiguity: step_up_at === created_at.
      resetValid()
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET created_at = ?, step_up_at = ? WHERE id = ?'
      ).run(BASE_NOW, BASE_NOW, auth.sessionId)
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: BASE_NOW },
            'stepup-same-ms-as-open'
          )
        ).written
      ).toBe(false)

      // Impossible ordering: step_up_at earlier than created_at.
      resetValid()
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET created_at = ?, step_up_at = ? WHERE id = ?'
      ).run(BASE_NOW, BASE_NOW - 1, auth.sessionId)
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: BASE_NOW + 1_000 },
            'stepup-before-open'
          )
        ).written
      ).toBe(false)

      // Any web method with post-open step_up_at > created_at but NULL credential id fails closed.
      for (const method of FINAL_ENROLLMENT_WEB_METHODS) {
        resetValid()
        h.accountsDb!.db.prepare(
          'UPDATE account_sessions SET method = ?, step_up_credential_id = NULL WHERE id = ?'
        ).run(method, auth.sessionId)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW },
              `${method}-missing-cred`
            )
          ).written
        ).toBe(false)
      }

      // Empty, whitespace, or non-text (BLOB) step_up_credential_id.
      for (const badCred of [
        '',
        '   ',
        ' cred ',
        '\t',
        '\n',
        new Uint8Array([1, 2, 3]),
      ]) {
        resetValid()
        h.accountsDb!.db.prepare(
          'UPDATE account_sessions SET step_up_credential_id = ? WHERE id = ?'
        ).run(badCred, auth.sessionId)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW },
              `bad-cred-${typeof badCred === 'string' ? badCred : 'blob'}`
            )
          ).written
        ).toBe(false)
      }

      // Invalid/non-web methods on a web session.
      for (const badMethod of [null, 'dev', 'attestation', 'unknown', '']) {
        resetValid()
        h.accountsDb!.db.prepare(
          'UPDATE account_sessions SET method = ? WHERE id = ?'
        ).run(badMethod, auth.sessionId)
        expect(
          (
            await attemptGuardedInsert(
              { auth, now: BASE_NOW },
              `web-bad-method-${String(badMethod)}`
            )
          ).written
        ).toBe(false)
      }

      expect(syntheticCommitRows().map((r) => r.note)).toEqual(['baseline'])
    })
  })

  describe('dev bypass, unknown platforms, and malformed input/DB evidence', () => {
    it('rejects dev bypass sessions (from openTestSession and spoofed auth/rows) and unknown platforms', async () => {
      const devSession = await openTestSession(app, h.env)
      const now = Date.now()
      const devAuth: AccountAuth = {
        accountId: devSession.accountId,
        sessionId: devSession.sessionId,
        platform: 'dev',
        keyEpoch: 0,
      }

      // Real dev bypass session fails closed unconditionally.
      expect(
        (await attemptGuardedInsert({ auth: devAuth, now }, 'dev-real')).written
      ).toBe(false)

      // Spoofing auth.platform as ios/android/web against a dev DB row fails closed.
      for (const spoofed of ['ios', 'android', 'web'] as const) {
        expect(
          (
            await attemptGuardedInsert(
              { auth: { ...devAuth, platform: spoofed }, now },
              `dev-spoof-${spoofed}`
            )
          ).written
        ).toBe(false)
      }

      // Unknown platform in AccountAuth fails closed.
      expect(
        (
          await attemptGuardedInsert(
            {
              auth: { ...devAuth, platform: 'macos' as SessionPlatform },
              now,
            },
            'unknown-platform'
          )
        ).written
      ).toBe(false)

      expect(syntheticCommitRows()).toHaveLength(0)
    })

    it('fails closed on SQLite type-affinity traps (text/float/zero/negative timestamps and epochs)', async () => {
      const { accountId, key } = await createTestAccount()
      const { auth: iosAuth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })
      const webCred = await seedPasskey(accountId, BASE_NOW - 10)
      const { auth: webAuth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'web',
        method: 'passkey',
        stepUpCredentialId: webCred,
        now: BASE_NOW - 10,
      })

      const restoreBaseline = () => {
        h.accountsDb!.db.prepare(
          'UPDATE accounts SET key_changed_at = NULL, key_epoch = 0 WHERE id = ?'
        ).run(accountId)
        h.accountsDb!.db.prepare(
          `UPDATE account_sessions
             SET created_at = ?, expires_at = ?, proof_version = 1, key_epoch = 0
             WHERE id = ?`
        ).run(BASE_NOW, BASE_NOW + ACCOUNT_LIMITS.sessionMs, iosAuth.sessionId)
        h.accountsDb!.db.prepare(
          `UPDATE account_sessions
             SET created_at = ?, step_up_at = ?, expires_at = ?, proof_version = 1, key_epoch = 0
             WHERE id = ?`
        ).run(
          BASE_NOW - 10,
          BASE_NOW,
          BASE_NOW + ACCOUNT_LIMITS.webSessionMs,
          webAuth.sessionId
        )
      }

      // Positive controls: both baselines pass cleanly before each single-column corruption.
      restoreBaseline()
      expect(
        (
          await attemptGuardedInsert(
            { auth: iosAuth, now: BASE_NOW },
            'ios-baseline'
          )
        ).written
      ).toBe(true)
      expect(
        (
          await attemptGuardedInsert(
            { auth: webAuth, now: BASE_NOW },
            'web-baseline'
          )
        ).written
      ).toBe(true)

      // Non-numeric text and blobs stay TEXT/BLOB in SQLite INTEGER columns and
      // sort > INTEGER (`'2026-12-31T00:00:00Z' > 1760000000000` is TRUE in SQLite);
      // typeof(...) = 'integer' must reject them along with floats and non-positive values.
      const mutations: Array<{
        sqlText: string
        params: Array<string | number | Uint8Array>
        auth: AccountAuth
      }> = [
        {
          sqlText: 'UPDATE account_sessions SET created_at = ? WHERE id = ?',
          params: ['2026-12-31T00:00:00Z', iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET created_at = ? WHERE id = ?',
          params: [new Uint8Array([1, 2, 3, 4]), iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET created_at = ? WHERE id = ?',
          params: [BASE_NOW - 0.5, iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET created_at = ? WHERE id = ?',
          params: [0, iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET created_at = ? WHERE id = ?',
          params: [-1_000, iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET expires_at = ? WHERE id = ?',
          params: ['not-a-timestamp', iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET proof_version = ? WHERE id = ?',
          params: ['v1', iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE accounts SET key_epoch = ? WHERE id = ?',
          params: [0.25, accountId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET key_epoch = ? WHERE id = ?',
          params: ['epoch-0', iosAuth.sessionId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET created_at = ? WHERE id = ?',
          params: ['2026-12-31T00:00:00Z', webAuth.sessionId],
          auth: webAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET step_up_at = ? WHERE id = ?',
          params: ['2026-12-31T00:00:00Z', webAuth.sessionId],
          auth: webAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET step_up_at = ? WHERE id = ?',
          params: [new Uint8Array([9, 8, 7]), webAuth.sessionId],
          auth: webAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET step_up_at = ? WHERE id = ?',
          params: [BASE_NOW - 0.25, webAuth.sessionId],
          auth: webAuth,
        },
        {
          sqlText: 'UPDATE account_sessions SET step_up_at = ? WHERE id = ?',
          params: [0, webAuth.sessionId],
          auth: webAuth,
        },
        {
          sqlText: 'UPDATE accounts SET key_changed_at = ? WHERE id = ?',
          params: ['2026-01-01', accountId],
          auth: iosAuth,
        },
        {
          sqlText: 'UPDATE accounts SET key_changed_at = ? WHERE id = ?',
          params: [BASE_NOW + 1, accountId],
          auth: webAuth,
        },
      ]

      for (const [idx, m] of mutations.entries()) {
        restoreBaseline()
        h.accountsDb!.db.prepare(m.sqlText).run(...m.params)
        expect(
          (
            await attemptGuardedInsert(
              { auth: m.auth, now: BASE_NOW },
              `corrupt-${idx}`
            )
          ).written
        ).toBe(false)
      }

      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        'ios-baseline',
        'web-baseline',
      ])
    })

    it('fails closed without throwing on malformed JS inputs, live tickets, v2 auth, or mismatched targets', async () => {
      const { accountId, key } = await createTestAccount()
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })

      const badInputs: unknown[] = [
        null,
        undefined,
        'not-an-object',
        [],
        { auth: null, now: BASE_NOW },
        { auth: { ...auth, accountId: 'short' }, now: BASE_NOW },
        { auth: { ...auth, sessionId: 'short' }, now: BASE_NOW },
        { auth: { ...auth, keyEpoch: undefined }, now: BASE_NOW }, // live ticket shape
        { auth: { ...auth, keyEpoch: -1 }, now: BASE_NOW },
        { auth: { ...auth, keyEpoch: 0.5 }, now: BASE_NOW },
        { auth: { ...auth, keyEpoch: Number.NaN }, now: BASE_NOW },
        { auth: { ...auth, proofVersion: 2 }, now: BASE_NOW },
        { auth: { ...auth, proofVersion: 1 }, now: BASE_NOW },
        { auth: { ...auth, proofGuard: false }, now: BASE_NOW },
        { auth, now: 0 },
        { auth, now: -1 },
        { auth, now: Number.NaN },
        { auth, now: Number.POSITIVE_INFINITY },
        { auth, now: BASE_NOW + 0.5 },
        { auth, now: '1760000000000' },
        { auth, accountId: randomId(), now: BASE_NOW }, // target account mismatch
        { auth, accountId: 'bad-id', now: BASE_NOW },
        { auth, keyEpoch: 1, now: BASE_NOW }, // target epoch mismatch
        { auth, keyEpoch: -1, now: BASE_NOW },
      ]

      for (const [idx, bad] of badInputs.entries()) {
        expect(
          (
            await attemptGuardedInsert(
              bad as FinalEnrollmentFreshnessInput,
              `bad-input-${idx}`
            )
          ).written
        ).toBe(false)
      }

      // Exact matching optional accountId & keyEpoch succeeds.
      expect(
        (
          await attemptGuardedInsert(
            { auth, accountId, keyEpoch: 0, now: BASE_NOW },
            'exact-target'
          )
        ).written
      ).toBe(true)
      expect(syntheticCommitRows().map((r) => r.note)).toEqual(['exact-target'])
    })
  })

  describe('live session, suspension, rekey, committed proof, account/session switch, and atomic batch races', () => {
    it('rejects revoked, signed-out, ended_reason-marked, and expired (including exact expires_at === now) sessions', async () => {
      const { accountId, key } = await createTestAccount()
      const db = accountsDb(h.env.ACCOUNTS_DB!)

      const s1 = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })
      const s2 = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'android',
        method: 'attestation',
        now: BASE_NOW,
      })

      // Sign out s1.
      await closeSession(db, accountId, s1.auth.sessionId, BASE_NOW + 1_000)
      expect(
        (
          await attemptGuardedInsert(
            { auth: s1.auth, now: BASE_NOW + 2_000 },
            'signed-out'
          )
        ).written
      ).toBe(false)

      // Revoke s2 from a third fresh stepped-up web session.
      const s3Cred = await seedPasskey(accountId, BASE_NOW)
      const s3 = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'web',
        method: 'passkey',
        stepUpCredentialId: s3Cred,
        now: BASE_NOW,
      })
      await stepUpUpdate(
        db,
        { accountId, sessionId: s3.auth.sessionId, credentialId: s3Cred },
        BASE_NOW + 1_000
      )
      expect(
        await revokeSession(
          db,
          {
            accountId,
            sessionId: s2.auth.sessionId,
            bySessionId: s3.auth.sessionId,
          },
          BASE_NOW + 1_000
        )
      ).toBe('revoked')
      expect(
        (
          await attemptGuardedInsert(
            { auth: s2.auth, now: BASE_NOW + 2_000 },
            'revoked'
          )
        ).written
      ).toBe(false)

      // Positive control: s3 itself is live and eligible before expiry / ended_reason checks.
      expect(
        (
          await attemptGuardedInsert(
            { auth: s3.auth, now: BASE_NOW + 2_000 },
            's3-live-baseline'
          )
        ).written
      ).toBe(true)

      // Exact expiry boundary (`expires_at === now`) fails closed.
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET expires_at = ? WHERE id = ?'
      ).run(BASE_NOW + 2_000, s3.auth.sessionId)
      expect(
        (
          await attemptGuardedInsert(
            { auth: s3.auth, now: BASE_NOW + 2_000 },
            'exact-expiry'
          )
        ).written
      ).toBe(false)

      // Restore expiry, then corrupt ended_reason without setting revoked_at -> fails closed.
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET expires_at = ?, ended_reason = ? WHERE id = ?'
      ).run(
        BASE_NOW + ACCOUNT_LIMITS.webSessionMs,
        'revoked',
        s3.auth.sessionId
      )
      expect(
        (
          await attemptGuardedInsert(
            { auth: s3.auth, now: BASE_NOW + 2_000 },
            'ended-reason-only'
          )
        ).written
      ).toBe(false)

      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        's3-live-baseline',
      ])
    })

    it('rejects suspended accounts and re-allows only once active again within the freshness window', async () => {
      const { accountId, key } = await createTestAccount()
      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })

      await setAccountStatus(db, accountId, 'suspended', 'admin')
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: BASE_NOW + 10_000 },
            'suspended'
          )
        ).written
      ).toBe(false)

      await setAccountStatus(db, accountId, 'active', 'appeal')
      expect(
        (
          await attemptGuardedInsert(
            { auth, now: BASE_NOW + 10_000 },
            'reinstated'
          )
        ).written
      ).toBe(true)
      expect(syntheticCommitRows().map((r) => r.note)).toEqual(['reinstated'])
    })

    it('rejects rekeyed accounts with stale epoch or pre-rekey attestation/step-up, and accepts post-rekey fresh auth', async () => {
      const { accountId, key } = await createTestAccount()
      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const phone = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })
      const webCred = await seedPasskey(accountId, BASE_NOW)
      const web = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'web',
        method: 'passkey',
        stepUpCredentialId: webCred,
        now: BASE_NOW,
      })
      await stepUpUpdate(
        db,
        { accountId, sessionId: web.auth.sessionId, credentialId: webCred },
        BASE_NOW + 1
      )
      expect(
        (
          await attemptGuardedInsert(
            { auth: web.auth, now: BASE_NOW + 1 },
            'pre-rekey-web-baseline'
          )
        ).written
      ).toBe(true)

      // Execute a real POST /account/rekey from the phone session after a 10s interval.
      const rekeyAt = BASE_NOW + 10_000
      await withFakeDate(rekeyAt, async () => {
        const newKey = await SigningKey.generate()
        const keys = (await accessTokenKeys(h.env))!
        const { accessToken } = await signAccessToken(
          keys,
          {
            accountId,
            sessionId: phone.auth.sessionId,
            platform: 'ios',
            keyEpoch: 0,
            sessionExpiresAt: phone.issued.session.expiresAt,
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

        // 1. Old epoch AccountAuth on phone fails closed.
        expect(
          (
            await attemptGuardedInsert(
              { auth: phone.auth, now: rekeyAt + 1_000 },
              'rekey-old-epoch'
            )
          ).written
        ).toBe(false)

        // 2. Other session (web) was revoked by rekey -> fails closed even with bumped auth.
        expect(
          (
            await attemptGuardedInsert(
              { auth: { ...web.auth, keyEpoch: 1 }, now: rekeyAt + 1_000 },
              'rekey-other-session'
            )
          ).written
        ).toBe(false)

        // 3. Phone's NEW epoch=1 token from rekey STILL fails closed because its
        //    original attestation (`created_at = BASE_NOW`) predates `key_changed_at = rekeyAt`
        //    and attested the retired epoch-0 key, not the new epoch-1 key.
        const phoneEpoch1Auth: AccountAuth = { ...phone.auth, keyEpoch: 1 }
        expect(
          (
            await attemptGuardedInsert(
              { auth: phoneEpoch1Auth, now: rekeyAt + 1_000 },
              'rekey-pre-rekey-attestation'
            )
          ).written
        ).toBe(false)

        // 4. Re-attesting the phone under the new epoch-1 key at `rekeyAt + 5_000` succeeds.
        const postRekeyPhone = await createRealSessionWithAuth({
          accountId,
          accountPub: newKey.publicKey,
          keyEpoch: 1,
          platform: 'ios',
          method: 'attestation',
          renews: phone.auth.sessionId,
          now: rekeyAt + 5_000,
        })
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyPhone.auth,
                accountId,
                keyEpoch: 1,
                now: rekeyAt + 6_000,
              },
              'post-rekey-phone'
            )
          ).written
        ).toBe(true)

        // 5. Web session opened at epoch 1 is refused until stepped up strictly after open;
        //    a pre-rekey or same-ms-rekey step_up_at on an epoch-1 web session fails closed.
        const postRekeyWebCred = await seedPasskey(accountId, rekeyAt + 5_000)
        const postRekeyWeb = await createRealSessionWithAuth({
          accountId,
          accountPub: newKey.publicKey,
          keyEpoch: 1,
          platform: 'web',
          method: 'passkey',
          stepUpCredentialId: postRekeyWebCred,
          now: rekeyAt + 5_000,
        })
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyWeb.auth,
                accountId,
                keyEpoch: 1,
                now: rekeyAt + 6_000,
              },
              'post-rekey-web-open-only'
            )
          ).written
        ).toBe(false)
        await stepUpUpdate(
          db,
          {
            accountId,
            sessionId: postRekeyWeb.auth.sessionId,
            credentialId: postRekeyWebCred,
          },
          rekeyAt + 5_500
        )
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyWeb.auth,
                accountId,
                keyEpoch: 1,
                now: rekeyAt + 6_000,
              },
              'post-rekey-web'
            )
          ).written
        ).toBe(true)

        // Simulate a web session whose post-open step_up_at predates or matches key_changed_at -> fails closed.
        h.accountsDb!.db.prepare(
          'UPDATE account_sessions SET created_at = ?, step_up_at = ? WHERE id = ?'
        ).run(BASE_NOW, rekeyAt - 1, postRekeyWeb.auth.sessionId)
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyWeb.auth,
                accountId,
                keyEpoch: 1,
                now: rekeyAt + 6_000,
              },
              'pre-rekey-web-stepup'
            )
          ).written
        ).toBe(false)
        h.accountsDb!.db.prepare(
          'UPDATE account_sessions SET created_at = ?, step_up_at = ? WHERE id = ?'
        ).run(BASE_NOW, rekeyAt, postRekeyWeb.auth.sessionId)
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyWeb.auth,
                accountId,
                keyEpoch: 1,
                now: rekeyAt + 6_000,
              },
              'same-ms-rekey-web-stepup'
            )
          ).written
        ).toBe(false)

        // Stepping up again at `rekeyAt + 7_000` restores web freshness.
        await stepUpUpdate(
          db,
          {
            accountId,
            sessionId: postRekeyWeb.auth.sessionId,
            credentialId: await seedPasskey(accountId, rekeyAt + 7_000),
          },
          rekeyAt + 7_000
        )
        expect(
          (
            await attemptGuardedInsert(
              {
                auth: postRekeyWeb.auth,
                accountId,
                keyEpoch: 1,
                now: rekeyAt + 8_000,
              },
              'post-rekey-web-stepup'
            )
          ).written
        ).toBe(true)
      })

      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        'pre-rekey-web-baseline',
        'post-rekey-phone',
        'post-rekey-web',
        'post-rekey-web-stepup',
      ])
    })

    it('rejects already-committed v2 accounts and v2 sessions via NOT EXISTS(account_proofs) and sessionMayAct', async () => {
      const { accountId, key } = await createTestAccount()
      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })

      // Seed a drained guard row and a committed v2 account_proofs row in MemoryD1.
      setDbClock(BASE_NOW - 2_000_000)
      await db.insert(accountProofGuards).values({ accountId })
      setDbClock(BASE_NOW)
      await db.insert(accountProofs).values({
        accountId,
        minimumVersion: 2,
        publicKey: b64u(randomBytes(32)),
        generation: 1,
        keyEpoch: 0,
        committedAt: new Date(BASE_NOW),
      })

      // V1 session fails closed once account_proofs is committed.
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'v1-committed'))
          .written
      ).toBe(false)

      // V2 session also fails closed (this predicate authorizes v1 -> v2 commit only).
      h.accountsDb!.db.prepare(
        'UPDATE account_sessions SET proof_version = 2 WHERE id = ?'
      ).run(auth.sessionId)
      expect(
        (
          await attemptGuardedInsert(
            { auth: { ...auth, proofVersion: 2 }, now: BASE_NOW },
            'v2-committed'
          )
        ).written
      ).toBe(false)
      expect(
        (await attemptGuardedInsert({ auth, now: BASE_NOW }, 'v1-auth-v2-row'))
          .written
      ).toBe(false)

      expect(syntheticCommitRows()).toHaveLength(0)
    })

    it('prevents cross-account and same-account session switching', async () => {
      const accountA = await createTestAccount()
      const accountB = await createTestAccount()

      const freshA = await createRealSessionWithAuth({
        accountId: accountA.accountId,
        accountPub: accountA.key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })
      const freshB = await createRealSessionWithAuth({
        accountId: accountB.accountId,
        accountPub: accountB.key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })

      // Cross-account switch: authA targeting accountB, or mixing accountA + sessionB.
      expect(
        (
          await attemptGuardedInsert(
            {
              auth: freshA.auth,
              accountId: accountB.accountId,
              now: BASE_NOW,
            },
            'switch-target-account'
          )
        ).written
      ).toBe(false)
      expect(
        (
          await attemptGuardedInsert(
            {
              auth: { ...freshA.auth, sessionId: freshB.auth.sessionId },
              now: BASE_NOW,
            },
            'switch-session-across-accounts'
          )
        ).written
      ).toBe(false)

      // Same-account sibling freshness: stale session S1 on A cannot borrow freshness from new session S2 on A.
      const laterNow = BASE_NOW + DRAIN_AFTER_MS
      const newerA = await createRealSessionWithAuth({
        accountId: accountA.accountId,
        accountPub: accountA.key.publicKey,
        platform: 'android',
        method: 'attestation',
        now: laterNow,
      })
      expect(
        (
          await attemptGuardedInsert(
            { auth: freshA.auth, now: laterNow },
            'stale-sibling-session'
          )
        ).written
      ).toBe(false)
      expect(
        (
          await attemptGuardedInsert(
            { auth: newerA.auth, now: laterNow },
            'fresh-sibling-session'
          )
        ).written
      ).toBe(true)

      expect(syntheticCommitRows().map((r) => r.note)).toEqual([
        'fresh-sibling-session',
      ])
    })

    it('blocks guarded writes atomically in the same D1 batch after concurrent revoke, suspension, rekey, or proof commit', async () => {
      const db = accountsDb(h.env.ACCOUNTS_DB!)

      const runConcurrentRace = async (
        name: string,
        setupBeforeWrite: (
          accountId: string,
          sessionId: string
        ) => BatchItem<'sqlite'>
      ) => {
        const { accountId, key } = await createTestAccount()
        const { auth } = await createRealSessionWithAuth({
          accountId,
          accountPub: key.publicKey,
          platform: 'ios',
          method: 'attestation',
          now: BASE_NOW,
        })
        if (name === 'commit') {
          setDbClock(BASE_NOW - 2_000_000)
          await db.insert(accountProofGuards).values({ accountId })
          setDbClock(BASE_NOW)
        }

        // Execute the racing mutation + guarded synthetic insert in a single atomic batch.
        const [, writeResult] = await db.batch([
          setupBeforeWrite(accountId, auth.sessionId),
          db.insert(syntheticFinalCommitLog).select(
            sql`SELECT NULL, ${accountId}, ${auth.sessionId}, 0, ${`race-${name}`}
              WHERE ${freshFinalEnrollmentAuthSql({
                auth,
                accountId,
                keyEpoch: 0,
                now: BASE_NOW,
              })}`
          ),
        ])
        expect(changes(writeResult), `race ${name} must write 0 rows`).toBe(0)
      }

      await runConcurrentRace('revoke', (_accountId, sessionId) =>
        db
          .update(accountSessions)
          .set({ revokedAt: new Date(BASE_NOW), endedReason: 'revoked' })
          .where(sql`${accountSessions.id} = ${sessionId}`)
      )

      await runConcurrentRace('delete', (accountId) =>
        db.delete(accounts).where(sql`${accounts.id} = ${accountId}`)
      )

      await runConcurrentRace('suspend', (accountId) =>
        db
          .update(accounts)
          .set({ status: 'suspended' })
          .where(sql`${accounts.id} = ${accountId}`)
      )

      await runConcurrentRace('rekey', (accountId) =>
        db
          .update(accounts)
          .set({ keyEpoch: 1, keyChangedAt: new Date(BASE_NOW) })
          .where(sql`${accounts.id} = ${accountId}`)
      )

      await runConcurrentRace('commit', (accountId) =>
        db.insert(accountProofs).values({
          accountId,
          minimumVersion: 2,
          publicKey: b64u(randomBytes(32)),
          generation: 1,
          keyEpoch: 0,
          committedAt: new Date(BASE_NOW),
        })
      )

      expect(syntheticCommitRows()).toHaveLength(0)
    })

    it('matches real HTTP writers: initially eligible stepped-up web session is not extended by sliding refresh after 1021s, and fresh HTTP step-up restores eligibility', async () => {
      await withFakeDate(BASE_NOW, async (advance) => {
        const client = new PasskeyClient((method, path, body, headers) =>
          requestJson(app, h.env, method, path, body, headers)
        )
        const phone = await openTestSession(app, h.env)
        const { added, passkey } = await client.register(phone)
        expect(added.status).toBe(200)

        // Open a web session via real HTTP passkey sign-in + POST /sessions.
        const signIn = await client.signIn(passkey)
        expect(signIn.assert.status).toBe(200)
        const opened = await client.openWeb(phone.key, signIn.assert.body.ticket)
        expect(opened.reply.status).toBe(201)
        const webSession = { key: phone.key, ...opened.reply.body }
        const initialAuth = await verifyTokenAuth(
          webSession.accessToken,
          Date.now()
        )
        expect(initialAuth.platform).toBe('web')

        // Ticket open alone is not eligible.
        expect(
          (
            await attemptGuardedInsert(
              { auth: initialAuth, now: Date.now() },
              'http-web-open-only'
            )
          ).written
        ).toBe(false)

        // Explicit post-open HTTP passkey step-up establishes initial eligibility.
        advance(1_000)
        const initialStepUpAt = Date.now()
        const initialStep = await client.stepUp(webSession, passkey)
        expect(initialStep.assert.status).toBe(200)
        expect(initialStep.assert.body.stepUpAt).toBe(initialStepUpAt)
        expect(
          (
            await attemptGuardedInsert(
              { auth: initialAuth, now: initialStepUpAt },
              'http-initial-eligible'
            )
          ).written
        ).toBe(true)

        // Advance past the 1021s drain and execute a real HTTP sliding refresh.
        advance(DRAIN_AFTER_MS)
        const refreshedAt = Date.now()
        const refreshRes = await postJson(app, h.env, '/sessions/refresh', {
          refreshToken: webSession.refreshToken,
        })
        expect(refreshRes.status).toBe(200)
        const refreshedBody = refreshRes.body as {
          accessToken: string
          refreshToken: string
          sessionExpiresAt: number
        }
        const refreshedAuth = await verifyTokenAuth(
          refreshedBody.accessToken,
          refreshedAt
        )
        expect(refreshedBody.sessionExpiresAt).toBe(
          refreshedAt + ACCOUNT_LIMITS.webSessionMs
        )

        const rowAfterRefresh = h
          .accountsDb!.db.prepare(
            'SELECT created_at, rotated_at, expires_at, step_up_at FROM account_sessions WHERE id = ?'
          )
          .get(refreshedAuth.sessionId) as {
          created_at: number
          rotated_at: number
          expires_at: number
          step_up_at: number
        }
        expect(rowAfterRefresh).toEqual({
          created_at: BASE_NOW,
          rotated_at: refreshedAt,
          expires_at: refreshedAt + ACCOUNT_LIMITS.webSessionMs,
          step_up_at: initialStepUpAt,
        })

        // Sliding refresh MUST NOT extend final enrollment eligibility (old or refreshed auth).
        expect(
          (
            await attemptGuardedInsert(
              { auth: initialAuth, now: refreshedAt },
              'http-refreshed-old-auth'
            )
          ).written
        ).toBe(false)
        expect(
          (
            await attemptGuardedInsert(
              { auth: refreshedAuth, now: refreshedAt },
              'http-refreshed-new-auth'
            )
          ).written
        ).toBe(false)

        // A real fresh HTTP passkey step-up on the refreshed session restores eligibility.
        const refreshedSession = {
          ...webSession,
          accessToken: refreshedBody.accessToken,
          refreshToken: refreshedBody.refreshToken,
        }
        const freshStep = await client.stepUp(refreshedSession, passkey)
        expect(freshStep.assert.status).toBe(200)
        expect(freshStep.assert.body.stepUpAt).toBe(refreshedAt)

        expect(
          (
            await attemptGuardedInsert(
              { auth: refreshedAuth, now: refreshedAt },
              'http-restored-0'
            )
          ).written
        ).toBe(true)
        expect(
          (
            await attemptGuardedInsert(
              { auth: refreshedAuth, now: refreshedAt + WINDOW_MS },
              'http-restored-boundary'
            )
          ).written
        ).toBe(true)
        expect(
          (
            await attemptGuardedInsert(
              { auth: refreshedAuth, now: refreshedAt + WINDOW_MS + 1 },
              'http-restored-stale'
            )
          ).written
        ).toBe(false)

        expect(syntheticCommitRows().map((r) => r.note)).toEqual([
          'http-initial-eligible',
          'http-restored-0',
          'http-restored-boundary',
        ])
      })
    })

    it('composes cleanly inside outer queries using common aliases without SQL alias collisions', async () => {
      const { accountId, key } = await createTestAccount()
      const { auth } = await createRealSessionWithAuth({
        accountId,
        accountPub: key.publicKey,
        platform: 'ios',
        method: 'attestation',
        now: BASE_NOW,
      })

      const db = accountsDb(h.env.ACCOUNTS_DB!)
      const result = await db.run(
        sql`INSERT INTO synthetic_final_commit_log (account_id, session_id, key_epoch, note)
          SELECT acct.id, sess.id, acct.key_epoch, 'alias-safe'
          FROM accounts AS acct
          INNER JOIN account_sessions AS sess ON sess.account_id = acct.id
          LEFT JOIN account_proofs AS proof ON proof.account_id = acct.id
          INNER JOIN account_sessions AS actor ON actor.id = sess.id
          WHERE acct.id = ${accountId}
            AND sess.id = ${auth.sessionId}
            AND ${freshFinalEnrollmentAuthSql({
              auth,
              accountId,
              keyEpoch: 0,
              now: BASE_NOW,
            })}`
      )
      expect(changes(result)).toBe(1)
      expect(syntheticCommitRows().map((r) => r.note)).toEqual(['alias-safe'])
    })
  })
})
