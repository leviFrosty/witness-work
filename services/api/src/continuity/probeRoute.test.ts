import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTINUITY_PROBE_LIMITS,
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_PATHS,
  parseContinuityProbeDeleteResponse,
  parseContinuityProbeGetResponse,
  parseContinuityProbePutResponse,
} from '@shared/continuity/probe'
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
  pauseRollout,
  readContinuityProbeReceipt,
  recordConfirmedIncident,
  stageMigrationStart,
  type StageMigrationStartResult,
} from './index'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const BASE_URL = 'https://api.witnesswork.app'
const TOKEN_SECRET = 'synthetic-continuity-probe-route-token-secret-0123456789'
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

const makeLimiter = (
  kind: 'put' | 'read'
): RateLimit => ({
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

const createTestEnv = (
  overrides: Partial<Environment> = {}
): Environment =>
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
    CF_VERSION_METADATA: { id: 'test', tag: '', timestamp: '2026-12-01T00:00:00Z' },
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
    const frozen = await freezeMigrationPopulation(
      db,
      {
        eligibleWithDataPopulation: 100,
        eligibleNoDataPopulation: 20,
        confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
        now,
      }
    )
    expect(frozen.ok).toBe(true)
  }

  const created = await createDraftCohort(
    db,
    { cohortId, plannedMemberCount: Math.max(10, members.length), now }
  )
  expect(created.ok).toBe(true)

  const added = await addDraftCohortMembers(
    db,
    {
      cohortId,
      members: members.map((member) => ({
        accountId: member.accountId,
        priorData: member.priorData ?? true,
        isCanary: member.isCanary ?? true,
        platform: 'ios',
        appBuild: '1.50.0+1',
      })),
      now,
    }
  )
  expect(added.ok).toBe(true)

  const frozeCohort = await freezeCohort(db, { cohortId, now })
  expect(frozeCohort.ok).toBe(true)

  const stateRow = d1.db
    .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
    .get() as { state_version: number }
  const expanded = await expandRolloutToCohort(
    db,
    {
      cohortId,
      expectedStateVersion: stateRow.state_version,
      confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
      now,
    }
  )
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

const postProbe = async (
  path: string,
  body: unknown,
  options: {
    token?: string
    env?: Environment
    headers?: Record<string, string | null>
    rawBody?: BodyInit
    method?: string
  } = {}
): Promise<{ status: number; headers: Headers; body: unknown; rawText: string }> => {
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
  return { status: response.status, headers: response.headers, body: parsed, rawText }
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
              client_result_status, attempt_number
       FROM continuity_attempts WHERE id = ?`
    )
    .get(attemptId) as
    | {
        status: string
        probe_write_status: string
        probe_read_status: string
        probe_delete_status: string
        client_result_status: string
        attempt_number: number
      }
    | undefined

const readProbeRow = (attemptId: string) =>
  d1.db
    .prepare(
      `SELECT object_generation, state, blob_b64, blob_size, write_session_id,
              read_session_id, read_at, read_count, delete_session_id, deleted_at,
              post_delete_absence_confirmed_at, expired_at
       FROM continuity_probes WHERE attempt_id = ?`
    )
    .get(attemptId) as
    | {
        object_generation: number
        state: string
        blob_b64: string | null
        blob_size: number | null
        write_session_id: string
        read_session_id: string | null
        read_at: number | null
        read_count: number
        delete_session_id: string | null
        deleted_at: number | null
        post_delete_absence_confirmed_at: number | null
        expired_at: number | null
      }
    | undefined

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

describe('POST /accounts/v1/continuity/probe/{put,get,delete} — enablement & route surface', () => {
  it('fails closed with 503 disabled when CONTINUITY_PROBE_ROUTES_ENABLED is absent or non-true', async () => {
    const accountId = syntheticId(0x10, 1)
    seedAccount({ accountId, seed: 1 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId(0x20, 1),
      seed: 1,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const disabledVariants: (string | undefined)[] = [
      undefined,
      '',
      'false',
      'off',
      '0',
      '1',
      'on',
      'TRUE',
      'yes',
    ]

    for (const flagValue of disabledVariants) {
      const disabledEnv = createTestEnv({
        CONTINUITY_PROBE_ROUTES_ENABLED: flagValue,
      })
      for (const path of Object.values(CONTINUITY_PROBE_PATHS)) {
        const res = await postProbe(
          path,
          {
            migrationVersion: V2,
            attemptId: attempt.attemptId,
            challenge: attempt.challenge,
            probeObjectToken: attempt.probeObjectToken,
            ...(path.endsWith('/put')
              ? { blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob }
              : {}),
          },
          { token: session.accessToken, env: disabledEnv }
        )
        expect(res.status, `${path} flag=${String(flagValue)}`).toBe(503)
        expect(res.body).toEqual({
          ok: false,
          error: 'disabled',
          code: 'disabled',
          retryAfter: 60,
        })
        expect(res.headers.get('retry-after')).toBe('60')
        expect(res.headers.get('cache-control')).toBe('no-store')
      }
    }

    // Even with explicit 'true', missing ACCOUNTS_DB returns 503 disabled.
    const noDbEnv = createTestEnv({
      CONTINUITY_PROBE_ROUTES_ENABLED: 'true',
      ACCOUNTS_DB: undefined,
    })
    const noDbRes = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      SYNTHETIC_CONTINUITY_PROBE_FIXTURE.requests.put,
      { token: session.accessToken, env: noDbEnv }
    )
    expect(noDbRes.status).toBe(503)
    expect(noDbRes.body).toMatchObject({ ok: false, code: 'disabled' })
    expect(noDbRes.headers.get('cache-control')).toBe('no-store')
  })

  it('mounts only POST /accounts/v1/continuity/probe/{put,get,delete} and rejects other methods/paths', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      for (const path of Object.values(CONTINUITY_PROBE_PATHS)) {
        const res = await postProbe(path, undefined, { method })
        expect(res.status, `${method} ${path}`).toBe(404)
        expect(res.body).toEqual({
          ok: false,
          error: 'not_found',
          code: 'not_found',
        })
      }
    }

    for (const extraPath of [
      '/accounts/v1/continuity/probe',
      '/accounts/v1/continuity/probe/receipt',
      '/accounts/v1/continuity/probe/cleanup',
      '/accounts/v1/continuity/probe/list',
      '/accounts/v1/continuity/probe/status',
    ]) {
      const res = await postProbe(extraPath, {})
      expect(res.status, extraPath).toBe(404)
    }
  })
})

describe('happy path, shared wire codec, distinct session read, and no ledger pass', () => {
  it('completes PUT -> distinct-session GET -> DELETE -> post-delete GET with shared codec validation and never marks ledger pass', async () => {
    const fixture = createSyntheticContinuityProbeFixture(11)
    const accountId = fixture.accountId
    seedAccount({ accountId, seed: 11 })
    const writer = await seedSession({
      accountId,
      sessionId: fixture.writeSessionId,
      seed: 12,
    })
    const reader = await seedSession({
      accountId,
      sessionId: fixture.readSessionId,
      seed: 13,
    })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }

    // 1. PUT by writer session.
    const putRes = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: fixture.blob },
      { token: writer.accessToken }
    )
    expect(putRes.status).toBe(200)
    expect(putRes.headers.get('cache-control')).toBe('no-store')
    expect(putRes.headers.get('x-content-type-options')).toBe('nosniff')
    const parsedPut = parseContinuityProbePutResponse(putRes.body)
    expect(parsedPut).toEqual({
      ok: true,
      response: { ok: true, objectGeneration: 1 },
    })

    // 2. Same-session GET of active probe is forbidden and never returns ciphertext.
    const sameSessionGet = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: writer.accessToken }
    )
    expect(sameSessionGet.status).toBe(403)
    expect(sameSessionGet.body).toEqual({
      ok: false,
      error: 'forbidden',
      code: 'forbidden',
    })
    expect(sameSessionGet.headers.get('cache-control')).toBe('no-store')
    expect(readProbeRow(attempt.attemptId)?.read_count).toBe(0)
    expect(readProbeRow(attempt.attemptId)?.read_at).toBeNull()

    // 3. Generationless GET on active probe never returns ciphertext.
    const genlessActiveWriter = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      binding,
      { token: writer.accessToken }
    )
    expect(genlessActiveWriter.status).toBe(403)
    const genlessActiveReader = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      binding,
      { token: reader.accessToken }
    )
    expect(genlessActiveReader.status).toBe(409)
    expect(readProbeRow(attempt.attemptId)?.read_count).toBe(0)

    // 4. Distinct second session GET with matching public generation returns exact ciphertext.
    const getRes = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: reader.accessToken }
    )
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('cache-control')).toBe('no-store')
    const parsedGet = parseContinuityProbeGetResponse(getRes.body)
    expect(parsedGet.ok).toBe(true)
    if (parsedGet.ok && parsedGet.present) {
      expect(parsedGet.response).toEqual({
        ok: true,
        objectGeneration: 1,
        blob: fixture.blob,
      })
      expect(parsedGet.blobBytes).toEqual(fixture.blobBytes)
    } else {
      throw new Error('expected present GET response')
    }

    // 5. DELETE by writer session with matching public generation.
    const deleteRes = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      { ...binding, objectGeneration: 1 },
      { token: writer.accessToken }
    )
    expect(deleteRes.status).toBe(200)
    expect(deleteRes.headers.get('cache-control')).toBe('no-store')
    expect(parseContinuityProbeDeleteResponse(deleteRes.body)).toEqual({
      ok: true,
      response: { ok: true, absent: true },
    })

    // 6. Post-delete GET by writer session confirms absence.
    const absenceRes = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: writer.accessToken }
    )
    expect(absenceRes.status).toBe(200)
    expect(absenceRes.headers.get('cache-control')).toBe('no-store')
    expect(parseContinuityProbeGetResponse(absenceRes.body)).toEqual({
      ok: true,
      present: false,
      response: { ok: true, absent: true },
    })

    // Verify objective probe row receipts were recorded and ciphertext wiped.
    const probeRow = readProbeRow(attempt.attemptId)
    expect(probeRow?.state).toBe('deleted')
    expect(probeRow?.blob_b64).toBeNull()
    expect(probeRow?.blob_size).toBeNull()
    expect(probeRow?.write_session_id).toBe(writer.sessionId)
    expect(probeRow?.read_session_id).toBe(reader.sessionId)
    expect(probeRow?.read_count).toBe(1)
    expect(probeRow?.delete_session_id).toBe(writer.sessionId)
    expect(probeRow?.deleted_at).not.toBeNull()
    expect(probeRow?.post_delete_absence_confirmed_at).not.toBeNull()

    // Verify continuity ledger NEVER marks plaintext verification or pass.
    const attemptRow = readAttemptRow(attempt.attemptId)
    expect(attemptRow).toEqual({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
      client_result_status: 'pending',
      attempt_number: 1,
    })
  })

  it('remains available to suspended accounts for recovery/verification', async () => {
    const accountId = syntheticId(0x10, 20)
    seedAccount({ accountId, seed: 20, status: 'suspended' })
    const s1 = await seedSession({ accountId, sessionId: syntheticId(0x20, 20), seed: 20 })
    const s2 = await seedSession({ accountId, sessionId: syntheticId(0x20, 21), seed: 21 })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    const putRes = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
      { token: s1.accessToken }
    )
    expect(putRes.status).toBe(200)
    const getRes = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(getRes.status).toBe(200)
    const delRes = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      { ...binding, objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(delRes.status).toBe(200)
  })
})

describe('non-exposure and non-trust of global D1 autoincrement object_generation', () => {
  it('uses per-account attemptNumber externally and rejects raw internal D1 row IDs before mutation', async () => {
    const accountA = syntheticId(0x10, 30)
    const accountB = syntheticId(0x10, 31)
    seedAccount({ accountId: accountA, seed: 30 })
    seedAccount({ accountId: accountB, seed: 31 })
    const a1 = await seedSession({ accountId: accountA, sessionId: syntheticId(0x20, 30), seed: 30 })
    const b1 = await seedSession({ accountId: accountB, sessionId: syntheticId(0x20, 31), seed: 31 })
    const b2 = await seedSession({ accountId: accountB, sessionId: syntheticId(0x20, 32), seed: 32 })
    await setupActiveCohort([{ accountId: accountA }, { accountId: accountB }])

    // Advance global autoincrement on continuity_probes by putting Account A's probe
    // and jumping sqlite_sequence to simulate high global cross-account traffic.
    const attemptA = await stageAttempt(accountA)
    const putA = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      {
        migrationVersion: V2,
        attemptId: attemptA.attemptId,
        challenge: attemptA.challenge,
        probeObjectToken: attemptA.probeObjectToken,
        blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob,
      },
      { token: a1.accessToken }
    )
    expect(putA.status).toBe(200)
    expect(putA.body).toEqual({ ok: true, objectGeneration: 1 })

    d1.db
      .prepare("UPDATE sqlite_sequence SET seq = 4199 WHERE name = 'continuity_probes'")
      .run()

    // Account B's first attempt gets internal object_generation = 4200,
    // but its public generation MUST be attemptNumber = 1.
    const attemptB1 = await stageAttempt(accountB)
    const bindingB1 = {
      migrationVersion: V2,
      attemptId: attemptB1.attemptId,
      challenge: attemptB1.challenge,
      probeObjectToken: attemptB1.probeObjectToken,
    }
    const blob1 = encodeBase64Url(syntheticBlob(64, 31))
    const putB1 = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...bindingB1, blob: blob1 },
      { token: b1.accessToken }
    )
    expect(putB1.status).toBe(200)
    expect(putB1.body).toEqual({ ok: true, objectGeneration: 1 })

    const internalRowB1 = readProbeRow(attemptB1.attemptId)
    expect(internalRowB1?.object_generation).toBe(4200)

    // Presenting the raw internal D1 autoincrement ID (4200) MUST be rejected before mutation.
    const rawIdGet = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...bindingB1, objectGeneration: 4200 },
      { token: b2.accessToken }
    )
    expect(rawIdGet.status).toBe(409)
    expect(rawIdGet.body).toEqual({
      ok: false,
      error: 'conflict',
      code: 'conflict',
    })
    expect(readProbeRow(attemptB1.attemptId)?.read_count).toBe(0)

    const rawIdDelete = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      { ...bindingB1, objectGeneration: 4200 },
      { token: b1.accessToken }
    )
    expect(rawIdDelete.status).toBe(409)
    expect(readProbeRow(attemptB1.attemptId)?.state).toBe('active')
    expect(readProbeRow(attemptB1.attemptId)?.blob_b64).toBe(blob1)

    // Public generation 1 translates to internal 4200 and returns public 1 (never 4200).
    const pubGetB1 = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...bindingB1, objectGeneration: 1 },
      { token: b2.accessToken }
    )
    expect(pubGetB1.status).toBe(200)
    expect(pubGetB1.body).toEqual({
      ok: true,
      objectGeneration: 1,
      blob: blob1,
    })
    expect(pubGetB1.rawText).not.toContain('4200')

    // Now expire attemptB1 and start attempt #2 for Account B (attemptNumber = 2,
    // internal object_generation = 7777).
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
      .run(attemptB1.attemptId)
    d1.db
      .prepare("UPDATE sqlite_sequence SET seq = 7776 WHERE name = 'continuity_probes'")
      .run()

    const attemptB2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: accountB,
      idempotencyKey: 'recovery-b-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 5_000,
    })
    expect(attemptB2.ok).toBe(true)
    if (!attemptB2.ok) throw new Error('recovery attempt failed')
    expect(attemptB2.attemptNumber).toBe(2)

    const bindingB2 = {
      migrationVersion: V2,
      attemptId: attemptB2.attemptId,
      challenge: attemptB2.challenge,
      probeObjectToken: attemptB2.probeObjectToken,
    }
    const blob2 = encodeBase64Url(syntheticBlob(80, 32))
    const putB2 = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...bindingB2, blob: blob2 },
      { token: b1.accessToken }
    )
    expect(putB2.status).toBe(200)
    expect(putB2.body).toEqual({ ok: true, objectGeneration: 2 })
    expect(readProbeRow(attemptB2.attemptId)?.object_generation).toBe(7777)

    // Attempt #1's generation (1) and raw row ID (7777) are both rejected on attempt #2.
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...bindingB2, objectGeneration: 1 },
          { token: b2.accessToken }
        )
      ).status
    ).toBe(409)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...bindingB2, objectGeneration: 7777 },
          { token: b2.accessToken }
        )
      ).status
    ).toBe(409)
    expect(readProbeRow(attemptB2.attemptId)?.read_count).toBe(0)

    // Public generation 2 succeeds and returns 2.
    const pubGetB2 = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...bindingB2, objectGeneration: 2 },
      { token: b2.accessToken }
    )
    expect(pubGetB2.status).toBe(200)
    expect(pubGetB2.body).toEqual({
      ok: true,
      objectGeneration: 2,
      blob: blob2,
    })
  })
})

describe('paused rollout availability', () => {
  it('keeps probe PUT/GET/DELETE and crash cleanup available under manual pause and incident auto-pause', async () => {
    const accountA = syntheticId(0x10, 40)
    const accountB = syntheticId(0x10, 41)
    seedAccount({ accountId: accountA, seed: 40 })
    seedAccount({ accountId: accountB, seed: 41 })
    const a1 = await seedSession({ accountId: accountA, sessionId: syntheticId(0x20, 40), seed: 40 })
    const a2 = await seedSession({ accountId: accountA, sessionId: syntheticId(0x20, 41), seed: 41 })
    const b1 = await seedSession({ accountId: accountB, sessionId: syntheticId(0x20, 42), seed: 42 })
    const b2 = await seedSession({ accountId: accountB, sessionId: syntheticId(0x20, 43), seed: 43 })
    await setupActiveCohort([{ accountId: accountA }, { accountId: accountB }])

    // Start in-flight attempt A before pause, and attempt B before incident pause.
    const attemptA = await stageAttempt(accountA)
    const attemptB1 = await stageAttempt(accountB)
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
      .run(attemptB1.attemptId)

    // Trigger manual pause first.
    const stateRow = d1.db
      .prepare('SELECT state_version FROM continuity_rollout_state WHERE id = 1')
      .get() as { state_version: number }
    const paused = await pauseRollout(
      continuityDb(d1),
      {
        expectedStateVersion: stateRow.state_version,
        reason: 'manual',
        now: BASE_TIME + 1_000,
      }
    )
    expect(paused.ok).toBe(true)

    // Also reinforce with a confirmed incident auto-pause.
    const incident = await recordConfirmedIncident(env, {
      migrationVersion: V2,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'probe_pause_test',
      dedupKey: 'incident-pause-test-1',
      accountId: accountB,
      attemptId: attemptB1.attemptId,
      now: BASE_TIME + 2_000,
    })
    expect(incident.ok).toBe(true)

    // 1. In-flight attempt A completes full roundtrip while paused.
    const bindingA = {
      migrationVersion: V2,
      attemptId: attemptA.attemptId,
      challenge: attemptA.challenge,
      probeObjectToken: attemptA.probeObjectToken,
    }
    const blobA = encodeBase64Url(syntheticBlob(48, 40))
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...bindingA, blob: blobA },
          { token: a1.accessToken }
        )
      ).status
    ).toBe(200)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...bindingA, objectGeneration: 1 },
          { token: a2.accessToken }
        )
      ).body
    ).toEqual({ ok: true, objectGeneration: 1, blob: blobA })
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.delete,
          { ...bindingA, objectGeneration: 1 },
          { token: a1.accessToken }
        )
      ).status
    ).toBe(200)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...bindingA, objectGeneration: 1 },
          { token: a1.accessToken }
        )
      ).body
    ).toEqual({ ok: true, absent: true })

    // 2. Recovery attempt started while paused also completes full roundtrip.
    const recoveryB = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: accountB,
      idempotencyKey: 'recovery-while-paused-b',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: BASE_TIME + 3_000,
    })
    expect(recoveryB.ok).toBe(true)
    if (!recoveryB.ok) throw new Error('expected recovery attempt to open while paused')

    const bindingB = {
      migrationVersion: V2,
      attemptId: recoveryB.attemptId,
      challenge: recoveryB.challenge,
      probeObjectToken: recoveryB.probeObjectToken,
    }
    const blobB = encodeBase64Url(syntheticBlob(32, 41))
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...bindingB, blob: blobB },
          { token: b1.accessToken }
        )
      ).body
    ).toEqual({ ok: true, objectGeneration: recoveryB.attemptNumber })
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...bindingB, objectGeneration: recoveryB.attemptNumber },
          { token: b2.accessToken }
        )
      ).body
    ).toEqual({
      ok: true,
      objectGeneration: recoveryB.attemptNumber,
      blob: blobB,
    })
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.delete,
          bindingB,
          { token: b2.accessToken }
        )
      ).body
    ).toEqual({ ok: true, absent: true })

    // Rollout remains paused.
    const rollout = d1.db
      .prepare('SELECT status FROM continuity_rollout_state WHERE id = 1')
      .get() as { status: string }
    expect(rollout.status).toBe('paused')
  })
})

describe('authentication, live v2 enforcement, and HTTP 426 compatibility flow', () => {
  it('enforces live v2 sessions, 426 upgrade_required for obsolete sessions, and 401 for uncommitted v1 or invalid tokens', async () => {
    const committedId = syntheticId(0x10, 50)
    const uncommittedId = syntheticId(0x10, 51)
    const futureMinId = syntheticId(0x10, 52)
    seedAccount({ accountId: committedId, seed: 50, commitProof: true, minimumVersion: 2 })
    seedAccount({ accountId: uncommittedId, seed: 51, commitProof: false })
    seedAccount({ accountId: futureMinId, seed: 52, commitProof: true, minimumVersion: 3 })

    const v1Committed = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x20, 50),
      seed: 50,
      proofVersion: 1,
    })
    const v1Uncommitted = await seedSession({
      accountId: uncommittedId,
      sessionId: syntheticId(0x20, 51),
      seed: 51,
      proofVersion: 1,
    })
    const v2Future = await seedSession({
      accountId: futureMinId,
      sessionId: syntheticId(0x20, 52),
      seed: 52,
      proofVersion: 2,
    })
    const v2Revoked = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x20, 53),
      seed: 53,
      proofVersion: 2,
      revokedAt: BASE_TIME - 1_000,
    })
    const v2ExpiredSession = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x20, 54),
      seed: 54,
      proofVersion: 2,
      expiresAt: BASE_TIME - 1_000,
    })
    const v2WrongSecret = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x20, 55),
      seed: 55,
      proofVersion: 2,
      tokenSecretOverride: 'different-token-secret-that-does-not-match-worker-000',
    })
    const v2StaleEpoch = await seedSession({
      accountId: committedId,
      sessionId: syntheticId(0x20, 56),
      seed: 56,
      proofVersion: 2,
      keyEpoch: 1,
      tokenKeyEpoch: 0,
    })

    const samplePut = SYNTHETIC_CONTINUITY_PROBE_FIXTURE.requests.put

    // Missing Authorization -> 401 with WWW-Authenticate.
    const noAuth = await postProbe(CONTINUITY_PROBE_PATHS.put, samplePut)
    expect(noAuth.status).toBe(401)
    expect(noAuth.body).toEqual({
      ok: false,
      error: 'unauthorized',
      code: 'unauthorized',
    })
    expect(noAuth.headers.get('www-authenticate')).toBe(
      'Bearer error="invalid_token"'
    )
    expect(noAuth.headers.get('cache-control')).toBe('no-store')

    // Wrong secret, revoked, expired session -> 401.
    for (const [label, tok] of [
      ['wrong secret', v2WrongSecret.accessToken],
      ['revoked', v2Revoked.accessToken],
      ['expired session', v2ExpiredSession.accessToken],
      ['malformed', 'not-a-jwt'],
    ] as const) {
      const res = await postProbe(CONTINUITY_PROBE_PATHS.put, samplePut, {
        token: tok,
      })
      expect(res.status, label).toBe(401)
      expect(res.headers.get('www-authenticate'), label).toBe(
        'Bearer error="invalid_token"'
      )
      expect(res.headers.get('cache-control'), label).toBe('no-store')
    }

    // Pre-rekey token -> 401 with reason: key_changed.
    const staleEpochRes = await postProbe(CONTINUITY_PROBE_PATHS.put, samplePut, {
      token: v2StaleEpoch.accessToken,
    })
    expect(staleEpochRes.status).toBe(401)
    expect(staleEpochRes.body).toEqual({
      ok: false,
      error: 'unauthorized',
      code: 'unauthorized',
      reason: 'key_changed',
    })

    // Committed v2 account with obsolete v1 session -> 426 upgrade_required (no Retry-After).
    for (const path of Object.values(CONTINUITY_PROBE_PATHS)) {
      const res = await postProbe(path, samplePut, {
        token: v1Committed.accessToken,
      })
      expect(res.status, `v1 committed ${path}`).toBe(426)
      expect(res.body).toEqual({
        ok: false,
        error: 'upgrade_required',
        code: 'upgrade_required',
      })
      expect(res.headers.get('retry-after')).toBeNull()
      expect(res.headers.get('cache-control')).toBe('no-store')
    }

    // Future minimum_version=3 with v2 session -> 426 upgrade_required.
    const futureRes = await postProbe(CONTINUITY_PROBE_PATHS.get, samplePut, {
      token: v2Future.accessToken,
    })
    expect(futureRes.status).toBe(426)
    expect(futureRes.body).toEqual({
      ok: false,
      error: 'upgrade_required',
      code: 'upgrade_required',
    })

    // Uncommitted account with v1 session -> 401 unauthorized (NEVER sticky 426).
    const uncomRes = await postProbe(CONTINUITY_PROBE_PATHS.put, samplePut, {
      token: v1Uncommitted.accessToken,
    })
    expect(uncomRes.status).toBe(401)
    expect(uncomRes.body).toEqual({
      ok: false,
      error: 'unauthorized',
      code: 'unauthorized',
    })
    expect(uncomRes.headers.get('www-authenticate')).toBe(
      'Bearer error="invalid_token"'
    )
  })
})

describe('strict bounds, Content-Length-less streaming, and canonical codec validation', () => {
  it('enforces 8 KiB JSON limit with and without Content-Length, blob 1..4096 bytes, canonical tokens, and rejects extra fields', async () => {
    const accountId = syntheticId(0x10, 60)
    const minAccountId = syntheticId(0x10, 61)
    seedAccount({ accountId, seed: 60 })
    seedAccount({ accountId: minAccountId, seed: 61 })
    const s1 = await seedSession({ accountId, sessionId: syntheticId(0x20, 60), seed: 60 })
    const s2 = await seedSession({ accountId, sessionId: syntheticId(0x20, 61), seed: 61 })
    const m1 = await seedSession({ accountId: minAccountId, sessionId: syntheticId(0x20, 62), seed: 62 })
    const m2 = await seedSession({ accountId: minAccountId, sessionId: syntheticId(0x20, 63), seed: 63 })
    await setupActiveCohort([{ accountId }, { accountId: minAccountId }])
    const attempt = await stageAttempt(accountId)

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }

    // Missing or non-JSON Content-Type -> 400.
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: encodeBase64Url(syntheticBlob(1)) },
          { token: s1.accessToken, headers: { 'content-type': 'text/plain' } }
        )
      ).status
    ).toBe(400)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: encodeBase64Url(syntheticBlob(1)) },
          { token: s1.accessToken, headers: { 'content-type': null } }
        )
      ).status
    ).toBe(400)

    // Declared Content-Length > 8 KiB -> 413 too_large; invalid Content-Length -> 400.
    for (const declared of [
      String(CONTINUITY_PROBE_LIMITS.maxRequestJsonBytes + 1),
      '1000000000000',
      '9007199254740992',
    ]) {
      const response = await postProbe(
        CONTINUITY_PROBE_PATHS.put,
        { ...binding, blob: encodeBase64Url(syntheticBlob(1)) },
        { token: s1.accessToken, headers: { 'content-length': declared } }
      )
      expect(response.status).toBe(413)
    }
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: encodeBase64Url(syntheticBlob(1)) },
          { token: s1.accessToken, headers: { 'content-length': '-1' } }
        )
      ).status
    ).toBe(400)

    // Streamed JSON > 8 KiB WITHOUT Content-Length -> 413 too_large.
    const oversizedPayload = new TextEncoder().encode(
      JSON.stringify({
        ...binding,
        blob: 'A'.repeat(CONTINUITY_PROBE_LIMITS.maxRequestJsonBytes + 100),
      })
    )
    const streamedOversized = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      undefined,
      {
        token: s1.accessToken,
        headers: { 'content-length': null },
        rawBody: streamChunks([
          oversizedPayload.subarray(0, 4096),
          oversizedPayload.subarray(4096),
        ]),
      }
    )
    expect(streamedOversized.status).toBe(413)
    expect(streamedOversized.body).toEqual({
      ok: false,
      error: 'too_large',
      code: 'too_large',
    })

    // Malformed JSON -> 400 with redacted error (no SyntaxError message leaked).
    const malformedJson = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      undefined,
      {
        token: s1.accessToken,
        rawBody: '{"migrationVersion":2, "secretLeak":',
      }
    )
    expect(malformedJson.status).toBe(400)
    expect(malformedJson.body).toEqual({
      ok: false,
      error: 'bad_request',
      code: 'bad_request',
    })
    expect(malformedJson.rawText).not.toContain('secretLeak')

    // Caller identity, time, paths, flags, or extra fields -> 400.
    for (const extra of [
      { accountId },
      { sessionId: s1.sessionId },
      { now: BASE_TIME },
      { ts: BASE_TIME },
      { path: '/backup/slot-1' },
      { slotId: 'slot-1' },
      { verified: true },
      { bypassPause: true },
      { objectGeneration: 1 },
    ]) {
      const res = await postProbe(
        CONTINUITY_PROBE_PATHS.put,
        { ...binding, blob: encodeBase64Url(syntheticBlob(8)), ...extra },
        { token: s1.accessToken }
      )
      expect(res.status, JSON.stringify(extra)).toBe(400)
    }

    // Unsupported migrationVersion -> 400.
    for (const mv of [1, 3, 0, '2', null]) {
      const res = await postProbe(
        CONTINUITY_PROBE_PATHS.put,
        { ...binding, migrationVersion: mv, blob: encodeBase64Url(syntheticBlob(8)) },
        { token: s1.accessToken }
      )
      expect(res.status, `mv=${String(mv)}`).toBe(400)
    }

    // Non-canonical or wrong-byte-length attemptId / challenge / probeObjectToken -> 400.
    const short12 = encodeBase64Url(syntheticBlob(12, 1)) // 16 chars (passes generic minChars, fails exact 16 bytes)
    const long24 = encodeBase64Url(syntheticBlob(24, 2)) // 32 chars (fails exact 16 bytes for attemptId/token)
    const short18 = encodeBase64Url(syntheticBlob(18, 3)) // 24 chars (passes generic minChars, fails exact 24 bytes for challenge)
    // Non-canonical trailing bit on 22-char base64url (low 4 bits of char 22 must be 0):
    const nonCanonical22 = `${attempt.attemptId.slice(0, 21)}B`
    for (const badBinding of [
      { ...binding, attemptId: short12 },
      { ...binding, attemptId: long24 },
      { ...binding, attemptId: nonCanonical22 },
      { ...binding, challenge: short18 },
      { ...binding, challenge: `${attempt.challenge}=` },
      { ...binding, probeObjectToken: short12 },
      { ...binding, probeObjectToken: long24 },
      { ...binding, probeObjectToken: nonCanonical22 },
    ]) {
      const res = await postProbe(
        CONTINUITY_PROBE_PATHS.get,
        badBinding,
        { token: s1.accessToken }
      )
      expect(res.status).toBe(400)
    }

    // Blob bounds: 0 bytes -> 400; 4097 bytes -> 413 too_large; non-canonical -> 400.
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: '' },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(400)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: encodeBase64Url(syntheticBlob(4097, 7)) },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(413)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: 'AA==' },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(400)

    // Invalid objectGeneration on GET / DELETE -> 400.
    for (const badGen of [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        (
          await postProbe(
            CONTINUITY_PROBE_PATHS.get,
            { ...binding, objectGeneration: badGen },
            { token: s2.accessToken }
          )
        ).status
      ).toBe(400)
      expect(
        (
          await postProbe(
            CONTINUITY_PROBE_PATHS.delete,
            { ...binding, objectGeneration: badGen },
            { token: s1.accessToken }
          )
        ).status
      ).toBe(400)
    }

    // Max 4096-byte blob streamed WITHOUT Content-Length and with charset parameter -> 200!
    const maxBlobBytes = syntheticBlob(CONTINUITY_PROBE_LIMITS.maxBlobBytes, 9)
    const maxBlob = encodeBase64Url(maxBlobBytes)
    const maxPayloadBytes = new TextEncoder().encode(
      JSON.stringify({ ...binding, blob: maxBlob })
    )
    expect(maxPayloadBytes.byteLength).toBeLessThanOrEqual(
      CONTINUITY_PROBE_LIMITS.maxRequestJsonBytes
    )
    const maxPutRes = await postProbe(CONTINUITY_PROBE_PATHS.put, undefined, {
      token: s1.accessToken,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': null,
      },
      rawBody: streamChunks([
        maxPayloadBytes.subarray(0, 2000),
        maxPayloadBytes.subarray(2000),
      ]),
    })
    expect(maxPutRes.status).toBe(200)
    expect(maxPutRes.body).toEqual({ ok: true, objectGeneration: 1 })

    const maxGetRes = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(maxGetRes.status).toBe(200)
    const parsedMax = parseContinuityProbeGetResponse(maxGetRes.body)
    expect(parsedMax.ok && parsedMax.present).toBe(true)
    if (parsedMax.ok && parsedMax.present) {
      expect(parsedMax.blobBytes).toEqual(maxBlobBytes)
    }

    // Min 1-byte blob on a second account also round-trips cleanly.
    const minAttempt = await stageAttempt(minAccountId)
    const oneByte = syntheticBlob(1, 5)
    const minPut = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      {
        migrationVersion: V2,
        attemptId: minAttempt.attemptId,
        challenge: minAttempt.challenge,
        probeObjectToken: minAttempt.probeObjectToken,
        blob: encodeBase64Url(oneByte),
      },
      { token: m1.accessToken }
    )
    expect(minPut.status).toBe(200)
    const minGet = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      {
        migrationVersion: V2,
        attemptId: minAttempt.attemptId,
        challenge: minAttempt.challenge,
        probeObjectToken: minAttempt.probeObjectToken,
        objectGeneration: 1,
      },
      { token: m2.accessToken }
    )
    expect(minGet.status).toBe(200)
    const parsedMin = parseContinuityProbeGetResponse(minGet.body)
    expect(parsedMin.ok && parsedMin.present).toBe(true)
    if (parsedMin.ok && parsedMin.present) {
      expect(parsedMin.blobBytes).toEqual(oneByte)
    }
  })
})

describe('replay, conflicts, missing receipts, crash cleanup, and races', () => {
  it('handles idempotent PUT replay, conflicting PUTs, post-delete resurrection, missing receipts, and binding mismatches', async () => {
    const accountId = syntheticId(0x10, 70)
    const otherAccountId = syntheticId(0x10, 71)
    seedAccount({ accountId, seed: 70 })
    seedAccount({ accountId: otherAccountId, seed: 71 })
    const s1 = await seedSession({ accountId, sessionId: syntheticId(0x20, 70), seed: 70 })
    const s2 = await seedSession({ accountId, sessionId: syntheticId(0x20, 71), seed: 71 })
    const otherSession = await seedSession({
      accountId: otherAccountId,
      sessionId: syntheticId(0x20, 72),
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

    // Missing receipt: generation-bound GET and DELETE before any PUT -> 409 conflict, zero rows created.
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...binding, objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).status
    ).toBe(409)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.delete,
          { ...binding, objectGeneration: 1 },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(409)
    expect(readProbeRow(attempt.attemptId)).toBeUndefined()

    // Cross-account isolation -> 404 not_found.
    const crossAcct = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
      { token: otherSession.accessToken }
    )
    expect(crossAcct.status).toBe(404)

    // Wrong challenge / wrong probeObjectToken -> identical redacted 403 forbidden.
    const wrongChallenge = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      {
        ...binding,
        challenge: encodeBase64Url(syntheticBlob(24, 99)),
        blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob,
      },
      { token: s1.accessToken }
    )
    const wrongToken = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      {
        ...binding,
        probeObjectToken: encodeBase64Url(syntheticBlob(16, 98)),
        blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob,
      },
      { token: s1.accessToken }
    )
    expect(wrongChallenge.status).toBe(403)
    expect(wrongToken.status).toBe(403)
    expect(wrongChallenge.body).toEqual(wrongToken.body)

    // First PUT succeeds.
    const blobA = encodeBase64Url(syntheticBlob(64, 70))
    const put1 = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: blobA },
      { token: s1.accessToken }
    )
    expect(put1.status).toBe(200)
    expect(put1.body).toEqual({ ok: true, objectGeneration: 1 })
    const internalGen = readProbeRow(attempt.attemptId)!.object_generation

    // Idempotent PUT replay from same session with identical blob -> 200 same generation.
    const putReplay = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: blobA },
      { token: s1.accessToken }
    )
    expect(putReplay.status).toBe(200)
    expect(putReplay.body).toEqual({ ok: true, objectGeneration: 1 })
    expect(readProbeRow(attempt.attemptId)!.object_generation).toBe(internalGen)

    // Different blob from same session -> 409 probe_conflict.
    const putDiffBlob = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: encodeBase64Url(syntheticBlob(64, 71)) },
      { token: s1.accessToken }
    )
    expect(putDiffBlob.status).toBe(409)
    expect(putDiffBlob.body).toEqual({
      ok: false,
      error: 'probe_conflict',
      code: 'probe_conflict',
    })

    // Same blob from different session -> 409 probe_conflict.
    const putDiffSession = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: blobA },
      { token: s2.accessToken }
    )
    expect(putDiffSession.status).toBe(409)
    expect(putDiffSession.body).toEqual({
      ok: false,
      error: 'probe_conflict',
      code: 'probe_conflict',
    })

    // Delete, then verify idempotent DELETE replay, racing verification GET, and resurrection refusal.
    const del1 = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      { ...binding, objectGeneration: 1 },
      { token: s1.accessToken }
    )
    expect(del1.status).toBe(200)
    const deletedAtFirst = readProbeRow(attempt.attemptId)!.deleted_at

    // Racing verification GET by s2 (neither writer nor deleter) returns absent
    // WITHOUT recording post_delete_absence_confirmed_at.
    const racingGet = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(racingGet.status).toBe(200)
    expect(racingGet.body).toEqual({ ok: true, absent: true })
    expect(readProbeRow(attempt.attemptId)!.post_delete_absence_confirmed_at).toBeNull()

    // Idempotent DELETE replay preserves original delete timestamp.
    vi.setSystemTime(BASE_TIME + 5_000)
    const delReplay = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      { ...binding, objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(delReplay.status).toBe(200)
    expect(delReplay.body).toEqual({ ok: true, absent: true })
    expect(readProbeRow(attempt.attemptId)!.deleted_at).toBe(deletedAtFirst)

    // PUT after DELETE (resurrection) -> 410 probe_already_deleted.
    const resurrect = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      { ...binding, blob: blobA },
      { token: s1.accessToken }
    )
    expect(resurrect.status).toBe(410)
    expect(resurrect.body).toEqual({
      ok: false,
      error: 'probe_already_deleted',
      code: 'probe_already_deleted',
    })
  })

  it('supports generationless crash cleanup for both existing orphans and missing rows without faking receipts', async () => {
    const accountA = syntheticId(0x10, 80)
    const accountB = syntheticId(0x10, 81)
    seedAccount({ accountId: accountA, seed: 80 })
    seedAccount({ accountId: accountB, seed: 81 })
    const aWrite = await seedSession({ accountId: accountA, sessionId: syntheticId(0x20, 80), seed: 80 })
    const aCrash = await seedSession({ accountId: accountA, sessionId: syntheticId(0x20, 81), seed: 81 })
    const bCrash = await seedSession({ accountId: accountB, sessionId: syntheticId(0x20, 82), seed: 82 })
    await setupActiveCohort([{ accountId: accountA }, { accountId: accountB }])

    // Scenario 1: Crash after PUT (lost response) -> fresh live v2 session cleans up without generation.
    const attemptA = await stageAttempt(accountA)
    const bindingA = {
      migrationVersion: V2,
      attemptId: attemptA.attemptId,
      challenge: attemptA.challenge,
      probeObjectToken: attemptA.probeObjectToken,
    }
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...bindingA, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
          { token: aWrite.accessToken }
        )
      ).status
    ).toBe(200)

    const delOrphan = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      bindingA,
      { token: aCrash.accessToken }
    )
    expect(delOrphan.status).toBe(200)
    expect(delOrphan.body).toEqual({ ok: true, absent: true })

    const checkAbsence = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      bindingA,
      { token: aCrash.accessToken }
    )
    expect(checkAbsence.status).toBe(200)
    expect(checkAbsence.body).toEqual({ ok: true, absent: true })

    const receiptA = await readContinuityProbeReceipt(
      env,
      {
        accountId: aCrash.accountId,
        sessionId: aCrash.sessionId,
        platform: aCrash.platform,
        keyEpoch: aCrash.keyEpoch,
        proofVersion: 2,
      },
      { ...bindingA, now: Date.now() }
    )
    expect(receiptA.ok).toBe(true)
    if (receiptA.ok) {
      expect(receiptA.receipt?.deletedObserved).toBe(true)
      expect(receiptA.receipt?.postDeleteAbsenceConfirmed).toBe(true)
      expect(receiptA.receipt?.distinctSessionReadObserved).toBe(false)
    }

    // Scenario 2: Crash before PUT (missing row) -> generationless DELETE & GET report absent
    // WITHOUT inserting any probe row or recording any delete/verification receipt.
    const attemptB = await stageAttempt(accountB)
    const bindingB = {
      migrationVersion: V2,
      attemptId: attemptB.attemptId,
      challenge: attemptB.challenge,
      probeObjectToken: attemptB.probeObjectToken,
    }
    const delMissing = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      bindingB,
      { token: bCrash.accessToken }
    )
    expect(delMissing.status).toBe(200)
    expect(delMissing.body).toEqual({ ok: true, absent: true })

    const getMissing = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      bindingB,
      { token: bCrash.accessToken }
    )
    expect(getMissing.status).toBe(200)
    expect(getMissing.body).toEqual({ ok: true, absent: true })

    expect(readProbeRow(attemptB.attemptId)).toBeUndefined()
    expect(readAttemptRow(attemptB.attemptId)).toMatchObject({
      status: 'started',
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
      client_result_status: 'pending',
    })
  })

  it('rejects permission/epoch/committed-generation races, stale/timed-out/terminal attempts, and expired probes', async () => {
    const accountId = syntheticId(0x10, 90)
    seedAccount({ accountId, seed: 90, keyEpoch: 1, proofGeneration: 1 })
    const s1 = await seedSession({ accountId, sessionId: syntheticId(0x20, 90), seed: 90, keyEpoch: 1 })
    const s2 = await seedSession({ accountId, sessionId: syntheticId(0x20, 91), seed: 91, keyEpoch: 1 })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId, { targetKeyEpoch: 1 })

    const binding = {
      migrationVersion: V2,
      attemptId: attempt.attemptId,
      challenge: attempt.challenge,
      probeObjectToken: attempt.probeObjectToken,
    }
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.put,
          { ...binding, blob: SYNTHETIC_CONTINUITY_PROBE_FIXTURE.blob },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(200)

    // Mid-flight race: session s2 is revoked AFTER authenticateAccount + receipt read
    // and BEFORE getContinuityProbe executes its transactional UPDATE.
    let batchCalls = 0
    const racingD1: D1Database = Object.assign(Object.create(d1), {
      batch: async (statements: Parameters<MemoryD1['batch']>[0]) => {
        batchCalls += 1
        // Revoke after the receipt, public generation and store authority reads.
        const result = await d1.batch(statements)
        if (batchCalls === 3) {
          d1.db
            .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
            .run(Date.now(), s2.sessionId)
        }
        return result
      },
    })
    const raceRes = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: s2.accessToken, env: createTestEnv({ ACCOUNTS_DB: racingD1 }) }
    )
    expect(batchCalls).toBe(4)
    expect(raceRes.status).toBe(401)
    expect(raceRes.body).toEqual({
      ok: false,
      error: 'unauthorized',
      code: 'unauthorized',
    })
    expect(readProbeRow(attempt.attemptId)?.read_count).toBe(0)

    // Restore s2 for subsequent checks.
    d1.db
      .prepare('UPDATE account_sessions SET revoked_at = NULL WHERE id = ?')
      .run(s2.sessionId)

    // Committed generation race: account_proofs.generation bumps from 1 -> 2 after PUT.
    d1.db
      .prepare('UPDATE account_proofs SET generation = 2 WHERE account_id = ?')
      .run(accountId)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...binding, objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).status
    ).toBe(409)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.delete,
          { ...binding, objectGeneration: 1 },
          { token: s1.accessToken }
        )
      ).status
    ).toBe(409)
    expect(readProbeRow(attempt.attemptId)?.state).toBe('active')
    d1.db
      .prepare('UPDATE account_proofs SET generation = 1 WHERE account_id = ?')
      .run(accountId)

    // Epoch mismatch: attempt.target_key_epoch != auth.keyEpoch -> 409 conflict.
    d1.db
      .prepare('UPDATE continuity_attempts SET target_key_epoch = 2 WHERE id = ?')
      .run(attempt.attemptId)
    expect(
      (
        await postProbe(
          CONTINUITY_PROBE_PATHS.get,
          { ...binding, objectGeneration: 1 },
          { token: s2.accessToken }
        )
      ).status
    ).toBe(409)
    d1.db
      .prepare('UPDATE continuity_attempts SET target_key_epoch = 1 WHERE id = ?')
      .run(attempt.attemptId)

    // Stale attempt (current_attempt_id points elsewhere) -> 409 stale_attempt.
    d1.db
      .prepare('UPDATE continuity_assignments SET current_attempt_id = ? WHERE account_id = ?')
      .run(syntheticId(0x99, 1), accountId)
    const staleRes = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      binding,
      { token: s1.accessToken }
    )
    expect(staleRes.status).toBe(409)
    expect(staleRes.body).toEqual({
      ok: false,
      error: 'stale_attempt',
      code: 'stale_attempt',
    })
    d1.db
      .prepare('UPDATE continuity_assignments SET current_attempt_id = ? WHERE account_id = ?')
      .run(attempt.attemptId, accountId)

    // Terminal attempt -> 409 attempt_terminal.
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
      .run(attempt.attemptId)
    const termRes = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      binding,
      { token: s1.accessToken }
    )
    expect(termRes.status).toBe(409)
    expect(termRes.body).toEqual({
      ok: false,
      error: 'attempt_terminal',
      code: 'attempt_terminal',
    })
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'started' WHERE id = ?")
      .run(attempt.attemptId)

    // Expired probe swept by cleanupExpiredContinuityProbes while attempt deadline is extended -> 410 gone.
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

    const expiredGet = await postProbe(
      CONTINUITY_PROBE_PATHS.get,
      { ...binding, objectGeneration: 1 },
      { token: s2.accessToken }
    )
    expect(expiredGet.status).toBe(410)
    expect(expiredGet.body).toEqual({
      ok: false,
      error: 'gone',
      code: 'gone',
    })

    // Timed-out attempt -> 410 attempt_timed_out.
    d1.db
      .prepare('UPDATE continuity_attempts SET deadline_at = ? WHERE id = ?')
      .run(BASE_TIME + 1_000, attempt.attemptId)
    const timedOutRes = await postProbe(
      CONTINUITY_PROBE_PATHS.delete,
      binding,
      { token: s1.accessToken }
    )
    expect(timedOutRes.status).toBe(410)
    expect(timedOutRes.body).toEqual({
      ok: false,
      error: 'attempt_timed_out',
      code: 'attempt_timed_out',
    })
  })
})

describe('edge rate limiting and error / Sentry redaction', () => {
  it('enforces edge rate limits with 429 Retry-After: 60 and Cache-Control: no-store', async () => {
    const accountId = syntheticId(0x10, 100)
    seedAccount({ accountId, seed: 100 })
    const s1 = await seedSession({ accountId, sessionId: syntheticId(0x20, 100), seed: 100 })
    for (const path of Object.values(CONTINUITY_PROBE_PATHS)) {
      const put = path === CONTINUITY_PROBE_PATHS.put
      limiterState.putRemaining = put ? 0 : 1
      limiterState.readRemaining = put ? 1 : 0
      const res = await postProbe(
        path,
        SYNTHETIC_CONTINUITY_PROBE_FIXTURE.requests.getCleanupCheck,
        { token: s1.accessToken }
      )
      expect(res.status, path).toBe(429)
      expect(res.body).toEqual({
        ok: false,
        error: 'rate_limited',
        code: 'rate_limited',
        retryAfter: 60,
      })
      expect(res.headers.get('retry-after')).toBe('60')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('redacts D1 query errors across HTTP responses, logs, and Sentry events', async () => {
    const accountId = syntheticId(0x10, 110)
    seedAccount({ accountId, seed: 110 })
    const s1 = await seedSession({ accountId, sessionId: syntheticId(0x20, 110), seed: 110 })
    await setupActiveCohort([{ accountId }])
    const attempt = await stageAttempt(accountId)

    const blob = encodeBase64Url(syntheticBlob(48, 110))
    const failingD1 = failQueries(
      d1,
      /continuity_probes/i,
      `D1_ERROR: synthetic failure account=${accountId} session=${s1.sessionId} attempt=${attempt.attemptId} challenge=${attempt.challenge} token=${attempt.probeObjectToken} blob=${blob}`
    )

    const res = await postProbe(
      CONTINUITY_PROBE_PATHS.put,
      {
        migrationVersion: V2,
        attemptId: attempt.attemptId,
        challenge: attempt.challenge,
        probeObjectToken: attempt.probeObjectToken,
        blob,
      },
      { token: s1.accessToken }
    )
    expect(failingD1).toHaveBeenCalledWith(expect.stringMatching(/continuity_probes/i))
    failingD1.mockRestore()
    expect(res.status).toBe(500)
    expect(res.body).toEqual({
      ok: false,
      error: 'internal',
      code: 'internal',
    })
    expect(res.headers.get('cache-control')).toBe('no-store')

    const sentryEvents = await recorder.events()
    expect(sentryEvents.flatMap((event) => event.exception?.values ?? [])).toContainEqual(
      expect.objectContaining({
        type: 'DatabaseError',
        value: 'database query failed: continuity/probeStore/put',
      })
    )
    const serializedOutputs = JSON.stringify({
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
      blob,
    ]) {
      expect(serializedOutputs).not.toContain(secret)
    }
  })
})
