import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_PATHS,
} from '@shared/continuity/probe'
import {
  CONTINUITY_PROBE_REPORT_LIMITS,
  CONTINUITY_PROBE_REPORT_PATH,
  parseContinuityProbeReportResponseJson,
} from '@shared/continuity/probeReport'
import {
  SYNTHETIC_CONTINUITY_PROBE_FIXTURE,
  createSyntheticContinuityProbeFixture,
} from '@shared/continuity/probeFixtures'
import { encodeBase64Url } from '@shared/pq/proofs'
import { accessTokenKeys, signAccessToken } from '../accounts/tokens'
import { app } from '../app'
import { bytesToBase64Url } from '../crypto'
import { failQueries, makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import { recordSentryEvents, type SentryRecorder } from '../test/sentry'
import type { Environment } from '../types'
import {
  CONTINUITY_CONFIRMATIONS,
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  cleanupExpiredContinuityProbes,
  continuityDb,
  createDraftCohort,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  observeCleanDeviceRecovery,
  observeFreshV2Login,
  observeMembershipCheck,
  observeReadRevisions,
  pauseRollout,
  recordClientVerificationResult,
  stageMigrationStart,
  type StageMigrationStartResult,
} from './index'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const BASE_URL = 'https://api.witnesswork.app'
const TOKEN_SECRET = 'synthetic-continuity-probe-report-route-secret-0123456789'
const V2 = CONTINUITY_PROBE_MIGRATION_VERSION

interface LimiterState {
  putRemaining: number
  readRemaining: number
}

let d1: MemoryD1 & D1Database
let env: Environment
let limiterState: LimiterState
let recorder: SentryRecorder
let consoleErrors: string[]
let ipCounter = 0

const freshIp = () =>
  `198.18.${(++ipCounter >> 8) & 255}.${ipCounter & 255}`

const makeLimiter = (kind: 'put' | 'read'): RateLimit => ({
  limit: async () => {
    if (kind === 'put') {
      if (limiterState.putRemaining <= 0) return { success: false }
      limiterState.putRemaining -= 1
      return { success: true }
    }
    if (limiterState.readRemaining <= 0) return { success: false }
    limiterState.readRemaining -= 1
    return { success: true }
  },
})

const createTestEnv = (overrides: Partial<Environment> = {}): Environment =>
  ({
    APP_ATTEST_ENVIRONMENT: 'production',
    ACCOUNT_TOKEN_SECRET: TOKEN_SECRET,
    ACCOUNTS_DB: d1,
    CONTINUITY_PROBE_ROUTES_ENABLED: 'true',
    BUDDIES_BLOB_PUT_LIMITER: makeLimiter('put'),
    BUDDIES_READ_LIMITER: makeLimiter('read'),
    BUDDIES_WRITE_LIMITER: makeLimiter('put'),
    BUDDIES_RATE_LIMITER: makeLimiter('read'),
    BUDDIES_REGISTER_LIMITER: makeLimiter('put'),
    BUDDIES_BLOB_GET_LIMITER: makeLimiter('read'),
    RATE_LIMITER: { limit: async () => ({ success: true }) },
    CF_VERSION_METADATA: {
      id: 'test',
      tag: '',
      timestamp: '2026-12-01T00:00:00Z',
    },
    ...overrides,
  }) as Environment

const syntheticId = (prefixByte: number, seed: number): string => {
  const bytes = new Uint8Array(16)
  bytes[0] = prefixByte
  bytes[1] = (seed >> 8) & 0xff
  bytes[2] = seed & 0xff
  bytes.fill(0x42, 3)
  return bytesToBase64Url(bytes)
}

const syntheticPubKey = (seed: number): string => {
  const bytes = new Uint8Array(32)
  bytes[0] = (seed >> 8) & 0xff
  bytes[1] = seed & 0xff
  bytes.fill(0x73, 2)
  return bytesToBase64Url(bytes)
}

const syntheticBlob = (length: number, seed = 1): Uint8Array => {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 31 + i * 17 + 0x5c) & 0xff
  }
  return bytes
}

const seedAccount = (params: {
  accountId: string
  seed: number
  status?: 'active' | 'suspended'
  keyEpoch?: number
  commitProof?: boolean
  minimumVersion?: number
  proofGeneration?: number
  proofKeyEpoch?: number
}) => {
  const keyEpoch = params.keyEpoch ?? 1
  d1.db
    .prepare(
      `INSERT INTO accounts (id, account_pub, status, created_at, key_epoch, created_via)
       VALUES (?, ?, ?, ?, ?, 'app')`
    )
    .run(
      params.accountId,
      syntheticPubKey(params.seed),
      params.status ?? 'active',
      BASE_TIME,
      keyEpoch
    )

  if (params.commitProof !== false) {
    d1.db.exec('DROP TRIGGER IF EXISTS account_proof_commit_window')
    d1.db
      .prepare(
        `INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.accountId,
        params.minimumVersion ?? 2,
        syntheticPubKey(params.seed + 10_000),
        params.proofGeneration ?? 1,
        params.proofKeyEpoch ?? keyEpoch,
        BASE_TIME
      )
  }
}

interface SeededSession {
  accountId: string
  sessionId: string
  platform: 'ios' | 'android' | 'web' | 'dev'
  keyEpoch: number
  proofVersion: 1 | 2
  accessToken: string
}

const seedSession = async (params: {
  accountId: string
  sessionId: string
  seed: number
  platform?: 'ios' | 'android' | 'web' | 'dev'
  proofVersion?: 1 | 2
  tokenProofVersion?: 1 | 2
  keyEpoch?: number
  tokenKeyEpoch?: number
  revokedAt?: number | null
  expiresAt?: number
  tokenNow?: number
  tokenSecretOverride?: string
}): Promise<SeededSession> => {
  const platform = params.platform ?? 'ios'
  const proofVersion = params.proofVersion ?? 2
  const keyEpoch = params.keyEpoch ?? 1
  const expiresAt = params.expiresAt ?? BASE_TIME + 90 * 24 * 60 * 60 * 1000
  d1.db
    .prepare(
      `INSERT INTO account_sessions
        (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, method, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'attestation', ?, ?)`
    )
    .run(
      params.sessionId,
      params.accountId,
      platform,
      syntheticPubKey(params.seed + 50_000),
      BASE_TIME,
      expiresAt,
      params.revokedAt ?? null,
      keyEpoch,
      proofVersion
    )

  const keys = await accessTokenKeys({
    APP_ATTEST_ENVIRONMENT: 'production',
    ACCOUNT_TOKEN_SECRET: params.tokenSecretOverride ?? TOKEN_SECRET,
  })
  if (!keys) throw new Error('failed to derive test accessTokenKeys')
  const tokenProofVersion = params.tokenProofVersion ?? proofVersion
  const { accessToken } = await signAccessToken(
    keys,
    {
      accountId: params.accountId,
      sessionId: params.sessionId,
      platform,
      keyEpoch: params.tokenKeyEpoch ?? keyEpoch,
      ...(tokenProofVersion === 2 ? { proofVersion: 2 as const } : {}),
    },
    params.tokenNow ?? Date.now()
  )

  return {
    accountId: params.accountId,
    sessionId: params.sessionId,
    platform,
    keyEpoch,
    proofVersion,
    accessToken,
  }
}

type StagedAttempt = Extract<StageMigrationStartResult, { ok: true }>

const setupActiveCohort = async (
  members: { accountId: string; isCanary?: boolean; priorData?: boolean }[],
  cohortId = 'stage-1',
  now = BASE_TIME
) => {
  const db = continuityDb(d1)
  const existingRollout = d1.db
    .prepare('SELECT id FROM continuity_rollout_state WHERE id = 1')
    .get()
  if (!existingRollout) {
    const frozen = await freezeMigrationPopulation(db, {
      eligibleWithDataPopulation: 100,
      eligibleNoDataPopulation: 20,
      confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
      now,
    })
    expect(frozen.ok).toBe(true)
  }

  const created = await createDraftCohort(db, {
    cohortId,
    plannedMemberCount: Math.max(10, members.length),
    now,
  })
  expect(created.ok).toBe(true)

  const added = await addDraftCohortMembers(db, {
    cohortId,
    members: members.map((member) => ({
      accountId: member.accountId,
      priorData: member.priorData ?? true,
      isCanary: member.isCanary ?? true,
      platform: 'ios',
      appBuild: '1.50.0+1',
    })),
    now,
  })
  expect(added.ok).toBe(true)

  const frozeCohort = await freezeCohort(db, { cohortId, now })
  expect(frozeCohort.ok).toBe(true)

  const stateRow = d1.db
    .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
    .get() as { state_version: number }
  const expanded = await expandRolloutToCohort(db, {
    cohortId,
    expectedStateVersion: stateRow.state_version,
    confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
    now,
  })
  expect(expanded.ok).toBe(true)
}

const stageAttempt = async (
  accountId: string,
  options: {
    idempotencyKey?: string
    targetKeyEpoch?: number
    now?: number
  } = {}
): Promise<StagedAttempt> => {
  const staged = await stageMigrationStart(env, {
    migrationVersion: V2,
    accountId,
    idempotencyKey: options.idempotencyKey ?? `start-${accountId}-1`,
    deviceMode: 'clean_device_restore',
    targetKeyEpoch: options.targetKeyEpoch ?? 1,
    now: options.now ?? Date.now(),
  })
  expect(staged.ok).toBe(true)
  if (!staged.ok) throw new Error(`stage failed: ${staged.code}`)
  return staged
}

const postJson = async (
  path: string,
  body: unknown,
  options: {
    token?: string
    env?: Environment
    headers?: Record<string, string | null>
    rawBody?: BodyInit
    method?: string
  } = {}
): Promise<{
  status: number
  headers: Headers
  body: unknown
  rawText: string
}> => {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'cf-connecting-ip': freshIp(),
  }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    if (value === null) delete headers[key]
    else headers[key] = value
  }
  const init: RequestInit & { duplex?: 'half' } = {
    method: options.method ?? 'POST',
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : body === undefined
          ? undefined
          : JSON.stringify(body),
  }
  if (options.rawBody instanceof ReadableStream) {
    init.duplex = 'half'
  }
  const response = await app.fetch(
    new Request(`${BASE_URL}${path}`, init),
    options.env ?? env
  )
  const rawText = await response.text()
  let parsed: unknown = rawText
  try {
    parsed = JSON.parse(rawText)
  } catch {
    // Non-JSON body
  }
  return {
    status: response.status,
    headers: response.headers,
    body: parsed,
    rawText,
  }
}

const streamChunks = (chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })

const readAttemptRow = (attemptId: string) =>
  d1.db
    .prepare(
      `SELECT status, probe_write_status, probe_read_status, probe_delete_status,
              probe_generation, client_result_status, attempt_number
       FROM continuity_attempts WHERE id = ?`
    )
    .get(attemptId) as
    | {
        status: string
        probe_write_status: string
        probe_read_status: string
        probe_delete_status: string
        probe_generation: number | null
        client_result_status: string
        attempt_number: number
      }
    | undefined

const readAssignmentRow = (accountId: string) =>
  d1.db
    .prepare(
      `SELECT outcome, verified_at, current_attempt_id
       FROM continuity_assignments WHERE account_id = ? AND migration_version = 2`
    )
    .get(accountId) as
    | {
        outcome: string
        verified_at: number | null
        current_attempt_id: string | null
      }
    | undefined

const readRolloutRow = () =>
  d1.db
    .prepare(
      `SELECT status, pause_reason, sticky_incident_total
       FROM continuity_rollout_state WHERE id = 1`
    )
    .get() as
    | {
        status: string
        pause_reason: string | null
        sticky_incident_total: number
      }
    | undefined

const readIncidents = () =>
  d1.db
    .prepare(
      `SELECT id, incident_class, summary_code
       FROM continuity_incidents ORDER BY id ASC`
    )
    .all() as {
    id: number
    incident_class: string
    summary_code: string
  }[]

const readOwnerAlerts = () =>
  d1.db
    .prepare(
      `SELECT id, incident_class, summary_code, delivery_status
       FROM continuity_owner_alerts ORDER BY id ASC`
    )
    .all() as {
    id: number
    incident_class: string
    summary_code: string
    delivery_status: string
  }[]

const completeNonProbeChecks = async (params: {
  accountId: string
  attempt: StagedAttempt
  keyEpoch?: number
}) => {
  const now = Date.now()
  const keyEpoch = params.keyEpoch ?? 1
  const login = await observeFreshV2Login(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    attemptId: params.attempt.attemptId,
    outcome: 'passed',
    observedProtocolVersion: 2,
    observedKeyEpoch: keyEpoch,
    freshSignIn: true,
    dedupKey: `login-${params.attempt.attemptId}`,
    now,
  })
  expect(login.ok).toBe(true)

  const recovery = await observeCleanDeviceRecovery(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    attemptId: params.attempt.attemptId,
    challenge: params.attempt.challenge,
    observedKeyEpoch: keyEpoch,
    recoveryMethod: 'recovery_key',
    noCachedKeysConfirmed: true,
    recoveryProofVerified: true,
    freshV2SignInVerified: true,
    dedupKey: `recovery-${params.attempt.attemptId}`,
    now: now + 10,
  })
  expect(recovery.ok).toBe(true)

  const readRev = await observeReadRevisions(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    attemptId: params.attempt.attemptId,
    observedKeyEpoch: keyEpoch,
    expectedRevisionCount: 5,
    observedRevisionCount: 5,
    expectedRevisionSetMatched: true,
    generationMatched: true,
    checksumMatched: true,
    inventoryComplete: true,
    dedupKey: `revs-${params.attempt.attemptId}`,
    now: now + 20,
  })
  expect(readRev.ok).toBe(true)

  const membership = await observeMembershipCheck(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    attemptId: params.attempt.attemptId,
    observedKeyEpoch: keyEpoch,
    expectedMembershipCount: 2,
    observedMembershipCount: 2,
    expectedMemberSetMatched: true,
    generationMatched: true,
    permissionSetMatched: true,
    coverageComplete: true,
    dedupKey: `mem-${params.attempt.attemptId}`,
    now: now + 30,
  })
  expect(membership.ok).toBe(true)

  const clientRes = await recordClientVerificationResult(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    attemptId: params.attempt.attemptId,
    challenge: params.attempt.challenge,
    observedKeyEpoch: keyEpoch,
    outcome: 'passed',
    dedupKey: `client-${params.attempt.attemptId}`,
    now: now + 40,
  })
  expect(clientRes.ok).toBe(true)
}

const runFullTransportProbe = async (params: {
  binding: {
    migrationVersion: 2
    attemptId: string
    challenge: string
    probeObjectToken: string
  }
  writerToken: string
  readerToken: string
  blob: string
  expectedGeneration: number
}) => {
  const putRes = await postJson(
    CONTINUITY_PROBE_PATHS.put,
    { ...params.binding, blob: params.blob },
    { token: params.writerToken }
  )
  expect(putRes.status).toBe(200)
  expect(putRes.body).toEqual({
    ok: true,
    objectGeneration: params.expectedGeneration,
  })

  const getRes = await postJson(
    CONTINUITY_PROBE_PATHS.get,
    { ...params.binding, objectGeneration: params.expectedGeneration },
    { token: params.readerToken }
  )
  expect(getRes.status).toBe(200)
  expect(getRes.body).toEqual({
    ok: true,
    objectGeneration: params.expectedGeneration,
    blob: params.blob,
  })

  const deleteRes = await postJson(
    CONTINUITY_PROBE_PATHS.delete,
    { ...params.binding, objectGeneration: params.expectedGeneration },
    { token: params.writerToken }
  )
  expect(deleteRes.status).toBe(200)
  expect(deleteRes.body).toEqual({ ok: true, absent: true })

  const absenceRes = await postJson(
    CONTINUITY_PROBE_PATHS.get,
    { ...params.binding, objectGeneration: params.expectedGeneration },
    { token: params.writerToken }
  )
  expect(absenceRes.status).toBe(200)
  expect(absenceRes.body).toEqual({ ok: true, absent: true })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(BASE_TIME)
  d1 = makeMemoryD1()
  limiterState = { putRemaining: 100, readRemaining: 600 }
  env = createTestEnv()
  recorder = recordSentryEvents()
  consoleErrors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args.map(String).join(' '))
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  recorder.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  d1.db.close()
})

describe('POST /accounts/v1/continuity/probe/report — enablement & mounted route surface', () => {
  it('fails closed with 503 disabled when CONTINUITY_PROBE_ROUTES_ENABLED is absent, non-true, or ACCOUNTS_DB is missing', async () => {
    const accountId = syntheticId(0x31, 1)
    seedAccount({ accountId, seed: 1 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 1),
      seed: 1,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const payload = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
      localComparison: 'matched',
      objectGeneration: 1,
    }

    for (const flagValue of [
      undefined,
      '',
      'false',
      'off',
      '0',
      '1',
      'on',
      'TRUE',
      'yes',
    ]) {
      const disabledEnv = createTestEnv({
        CONTINUITY_PROBE_ROUTES_ENABLED: flagValue,
      })
      const res = await postJson(CONTINUITY_PROBE_REPORT_PATH, payload, {
        token: session.accessToken,
        env: disabledEnv,
      })
      expect(res.status, `flag=${String(flagValue)}`).toBe(503)
      expect(res.body).toEqual({
        ok: false,
        error: 'disabled',
        code: 'disabled',
        retryAfter: 60,
      })
      expect(res.headers.get('retry-after')).toBe('60')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }

    const noDbRes = await postJson(CONTINUITY_PROBE_REPORT_PATH, payload, {
      token: session.accessToken,
      env: createTestEnv({
        CONTINUITY_PROBE_ROUTES_ENABLED: 'true',
        ACCOUNTS_DB: undefined,
      }),
    })
    expect(noDbRes.status).toBe(503)
    expect(noDbRes.body).toMatchObject({ ok: false, code: 'disabled' })
    expect(noDbRes.headers.get('cache-control')).toBe('no-store')
  })

  it('mounts POST /accounts/v1/continuity/probe/report only and rejects other HTTP methods', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      const res = await postJson(CONTINUITY_PROBE_REPORT_PATH, undefined, {
        method,
      })
      expect(res.status, `${method} report`).toBe(404)
      expect(res.body).toEqual({
        ok: false,
        error: 'not_found',
        code: 'not_found',
      })
    }
  })
})

describe('synthetic full matched roundtrip, duplicate retries, and no probe-only account pass', () => {
  it('reconciles PUT -> distinct GET -> DELETE -> absence GET -> matched report, never claims account verification, and handles duplicate retry', async () => {
    const fixture = createSyntheticContinuityProbeFixture(21)
    const accountId = fixture.accountId
    seedAccount({ accountId, seed: 21 })
    const writer = await seedSession({
      accountId,
      sessionId: fixture.writeSessionId,
      seed: 22,
    })
    const reader = await seedSession({
      accountId,
      sessionId: fixture.readSessionId,
      seed: 23,
    })
    const thirdSession = await seedSession({
      accountId,
      sessionId: syntheticId(0x42, 24),
      seed: 24,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    // Jump global autoincrement so internal object_generation != public attemptNumber (1).
    d1.db
      .prepare(
        "INSERT OR REPLACE INTO sqlite_sequence (name, seq) VALUES ('continuity_probes', 4199)"
      )
      .run()

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }

    await runFullTransportProbe({
      binding,
      writerToken: writer.accessToken,
      readerToken: reader.accessToken,
      blob: fixture.blob,
      expectedGeneration: 1,
    })

    // Raw internal D1 autoincrement row ID (4200) MUST be rejected before any mutation.
    const rawIdReport = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...binding,
        localComparison: 'matched',
        objectGeneration: 4200,
      },
      { token: reader.accessToken }
    )
    expect(rawIdReport.status).toBe(409)
    expect(rawIdReport.body).toEqual({
      ok: false,
      error: 'conflict',
      code: 'conflict',
    })
    expect(rawIdReport.headers.get('cache-control')).toBe('no-store')
    expect(readAttemptRow(attempt.attemptId)?.probe_delete_status).toBe(
      'pending'
    )

    // Valid matched report with public generation = 1.
    const reportRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...binding,
        localComparison: 'matched',
        objectGeneration: 1,
      },
      { token: reader.accessToken }
    )
    expect(reportRes.status).toBe(200)
    expect(reportRes.headers.get('cache-control')).toBe('no-store')
    expect(reportRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new TextEncoder().encode(reportRes.rawText).byteLength).toBeLessThanOrEqual(
      CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes
    )
    expect(parseContinuityProbeReportResponseJson(reportRes.rawText)).toEqual({
      ok: true,
      response: {
        ok: true,
        objectGeneration: 1,
        outcome: 'passed',
        deduplicated: false,
      },
    })
    expect(Object.keys(reportRes.body as Record<string, unknown>).sort()).toEqual(
      ['deduplicated', 'objectGeneration', 'ok', 'outcome']
    )
    expect(reportRes.rawText).not.toContain('4200')
    expect(reportRes.rawText).not.toContain('verified')
    expect(reportRes.rawText).not.toContain(accountId)
    expect(reportRes.rawText).not.toContain(attempt.attemptId)

    // Probe passed, but NO probe-only account verification!
    expect(readAttemptRow(attempt.attemptId)).toEqual({
      status: 'verifying',
      probe_write_status: 'passed',
      probe_read_status: 'passed',
      probe_delete_status: 'passed',
      probe_generation: 1,
      client_result_status: 'pending',
      attempt_number: 1,
    })
    expect(readAssignmentRow(accountId)).toMatchObject({
      outcome: 'in_progress',
      verified_at: null,
    })

    // Duplicate retry from another live v2 session of the same account deduplicates cleanly.
    const retryRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...binding,
        localComparison: 'matched',
        objectGeneration: 1,
      },
      { token: thirdSession.accessToken }
    )
    expect(retryRes.status).toBe(200)
    expect(retryRes.headers.get('cache-control')).toBe('no-store')
    expect(parseContinuityProbeReportResponseJson(retryRes.rawText)).toEqual({
      ok: true,
      response: {
        ok: true,
        objectGeneration: 1,
        outcome: 'passed',
        deduplicated: true,
      },
    })

    // Attempting mismatch AFTER probe already passed is refused (409 conflict) without creating an incident.
    const mismatchAfterPass = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...binding,
        localComparison: 'mismatch',
        objectGeneration: 1,
      },
      { token: writer.accessToken }
    )
    expect(mismatchAfterPass.status).toBe(409)
    expect(mismatchAfterPass.body).toEqual({
      ok: false,
      error: 'conflict',
      code: 'conflict',
    })
    expect(readIncidents()).toHaveLength(0)
    expect(readRolloutRow()?.status).toBe('active')
  })

  it('never claims account verification in HTTP response even when all other checks already passed and backend promotes to verified', async () => {
    const accountId = syntheticId(0x31, 25)
    seedAccount({ accountId, seed: 25 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 25),
      seed: 25,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 26),
      seed: 26,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    await completeNonProbeChecks({ accountId, attempt })
    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    await runFullTransportProbe({
      binding,
      writerToken: s1.accessToken,
      readerToken: s2.accessToken,
      blob: encodeBase64Url(syntheticBlob(48, 25)),
      expectedGeneration: 1,
    })

    const res = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      ok: true,
      objectGeneration: 1,
      outcome: 'passed',
      deduplicated: false,
    })
    expect(res.rawText).not.toContain('verified')
    expect(readAttemptRow(attempt.attemptId)?.status).toBe('verified')
    expect(readAssignmentRow(accountId)?.outcome).toBe('verified')

    // Post-verification duplicate retry remains idempotent with exact 4-field response.
    const postVerifyRetry = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(postVerifyRetry.status).toBe(200)
    expect(postVerifyRetry.body).toEqual({
      ok: true,
      objectGeneration: 1,
      outcome: 'passed',
      deduplicated: true,
    })
  })
})

describe('incomplete pending, missing read/cleanup, and orphan cleanup fail-closed', () => {
  it('fails closed on incomplete reports, unwritten probes, same-session attempts, pending delete/absence, and orphan cleanup', async () => {
    const accountId = syntheticId(0x31, 30)
    seedAccount({ accountId, seed: 30 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 30),
      seed: 30,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 31),
      seed: 31,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }

    // 1. localComparison: 'incomplete' without objectGeneration -> 409 incomplete_evidence, stays pending.
    const incNoGen = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'incomplete' },
      { token: s1.accessToken }
    )
    expect(incNoGen.status).toBe(409)
    expect(incNoGen.body).toEqual({
      ok: false,
      error: 'incomplete_evidence',
      code: 'incomplete_evidence',
    })
    expect(incNoGen.headers.get('cache-control')).toBe('no-store')

    // 2. localComparison: 'incomplete' with matching objectGeneration -> 409 incomplete_evidence.
    const incWithGen = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'incomplete', objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(incWithGen.status).toBe(409)
    expect(incWithGen.body).toEqual({
      ok: false,
      error: 'incomplete_evidence',
      code: 'incomplete_evidence',
    })

    // 3. localComparison: 'incomplete' with wrong objectGeneration -> 409 conflict.
    const incWrongGen = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'incomplete', objectGeneration: 99 },
      { token: s1.accessToken }
    )
    expect(incWrongGen.status).toBe(409)
    expect(incWrongGen.body).toEqual({
      ok: false,
      error: 'conflict',
      code: 'conflict',
    })

    // 4. matched / mismatch before PUT -> 409 incomplete_evidence (zero pass, zero incident).
    for (const comp of ['matched', 'mismatch'] as const) {
      const res = await postJson(
        CONTINUITY_PROBE_REPORT_PATH,
        { ...binding, localComparison: comp, objectGeneration: 1 },
        { token: s1.accessToken }
      )
      expect(res.status, `pre-put ${comp}`).toBe(409)
      expect(res.body).toEqual({
        ok: false,
        error: 'incomplete_evidence',
        code: 'incomplete_evidence',
      })
    }

    // 5. PUT by s1 + forbidden same-session GET by s1 -> matched & mismatch still 409 incomplete_evidence.
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(200)
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.get,
          { ...binding, objectGeneration: 1 },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(403)
    for (const comp of ['matched', 'mismatch'] as const) {
      const res = await postJson(
        CONTINUITY_PROBE_REPORT_PATH,
        { ...binding, localComparison: comp, objectGeneration: 1 },
        { token: s1.accessToken }
      )
      expect(res.status, `no-distinct-read ${comp}`).toBe(409)
      expect(res.body).toEqual({
        ok: false,
        error: 'incomplete_evidence',
        code: 'incomplete_evidence',
      })
    }

    // 6. Distinct GET by s2, but DELETE not yet performed -> matched returns 409 probe_cleanup_incomplete.
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.get,
          { ...binding, objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).status
    ).toBe(200)
    const beforeDelete = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(beforeDelete.status).toBe(409)
    expect(beforeDelete.body).toEqual({
      ok: false,
      error: 'probe_cleanup_incomplete',
      code: 'probe_cleanup_incomplete',
    })

    // 7. DELETE by s1, but post-delete absence GET not yet confirmed -> matched STILL 409 probe_cleanup_incomplete.
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.delete,
          { ...binding, objectGeneration: 1 },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(200)
    const beforeAbsence = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(beforeAbsence.status).toBe(409)
    expect(beforeAbsence.body).toEqual({
      ok: false,
      error: 'probe_cleanup_incomplete',
      code: 'probe_cleanup_incomplete',
    })

    // Attempt remained completely pending with zero incidents and rollout active.
    expect(readAttemptRow(attempt.attemptId)).toMatchObject({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
    })
    expect(readIncidents()).toHaveLength(0)
    expect(readRolloutRow()?.status).toBe('active')
  })

  it('rejects orphan cleanup without distinct-session read as 409 incomplete_evidence', async () => {
    const accountId = syntheticId(0x31, 35)
    seedAccount({ accountId, seed: 35 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 35),
      seed: 35,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 36),
      seed: 36,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(200)
    // Generationless orphan delete + absence check without distinct-session read.
    expect(
      (
        await postJson(CONTINUITY_PROBE_PATHS.delete, binding, {
          token: s2.accessToken,
        })
      ).status
    ).toBe(200)
    expect(
      (
        await postJson(CONTINUITY_PROBE_PATHS.get, binding, {
          token: s2.accessToken,
        })
      ).status
    ).toBe(200)

    const res = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(res.status).toBe(409)
    expect(res.body).toEqual({
      ok: false,
      error: 'incomplete_evidence',
      code: 'incomplete_evidence',
    })
    expect(readAttemptRow(attempt.attemptId)?.probe_delete_status).toBe(
      'pending'
    )
  })
})

describe('mismatch sticky pause, duplicate retries, and paused verification open', () => {
  it('records sticky checksum_mismatch incident while cleanup is pending, deduplicates retries, refuses hiding, and keeps paused recovery open', async () => {
    const accountId = syntheticId(0x31, 40)
    seedAccount({ accountId, seed: 40 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 40),
      seed: 40,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 41),
      seed: 41,
    })
    await setupActiveCohort([{ accountId }])
    const attempt1 = await stageAttempt(accountId)

    const binding1 = {
      migrationVersion: V2,
      attemptId: attempt1.attemptId,
      challenge: attempt1.challenge,
      probeObjectToken: attempt1.probeObjectToken,
    }

    // PUT by s1 and distinct-session GET by s2 — cleanup STILL pending (probe active!).
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding1, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(200)
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.get,
          { ...binding1, objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).status
    ).toBe(200)

    // Submit mismatch report via HTTP.
    const mismatchRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding1, localComparison: 'mismatch', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(mismatchRes.status).toBe(200)
    expect(mismatchRes.headers.get('cache-control')).toBe('no-store')
    expect(parseContinuityProbeReportResponseJson(mismatchRes.rawText)).toEqual(
      {
        ok: true,
        response: {
          ok: true,
          objectGeneration: 1,
          outcome: 'incident_recorded',
          deduplicated: false,
        },
      }
    )
    // Response never leaks privileged rollout state or identifiers.
    expect(mismatchRes.rawText).not.toContain('paused')
    expect(mismatchRes.rawText).not.toContain('rollout')
    expect(mismatchRes.rawText).not.toContain(accountId)
    expect(mismatchRes.rawText).not.toContain(attempt1.attemptId)

    // Backend ledger atomically paused rollout, recorded incident, and queued sanitized alert.
    expect(readRolloutRow()).toEqual({
      status: 'paused',
      pause_reason: 'incident_checksum_mismatch',
      sticky_incident_total: 1,
    })
    expect(readAttemptRow(attempt1.attemptId)).toMatchObject({
      status: 'failed',
      probe_write_status: 'passed',
      probe_read_status: 'failed',
      probe_delete_status: 'pending',
    })
    expect(readAssignmentRow(accountId)?.outcome).toBe('failed')
    expect(readIncidents()).toHaveLength(1)
    expect(readIncidents()[0]).toMatchObject({
      incident_class: 'checksum_mismatch',
      summary_code: 'probe_read_checksum_mismatch',
    })
    const alerts = readOwnerAlerts()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({
      incident_class: 'checksum_mismatch',
      summary_code: 'probe_read_checksum_mismatch',
      delivery_status: 'pending',
    })
    const serializedAlert = JSON.stringify(
      d1.db.prepare('SELECT * FROM continuity_owner_alerts').all()
    )
    expect(serializedAlert).not.toContain(accountId)
    expect(serializedAlert).not.toContain(attempt1.attemptId)
    expect(serializedAlert).not.toContain(attempt1.challenge)
    expect(serializedAlert).not.toContain(attempt1.probeObjectToken)

    // Duplicate mismatch retry deduplicates without adding a second incident/alert.
    const dupMismatch = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding1, localComparison: 'mismatch', objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(dupMismatch.status).toBe(200)
    expect(dupMismatch.body).toEqual({
      ok: true,
      objectGeneration: 1,
      outcome: 'incident_recorded',
      deduplicated: true,
    })
    expect(readIncidents()).toHaveLength(1)
    expect(readOwnerAlerts()).toHaveLength(1)
    expect(readRolloutRow()?.sticky_incident_total).toBe(1)

    // Subsequent matched report CANNOT hide the recorded incident.
    const hideAttempt = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding1, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(hideAttempt.status).toBe(409)
    expect(hideAttempt.body).toEqual({
      ok: false,
      error: 'attempt_terminal',
      code: 'attempt_terminal',
    })

    // While rollout remains paused, a recovery attempt (#2) stays OPEN and can complete full probe + report.
    const recoveryAttempt = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId,
      idempotencyKey: 'recovery-after-mismatch-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 5_000,
    })
    expect(recoveryAttempt.ok).toBe(true)
    if (!recoveryAttempt.ok) throw new Error('expected recovery attempt')
    expect(recoveryAttempt.attemptNumber).toBe(2)

    const binding2 = {
      migrationVersion: V2,
      attemptId: recoveryAttempt.attemptId,
      challenge: recoveryAttempt.challenge,
      probeObjectToken: recoveryAttempt.probeObjectToken,
    }
    await runFullTransportProbe({
      binding: binding2,
      writerToken: s1.accessToken,
      readerToken: s2.accessToken,
      blob: encodeBase64Url(syntheticBlob(64, 42)),
      expectedGeneration: 2,
    })

    // Old generation (1) is rejected on attempt #2.
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_REPORT_PATH,
          { ...binding2, localComparison: 'matched', objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).status
    ).toBe(409)

    // Public generation 2 passes cleanly while rollout remains paused.
    const recoveryReport = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding2, localComparison: 'matched', objectGeneration: 2 },
      { token: s2.accessToken }
    )
    expect(recoveryReport.status).toBe(200)
    expect(recoveryReport.body).toEqual({
      ok: true,
      objectGeneration: 2,
      outcome: 'passed',
      deduplicated: false,
    })
    expect(readRolloutRow()?.status).toBe('paused')
    expect(readAttemptRow(recoveryAttempt.attemptId)).toMatchObject({
      status: 'verifying',
      probe_write_status: 'passed',
      probe_read_status: 'passed',
      probe_delete_status: 'passed',
      probe_generation: 2,
    })
  })

  it('keeps report open during manual rollout pause and for suspended accounts', async () => {
    const accountId = syntheticId(0x31, 45)
    seedAccount({ accountId, seed: 45, status: 'suspended' })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 45),
      seed: 45,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 46),
      seed: 46,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const stateRow = d1.db
      .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
      .get() as { state_version: number }
    const paused = await pauseRollout(continuityDb(d1), {
      expectedStateVersion: stateRow.state_version,
      reason: 'manual',
      now: BASE_TIME + 1_000,
    })
    expect(paused.ok).toBe(true)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    await runFullTransportProbe({
      binding,
      writerToken: s1.accessToken,
      readerToken: s2.accessToken,
      blob: encodeBase64Url(syntheticBlob(32, 45)),
      expectedGeneration: 1,
    })
    const res = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      ok: true,
      objectGeneration: 1,
      outcome: 'passed',
      deduplicated: false,
    })
  })
})

describe('authentication, live committed v2, mixed sessions, and HTTP 426 semantics', () => {
  it('enforces live committed v2 sessions, 426 only below committed minimum, and 401 for uncommitted/invalid sessions', async () => {
    const committedId = syntheticId(0x31, 50)
    const uncommittedId = syntheticId(0x31, 51)
    const futureMinId = syntheticId(0x31, 52)
    seedAccount({
      accountId: committedId,
      seed: 50,
      commitProof: true,
      minimumVersion: 2,
    })
    seedAccount({ accountId: uncommittedId, seed: 51, commitProof: false })
    seedAccount({
      accountId: futureMinId,
      seed: 52,
      commitProof: true,
      minimumVersion: 3,
    })

    const v1Committed = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x41, 50),
      seed: 50,
      proofVersion: 1,
    })
    const v1Uncommitted = await seedSession({
      accountId: uncommittedId,
      sessionId: syntheticId(0x41, 51),
      seed: 51,
      proofVersion: 1,
    })
    const v2Uncommitted = await seedSession({
      accountId: uncommittedId,
      sessionId: syntheticId(0x41, 58),
      seed: 58,
      proofVersion: 2,
    })
    const v2Future = await seedSession({
      accountId: futureMinId,
      sessionId: syntheticId(0x41, 52),
      seed: 52,
      proofVersion: 2,
    })
    const v2Revoked = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x41, 53),
      seed: 53,
      proofVersion: 2,
      revokedAt: BASE_TIME - 1_000,
    })
    const v2Expired = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x41, 54),
      seed: 54,
      proofVersion: 2,
      expiresAt: BASE_TIME - 1_000,
    })
    const v2WrongSecret = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x41, 55),
      seed: 55,
      proofVersion: 2,
      tokenSecretOverride: 'wrong-secret-0000000000000000000000000000000',
    })
    const v2StaleEpoch = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x41, 56),
      seed: 56,
      proofVersion: 2,
      keyEpoch: 1,
      tokenKeyEpoch: 0,
    })

    const samplePayload = {
      ...SYNTHETIC_CONTINUITY_PROBE_FIXTURE.binding,
      localComparison: 'matched',
      objectGeneration: 1,
    }

    // Missing / bad / revoked / expired / uncommitted tokens -> 401 with WWW-Authenticate.
    for (const [label, tok] of [
      ['missing', undefined],
      ['malformed', 'not-a-jwt'],
      ['wrong secret', v2WrongSecret.accessToken],
      ['revoked', v2Revoked.accessToken],
      ['expired', v2Expired.accessToken],
      ['uncommitted v1', v1Uncommitted.accessToken],
      ['uncommitted v2', v2Uncommitted.accessToken],
    ] as const) {
      const res = await postJson(CONTINUITY_PROBE_REPORT_PATH, samplePayload, {
        token: tok,
      })
      expect(res.status, label).toBe(401)
      expect(res.body, label).toEqual({
        ok: false,
        error: 'unauthorized',
        code: 'unauthorized',
      })
      expect(res.headers.get('www-authenticate'), label).toBe(
        'Bearer error="invalid_token"'
      )
      expect(res.headers.get('cache-control'), label).toBe('no-store')
    }

    // Pre-rekey token -> 401 unauthorized with reason: key_changed.
    const staleEpochRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      samplePayload,
      { token: v2StaleEpoch.accessToken }
    )
    expect(staleEpochRes.status).toBe(401)
    expect(staleEpochRes.body).toEqual({
      ok: false,
      error: 'unauthorized',
      code: 'unauthorized',
      reason: 'key_changed',
    })
    expect(staleEpochRes.headers.get('cache-control')).toBe('no-store')

    // Committed v2 with obsolete v1 session -> 426 upgrade_required (no Retry-After).
    const v1UpgradeRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      samplePayload,
      { token: v1Committed.accessToken }
    )
    expect(v1UpgradeRes.status).toBe(426)
    expect(v1UpgradeRes.body).toEqual({
      ok: false,
      error: 'upgrade_required',
      code: 'upgrade_required',
    })
    expect(v1UpgradeRes.headers.get('retry-after')).toBeNull()
    expect(v1UpgradeRes.headers.get('cache-control')).toBe('no-store')

    // Future minimum_version=3 with v2 session -> 426 upgrade_required.
    const futureUpgradeRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      samplePayload,
      { token: v2Future.accessToken }
    )
    expect(futureUpgradeRes.status).toBe(426)
    expect(futureUpgradeRes.body).toEqual({
      ok: false,
      error: 'upgrade_required',
      code: 'upgrade_required',
    })
    expect(futureUpgradeRes.headers.get('retry-after')).toBeNull()
  })
})

describe('strict body bounds, streaming, canonical validation, and stale/terminal/conflict errors', () => {
  it('enforces 1 KiB JSON limit with/without Content-Length, rejects unknown/bad fields, and accepts valid streamed body', async () => {
    const accountId = syntheticId(0x31, 60)
    seedAccount({ accountId, seed: 60 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 60),
      seed: 60,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 61),
      seed: 61,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    const validPayload = {
      ...binding,
      localComparison: 'matched',
      objectGeneration: 1,
    }

    // Missing or non-JSON Content-Type -> 400.
    expect(
      (
        await postJson(CONTINUITY_PROBE_REPORT_PATH, validPayload, {
          token: s1.accessToken,
          headers: { 'content-type': 'text/plain' },
        })
      ).status
    ).toBe(400)
    expect(
      (
        await postJson(CONTINUITY_PROBE_REPORT_PATH, validPayload, {
          token: s1.accessToken,
          headers: { 'content-type': null },
        })
      ).status
    ).toBe(400)

    // Declared Content-Length > 1024 -> 413 too_large; invalid Content-Length -> 400.
    for (const declared of [
      String(CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes + 1),
      '8192',
      '9007199254740992',
    ]) {
      const res = await postJson(CONTINUITY_PROBE_REPORT_PATH, validPayload, {
        token: s1.accessToken,
        headers: { 'content-length': declared },
      })
      expect(res.status, declared).toBe(413)
      expect(res.body).toEqual({
        ok: false,
        error: 'too_large',
        code: 'too_large',
      })
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(
      (
        await postJson(CONTINUITY_PROBE_REPORT_PATH, validPayload, {
          token: s1.accessToken,
          headers: { 'content-length': '-5' },
        })
      ).status
    ).toBe(400)

    // Streamed JSON > 1024 bytes WITHOUT Content-Length -> 413 too_large.
    const oversizedStreamBytes = new TextEncoder().encode(
      ' '.repeat(CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes) +
        JSON.stringify(validPayload)
    )
    const streamedOversized = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      undefined,
      {
        token: s1.accessToken,
        headers: { 'content-length': null },
        rawBody: streamChunks([
          oversizedStreamBytes.subarray(0, 512),
          oversizedStreamBytes.subarray(512),
        ]),
      }
    )
    expect(streamedOversized.status).toBe(413)
    expect(streamedOversized.body).toEqual({
      ok: false,
      error: 'too_large',
      code: 'too_large',
    })

    // Malformed JSON -> 400 without leaking SyntaxError or body contents.
    const malformed = await postJson(CONTINUITY_PROBE_REPORT_PATH, undefined, {
      token: s1.accessToken,
      rawBody: '{"migrationVersion":2,"secretField":',
    })
    expect(malformed.status).toBe(400)
    expect(malformed.body).toEqual({
      ok: false,
      error: 'bad_request',
      code: 'bad_request',
    })
    expect(malformed.rawText).not.toContain('secretField')

    // Unknown / privileged / boolean / timestamp fields -> 400.
    for (const extra of [
      { accountId },
      { sessionId: s1.sessionId },
      { verified: true },
      { probePassed: true },
      { checksumMatched: true },
      { cleanupConfirmed: true },
      { now: BASE_TIME },
      { alertSink: 'https://evil.example' },
    ]) {
      const res = await postJson(
        CONTINUITY_PROBE_REPORT_PATH,
        { ...validPayload, ...extra },
        { token: s1.accessToken }
      )
      expect(res.status, JSON.stringify(extra)).toBe(400)
    }

    // Missing objectGeneration for matched/mismatch, bad comparison, non-canonical tokens -> 400.
    const short12 = encodeBase64Url(syntheticBlob(12, 1))
    const short18 = encodeBase64Url(syntheticBlob(18, 2))
    const nonCanonical22 = `${attempt.attemptId.slice(0, 21)}B`
    for (const badBody of [
      { ...binding, localComparison: 'matched' },
      { ...binding, localComparison: 'mismatch' },
      { ...binding, localComparison: 'matched', objectGeneration: 0 },
      { ...binding, localComparison: 'incomplete', objectGeneration: -1 },
      { ...binding, localComparison: 'passed', objectGeneration: 1 },
      { ...validPayload, migrationVersion: 1 },
      { ...validPayload, attemptId: short12 },
      { ...validPayload, attemptId: nonCanonical22 },
      { ...validPayload, challenge: short18 },
      { ...validPayload, probeObjectToken: short12 },
    ]) {
      const res = await postJson(CONTINUITY_PROBE_REPORT_PATH, badBody, {
        token: s1.accessToken,
      })
      expect(res.status, JSON.stringify(badBody)).toBe(400)
    }

    // Valid streamed body <= 1024 bytes WITHOUT Content-Length and with charset parameter -> 200.
    await runFullTransportProbe({
      binding,
      writerToken: s1.accessToken,
      readerToken: s2.accessToken,
      blob: encodeBase64Url(syntheticBlob(64, 60)),
      expectedGeneration: 1,
    })
    const validStreamBytes = new TextEncoder().encode(
      JSON.stringify(validPayload)
    )
    const streamedOk = await postJson(CONTINUITY_PROBE_REPORT_PATH, undefined, {
      token: s2.accessToken,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': null,
      },
      rawBody: streamChunks([
        validStreamBytes.subarray(0, 64),
        validStreamBytes.subarray(64),
      ]),
    })
    expect(streamedOk.status).toBe(200)
    expect(streamedOk.body).toEqual({
      ok: true,
      objectGeneration: 1,
      outcome: 'passed',
      deduplicated: false,
    })
  })

  it('maps cross-account, wrong binding, stale/terminal/timed-out/expired, epoch/committed-gen drift, and mid-flight revocation races consistently', async () => {
    const accountId = syntheticId(0x31, 70)
    const otherAccountId = syntheticId(0x31, 71)
    seedAccount({ accountId, seed: 70, keyEpoch: 1, proofGeneration: 1 })
    seedAccount({ accountId: otherAccountId, seed: 71, keyEpoch: 1 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 70),
      seed: 70,
    })
    const s2 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 71),
      seed: 71,
    })
    const otherSession = await seedSession({
      accountId: otherAccountId,
      sessionId: syntheticId(0x41, 72),
      seed: 72,
    })
    await setupActiveCohort([{ accountId }, { accountId: otherAccountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }

    await runFullTransportProbe({
      binding,
      writerToken: s1.accessToken,
      readerToken: s2.accessToken,
      blob: encodeBase64Url(syntheticBlob(48, 70)),
      expectedGeneration: 1,
    })

    // Cross-account -> 404 not_found.
    const crossAccount = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: otherSession.accessToken }
    )
    expect(crossAccount.status).toBe(404)
    expect(crossAccount.body).toEqual({
      ok: false,
      error: 'not_found',
      code: 'not_found',
    })

    // Wrong challenge vs wrong probeObjectToken -> identical redacted 403 forbidden.
    const wrongChallenge = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...binding,
        challenge: encodeBase64Url(syntheticBlob(24, 91)),
        localComparison: 'matched',
        objectGeneration: 1,
      },
      { token: s1.accessToken }
    )
    const wrongToken = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...binding,
        probeObjectToken: encodeBase64Url(syntheticBlob(16, 92)),
        localComparison: 'matched',
        objectGeneration: 1,
      },
      { token: s1.accessToken }
    )
    expect(wrongChallenge.status).toBe(403)
    expect(wrongToken.status).toBe(403)
    expect(wrongChallenge.body).toEqual({
      ok: false,
      error: 'forbidden',
      code: 'forbidden',
    })
    expect(wrongToken.body).toEqual(wrongChallenge.body)

    // Mid-flight TOCTOU race: revoke s2 AFTER authenticateAccount + receipt read and BEFORE commit batch.
    let batchCalls = 0
    const racingD1: D1Database = Object.assign(Object.create(d1), {
      batch: async (statements: Parameters<MemoryD1['batch']>[0]) => {
        batchCalls += 1
        const res = await d1.batch(statements)
        if (batchCalls === 1) {
          d1.db
            .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
            .run(Date.now(), s2.sessionId)
        }
        return res
      },
    })
    const raceRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken, env: createTestEnv({ ACCOUNTS_DB: racingD1 }) }
    )
    expect(raceRes.status).toBe(401)
    expect(raceRes.body).toEqual({
      ok: false,
      error: 'unauthorized',
      code: 'unauthorized',
    })
    expect(readAttemptRow(attempt.attemptId)?.probe_delete_status).toBe(
      'pending'
    )
    d1.db
      .prepare('UPDATE account_sessions SET revoked_at = NULL WHERE id = ?')
      .run(s2.sessionId)

    // Committed generation drift -> 409 conflict.
    d1.db
      .prepare('UPDATE account_proofs SET generation = 2 WHERE account_id = ?')
      .run(accountId)
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_REPORT_PATH,
          { ...binding, localComparison: 'matched', objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).body
    ).toEqual({ ok: false, error: 'conflict', code: 'conflict' })
    d1.db
      .prepare('UPDATE account_proofs SET generation = 1 WHERE account_id = ?')
      .run(accountId)

    // Epoch drift -> 409 conflict.
    d1.db
      .prepare('UPDATE continuity_attempts SET target_key_epoch = 2 WHERE id = ?')
      .run(attempt.attemptId)
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_REPORT_PATH,
          { ...binding, localComparison: 'matched', objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).body
    ).toEqual({ ok: false, error: 'conflict', code: 'conflict' })
    d1.db
      .prepare('UPDATE continuity_attempts SET target_key_epoch = 1 WHERE id = ?')
      .run(attempt.attemptId)

    // Stale (superseded) attempt -> 409 stale_attempt.
    d1.db
      .prepare(
        'UPDATE continuity_assignments SET current_attempt_id = ? WHERE account_id = ?'
      )
      .run(syntheticId(0x99, 70), accountId)
    const staleRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(staleRes.status).toBe(409)
    expect(staleRes.body).toEqual({
      ok: false,
      error: 'stale_attempt',
      code: 'stale_attempt',
    })
    d1.db
      .prepare(
        'UPDATE continuity_assignments SET current_attempt_id = ? WHERE account_id = ?'
      )
      .run(attempt.attemptId, accountId)

    // Terminal attempt -> 409 attempt_terminal.
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
      .run(attempt.attemptId)
    const terminalRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(terminalRes.status).toBe(409)
    expect(terminalRes.body).toEqual({
      ok: false,
      error: 'attempt_terminal',
      code: 'attempt_terminal',
    })
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'started' WHERE id = ?")
      .run(attempt.attemptId)

    // Timed-out attempt -> 410 attempt_timed_out.
    d1.db
      .prepare('UPDATE continuity_attempts SET deadline_at = ? WHERE id = ?')
      .run(BASE_TIME - 1_000, attempt.attemptId)
    const timedOutRes = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      { ...binding, localComparison: 'incomplete' },
      { token: s2.accessToken }
    )
    expect(timedOutRes.status).toBe(410)
    expect(timedOutRes.body).toEqual({
      ok: false,
      error: 'attempt_timed_out',
      code: 'attempt_timed_out',
    })
  })

  it('maps expired probe receipts to 410 gone across matched, mismatch, and incomplete', async () => {
    const accountId = syntheticId(0x31, 75)
    seedAccount({ accountId, seed: 75 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 75),
      seed: 75,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    expect(
      (
        await postJson(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(200)

    d1.db
      .prepare('UPDATE continuity_attempts SET deadline_at = ? WHERE id = ?')
      .run(BASE_TIME + 60 * 60 * 1000, attempt.attemptId)
    d1.db
      .prepare('UPDATE continuity_probes SET expires_at = ? WHERE attempt_id = ?')
      .run(BASE_TIME + 1_000, attempt.attemptId)
    const cleaned = await cleanupExpiredContinuityProbes(env, {
      now: BASE_TIME + 2_000,
    })
    expect(cleaned).toMatchObject({ ok: true, expiredOrphansCleared: 1 })
    vi.setSystemTime(BASE_TIME + 2_000)

    for (const body of [
      { ...binding, localComparison: 'matched', objectGeneration: 1 },
      { ...binding, localComparison: 'mismatch', objectGeneration: 1 },
      { ...binding, localComparison: 'incomplete' },
    ]) {
      const res = await postJson(CONTINUITY_PROBE_REPORT_PATH, body, {
        token: s1.accessToken,
      })
      expect(res.status, body.localComparison).toBe(410)
      expect(res.body).toEqual({
        ok: false,
        error: 'gone',
        code: 'gone',
      })
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })
})

describe('edge rate limiting and error / Sentry sanitization', () => {
  it('enforces edge rate limit on report with 429 Retry-After: 60 and Cache-Control: no-store', async () => {
    const accountId = syntheticId(0x31, 80)
    seedAccount({ accountId, seed: 80 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 80),
      seed: 80,
    })
    limiterState.putRemaining = 0
    limiterState.readRemaining = 10

    const res = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        ...SYNTHETIC_CONTINUITY_PROBE_FIXTURE.binding,
        localComparison: 'incomplete',
      },
      { token: s1.accessToken }
    )
    expect(res.status).toBe(429)
    expect(res.body).toEqual({
      ok: false,
      error: 'rate_limited',
      code: 'rate_limited',
      retryAfter: 60,
    })
    expect(res.headers.get('retry-after')).toBe('60')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('redacts D1 query errors across HTTP responses, console logs, and Sentry events', async () => {
    const accountId = syntheticId(0x31, 85)
    seedAccount({ accountId, seed: 85 })
    const s1 = await seedSession({
      accountId,
      sessionId: syntheticId(0x41, 85),
      seed: 85,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const failingD1 = failQueries(
      d1,
      /continuity_probes/i,
      `D1_ERROR: synthetic report failure account=${accountId} session=${s1.sessionId} attempt=${attempt.attemptId} challenge=${attempt.challenge} token=${attempt.probeObjectToken}`
    )

    const res = await postJson(
      CONTINUITY_PROBE_REPORT_PATH,
      {
        migrationVersion: V2,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        probeObjectToken: attempt.probeObjectToken,
        localComparison: 'matched',
        objectGeneration: 1,
      },
      { token: s1.accessToken }
    )
    expect(failingD1).toHaveBeenCalledWith(
      expect.stringMatching(/continuity_probes/i)
    )
    failingD1.mockRestore()
    expect(res.status).toBe(500)
    expect(res.body).toEqual({
      ok: false,
      error: 'internal',
      code: 'internal',
    })
    expect(res.headers.get('cache-control')).toBe('no-store')

    const sentryEvents = await recorder.events()
    expect(
      sentryEvents.flatMap((event) => event.exception?.values ?? [])
    ).toContainEqual(
      expect.objectContaining({
        type: 'DatabaseError',
        value: 'database query failed: continuity/probeStore/readReceipt',
      })
    )
    const serialized = JSON.stringify({
      response: res.rawText,
      consoleErrors,
      sentry: sentryEvents,
    })
    for (const secret of [
      accountId,
      s1.sessionId,
      attempt.attemptId,
      attempt.challenge,
      attempt.probeObjectToken,
    ]) {
      expect(serialized).not.toContain(secret)
    }
  })
})
