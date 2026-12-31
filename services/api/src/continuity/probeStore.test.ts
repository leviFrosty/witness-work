import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { URL, fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountAuth } from '../accounts/auth'
import { bytesToBase64Url } from '../crypto'
import { failQueries, makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import { recordSentryEvents, type SentryRecorder } from '../test/sentry'
import {
  addDraftCohortMembers,
  beginRecoveryVerificationAttempt,
  cleanupExpiredContinuityProbes,
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_PROBE_MAX_BYTES,
  continuityDb,
  createDraftCohort,
  deleteContinuityProbe,
  expandRolloutToCohort,
  freezeCohort,
  freezeMigrationPopulation,
  getContinuityProbe,
  pauseRollout,
  putContinuityProbe,
  readContinuityProbeReceipt,
  recordConfirmedIncident,
  stageMigrationStart,
  type ContinuityEnv,
  type StageMigrationStartResult,
} from './index'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const V2 = CONTINUITY_MIGRATION_VERSION

let d1: MemoryD1 & D1Database
let env: ContinuityEnv
let recorder: SentryRecorder
let consoleErrors: string[]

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

const syntheticCiphertext = (length: number, seed = 1): Uint8Array => {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 31 + i * 17 + 0x5c) & 0xff
  }
  return bytes
}

const seedAccountWithProof = (params: {
  accountId: string
  seed: number
  keyEpoch?: number
  commitProof?: boolean
  proofGeneration?: number
  proofKeyEpoch?: number
  minimumVersion?: number
}) => {
  const keyEpoch = params.keyEpoch ?? 1
  d1.db
    .prepare(
      `INSERT INTO accounts (id, account_pub, status, created_at, key_epoch, created_via)
       VALUES (?, ?, 'active', ?, ?, 'app')`
    )
    .run(params.accountId, syntheticPubKey(params.seed), BASE_TIME, keyEpoch)

  if (params.commitProof !== false) {
    // Backdate guard past the 1020s commit-window trigger in migration 0012.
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

const seedSession = (params: {
  accountId: string
  sessionId: string
  seed: number
  platform?: 'ios' | 'android' | 'web' | 'dev'
  proofVersion?: 1 | 2
  keyEpoch?: number
  revokedAt?: number | null
  expiresAt?: number
}): AccountAuth => {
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

  return {
    accountId: params.accountId,
    sessionId: params.sessionId,
    platform,
    keyEpoch,
    ...(proofVersion === 2 ? { proofVersion: 2 as const } : {}),
  }
}

type StagedAttempt = Extract<StageMigrationStartResult, { ok: true }>

const setupActiveCohortWithAccounts = async (
  accountsToAdd: {
    accountId: string
    isCanary?: boolean
    priorData?: boolean
  }[],
  options: { cohortId?: string; now?: number } = {}
): Promise<string> => {
  const db = continuityDb(d1)
  const cohortId = options.cohortId ?? 'stage-1'
  const now = options.now ?? BASE_TIME

  const existingRollout = d1.db
    .prepare('SELECT id FROM continuity_rollout_state WHERE id = 1')
    .get()
  if (!existingRollout) {
    const pop = await freezeMigrationPopulation(db, {
      eligibleWithDataPopulation: 50,
      eligibleNoDataPopulation: 10,
      confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
      now,
    })
    if (!pop.ok) throw new Error(`freeze population failed: ${pop.code}`)
  }

  const created = await createDraftCohort(db, {
    cohortId,
    plannedMemberCount: Math.max(10, accountsToAdd.length),
    now,
  })
  if (!created.ok) throw new Error(`create cohort failed: ${created.code}`)
  const added = await addDraftCohortMembers(db, {
    cohortId,
    members: accountsToAdd.map((entry) => ({
      accountId: entry.accountId,
      priorData: entry.priorData ?? true,
      isCanary: entry.isCanary ?? true,
      platform: 'ios',
      appBuild: '1.61.0+1',
    })),
    now,
  })
  if (!added.ok) throw new Error(`add members failed: ${added.code}`)
  const frozen = await freezeCohort(db, { cohortId, now })
  if (!frozen.ok) throw new Error(`freeze cohort failed: ${frozen.code}`)
  const expanded = await expandRolloutToCohort(db, {
    cohortId,
    expectedStateVersion: 1,
    confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
    now,
  })
  if (!expanded.ok) throw new Error(`expand failed: ${expanded.code}`)
  return cohortId
}

const stageAttemptForAccount = async (params: {
  accountId: string
  keyEpoch?: number
  idempotencyKey?: string
  attemptTimeoutMs?: number
  now?: number
}): Promise<StagedAttempt> => {
  const now = params.now ?? BASE_TIME
  const staged = await stageMigrationStart(env, {
    migrationVersion: V2,
    accountId: params.accountId,
    idempotencyKey: params.idempotencyKey ?? `start-${params.accountId}`,
    deviceMode: 'clean_device_restore',
    targetKeyEpoch: params.keyEpoch ?? 1,
    attemptTimeoutMs: params.attemptTimeoutMs,
    now: now + 10,
  })
  if (!staged.ok) throw new Error(`stage start failed: ${staged.code}`)
  return staged
}

const setupActiveAttempt = async (params: {
  accountId: string
  cohortId?: string
  keyEpoch?: number
  idempotencyKey?: string
  attemptTimeoutMs?: number
  isCanary?: boolean
  now?: number
}): Promise<StagedAttempt> => {
  const cohortId = params.cohortId ?? 'stage-1'
  const existingCohort = d1.db
    .prepare('SELECT cohort_id FROM continuity_cohorts WHERE cohort_id = ?')
    .get(cohortId)
  if (!existingCohort) {
    await setupActiveCohortWithAccounts(
      [{ accountId: params.accountId, isCanary: params.isCanary }],
      { cohortId, now: params.now }
    )
  }
  return stageAttemptForAccount(params)
}

const bindingOf = (attempt: {
  attemptId: string
  challenge: string
  probeObjectToken: string
}) => ({
  migrationVersion: V2,
  attemptId: attempt.attemptId,
  challenge: attempt.challenge,
  probeObjectToken: attempt.probeObjectToken,
})

beforeEach(() => {
  d1 = makeMemoryD1()
  env = { ACCOUNTS_DB: d1 }
  recorder = recordSentryEvents()
  consoleErrors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args.map(String).join(' '))
  })
})

afterEach(() => {
  recorder.stop()
  vi.restoreAllMocks()
})

describe('continuity probeStore (disabled internal D1 storage)', () => {
  it('completes full PUT -> distinct-session GET -> DELETE -> original-session post-delete GET without marking verification passed or touching user tables', async () => {
    const acct = syntheticId(0x10, 1)
    seedAccountWithProof({ accountId: acct, seed: 1, keyEpoch: 1, proofGeneration: 3 })
    const writeAuth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 1),
      seed: 1,
      keyEpoch: 1,
    })
    const readAuth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 2),
      seed: 2,
      keyEpoch: 1,
    })
    const attempt = await setupActiveAttempt({ accountId: acct, keyEpoch: 1 })
    const blob = syntheticCiphertext(280, 7)

    // 1. PUT from write session S1
    const putRes = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob,
      now: BASE_TIME + 100,
    })
    expect(putRes).toEqual({
      ok: true,
      deduplicated: false,
      objectGeneration: 1,
      receipt: {
        objectGeneration: 1,
        state: 'active',
        keyEpoch: 1,
        committedGeneration: 3,
        writtenAt: BASE_TIME + 100,
        distinctSessionReadObserved: false,
        readAt: null,
        deletedObserved: false,
        deletedAt: null,
        postDeleteAbsenceConfirmed: false,
        postDeleteAbsenceConfirmedAt: null,
        expiresAt: attempt.deadlineAt,
        expiredAt: null,
      },
    })

    // Caller mutation of input buffer must not affect stored bytes.
    const originalCopy = new Uint8Array(blob)
    blob.fill(0)

    // 2. GET from distinct live v2 session S2 with exact objectGeneration
    const getRes = await getContinuityProbe(env, readAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 200,
    })
    expect(getRes.ok).toBe(true)
    if (!getRes.ok || !getRes.found) throw new Error('expected active probe')
    expect(getRes.objectGeneration).toBe(1)
    expect(getRes.blob).toEqual(originalCopy)
    expect(getRes.receipt).toMatchObject({
      objectGeneration: 1,
      state: 'active',
      committedGeneration: 3,
      writtenAt: BASE_TIME + 100,
      distinctSessionReadObserved: true,
      readAt: BASE_TIME + 200,
      deletedObserved: false,
      deletedAt: null,
      postDeleteAbsenceConfirmed: false,
      postDeleteAbsenceConfirmedAt: null,
    })

    // 3. DELETE from original write session S1
    const delRes = await deleteContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 300,
    })
    expect(delRes).toEqual({
      ok: true,
      deleted: true,
      deduplicated: false,
      objectGeneration: 1,
      receipt: {
        objectGeneration: 1,
        state: 'deleted',
        keyEpoch: 1,
        committedGeneration: 3,
        writtenAt: BASE_TIME + 100,
        distinctSessionReadObserved: true,
        readAt: BASE_TIME + 200,
        deletedObserved: true,
        deletedAt: BASE_TIME + 300,
        postDeleteAbsenceConfirmed: false,
        postDeleteAbsenceConfirmedAt: null,
        expiresAt: attempt.deadlineAt,
        expiredAt: null,
      },
    })

    // Ciphertext and size must be wiped in D1 immediately on delete.
    const rawProbe = d1.db
      .prepare('SELECT blob_b64, blob_size, state FROM continuity_probes WHERE attempt_id = ?')
      .get(attempt.attemptId) as { blob_b64: string | null; blob_size: number | null; state: string }
    expect(rawProbe).toEqual({ blob_b64: null, blob_size: null, state: 'deleted' })

    // 4. Final post-delete GET via original write session confirms absence
    const postDeleteGet = await getContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 400,
    })
    expect(postDeleteGet).toEqual({
      ok: true,
      found: false,
      absenceConfirmed: true,
      objectGeneration: 1,
      receipt: {
        objectGeneration: 1,
        state: 'deleted',
        keyEpoch: 1,
        committedGeneration: 3,
        writtenAt: BASE_TIME + 100,
        distinctSessionReadObserved: true,
        readAt: BASE_TIME + 200,
        deletedObserved: true,
        deletedAt: BASE_TIME + 300,
        postDeleteAbsenceConfirmed: true,
        postDeleteAbsenceConfirmedAt: BASE_TIME + 400,
        expiresAt: attempt.deadlineAt,
        expiredAt: null,
      },
    })

    // 5. Probe store NEVER mutates continuity_attempts verification status or infers plaintext match.
    const attemptRow = d1.db
      .prepare(
        `SELECT status, probe_generation, probe_write_status, probe_read_status, probe_delete_status, probe_completed_at
         FROM continuity_attempts WHERE id = ?`
      )
      .get(attempt.attemptId)
    expect(attemptRow).toEqual({
      status: 'started',
      probe_generation: null,
      probe_write_status: 'pending',
      probe_read_status: 'pending',
      probe_delete_status: 'pending',
      probe_completed_at: null,
    })

    // 6. Receipt reader exposes objective receipts without leaking identifiers/ciphertext.
    if (!postDeleteGet.ok) {
      throw new Error(`unexpected post-delete GET error: ${postDeleteGet.code}`)
    }
    const receiptRes = await readContinuityProbeReceipt(env, writeAuth, {
      ...bindingOf(attempt),
      now: BASE_TIME + 450,
    })
    expect(receiptRes).toEqual({ ok: true, receipt: postDeleteGet.receipt })
    const serialized = JSON.stringify(receiptRes)
    expect(serialized).not.toContain(acct)
    expect(serialized).not.toContain(writeAuth.sessionId)
    expect(serialized).not.toContain(readAuth.sessionId)
    expect(serialized).not.toContain(attempt.attemptId)
    expect(serialized).not.toContain(attempt.challenge)
    expect(serialized).not.toContain(attempt.probeObjectToken)
    expect(serialized).not.toContain(bytesToBase64Url(originalCopy))
  })

  it('enforces byte length boundaries (1..4096), sliced Uint8Array views, and safe positive objectGeneration', async () => {
    const acct = syntheticId(0x10, 2)
    const acct2 = syntheticId(0x10, 3)
    seedAccountWithProof({ accountId: acct, seed: 2 })
    seedAccountWithProof({ accountId: acct2, seed: 3 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 11), seed: 11 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 12), seed: 12 })
    const w2 = seedSession({ accountId: acct2, sessionId: syntheticId(0x20, 13), seed: 13 })
    const r2 = seedSession({ accountId: acct2, sessionId: syntheticId(0x20, 14), seed: 14 })
    await setupActiveCohortWithAccounts([{ accountId: acct }, { accountId: acct2 }])
    const attempt = await stageAttemptForAccount({ accountId: acct })
    const attempt2 = await stageAttemptForAccount({ accountId: acct2 })

    // Invalid inputs rejected fail-closed
    expect(
      await putContinuityProbe({ ACCOUNTS_DB: undefined }, writeAuth, {
        ...bindingOf(attempt),
        blob: new Uint8Array([1]),
      })
    ).toEqual({ ok: false, code: 'db_unavailable' })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        migrationVersion: 1 as unknown as 2,
        blob: new Uint8Array([1]),
      })
    ).toEqual({ ok: false, code: 'unsupported_migration_version' })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: new Uint8Array(0),
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'invalid_input' })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: new Uint8Array(CONTINUITY_PROBE_MAX_BYTES + 1),
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'blob_too_large' })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: 'not-bytes' as unknown as Uint8Array,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'invalid_input' })

    // Non-positive / unsafe objectGeneration values refused on GET and DELETE
    for (const badGen of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        await getContinuityProbe(env, readAuth, {
          ...bindingOf(attempt),
          objectGeneration: badGen,
          now: BASE_TIME + 100,
        })
      ).toEqual({ ok: false, code: 'invalid_input' })
      expect(
        await deleteContinuityProbe(env, writeAuth, {
          ...bindingOf(attempt),
          objectGeneration: badGen,
          now: BASE_TIME + 100,
        })
      ).toEqual({ ok: false, code: 'invalid_input' })
    }

    // 4096-byte sliced Uint8Array view (non-zero byteOffset) roundtrips identically
    const backing = new Uint8Array(CONTINUITY_PROBE_MAX_BYTES + 32)
    backing.fill(0xee)
    const slice = backing.subarray(16, 16 + CONTINUITY_PROBE_MAX_BYTES)
    slice.set(syntheticCiphertext(CONTINUITY_PROBE_MAX_BYTES, 99))
    const putMax = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob: slice,
      now: BASE_TIME + 100,
    })
    expect(putMax).toMatchObject({ ok: true, objectGeneration: 1 })
    const getMax = await getContinuityProbe(env, readAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 110,
    })
    expect(getMax.ok && getMax.found).toBe(true)
    if (getMax.ok && getMax.found) {
      expect(getMax.blob.byteLength).toBe(CONTINUITY_PROBE_MAX_BYTES)
      expect(getMax.blob).toEqual(slice)
    }

    // 1-byte minimum blob on a second account
    const putMin = await putContinuityProbe(env, w2, {
      ...bindingOf(attempt2),
      blob: new Uint8Array([0xa5]),
      now: BASE_TIME + 120,
    })
    expect(putMin).toMatchObject({ ok: true, objectGeneration: 2 })
    const getMin = await getContinuityProbe(env, r2, {
      ...bindingOf(attempt2),
      objectGeneration: 2,
      now: BASE_TIME + 130,
    })
    expect(getMin.ok && getMin.found && getMin.blob).toEqual(new Uint8Array([0xa5]))
  })

  it('enforces one immutable probe per attempt: idempotent identical PUT retry, refuses different data, refuses cross-session PUT, refuses resurrection after delete', async () => {
    const acct = syntheticId(0x10, 4)
    seedAccountWithProof({ accountId: acct, seed: 4 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 21), seed: 21 })
    const otherAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 22), seed: 22 })
    const attempt = await setupActiveAttempt({ accountId: acct })
    const blobA = syntheticCiphertext(64, 1)
    const blobB = syntheticCiphertext(64, 2)

    const first = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob: blobA,
      now: BASE_TIME + 100,
    })
    expect(first).toMatchObject({ ok: true, deduplicated: false, objectGeneration: 1 })

    // Idempotent identical retry from same write session succeeds with same generation & writtenAt
    const retry = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob: new Uint8Array(blobA),
      now: BASE_TIME + 150,
    })
    expect(retry).toMatchObject({
      ok: true,
      deduplicated: true,
      objectGeneration: 1,
      receipt: { writtenAt: BASE_TIME + 100 },
    })

    // Different blob from same write session refused
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: blobB,
        now: BASE_TIME + 160,
      })
    ).toEqual({ ok: false, code: 'probe_conflict' })

    // Different session even with identical blob refused
    expect(
      await putContinuityProbe(env, otherAuth, {
        ...bindingOf(attempt),
        blob: blobA,
        now: BASE_TIME + 170,
      })
    ).toEqual({ ok: false, code: 'probe_conflict' })

    // Original blob remains intact
    const readBack = await getContinuityProbe(env, otherAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 180,
    })
    expect(readBack.ok && readBack.found && readBack.blob).toEqual(blobA)

    // Delete probe
    expect(
      await deleteContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 190,
      })
    ).toMatchObject({ ok: true, deleted: true, deduplicated: false })

    // Resurrection refused even with identical blob from original write session
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: blobA,
        now: BASE_TIME + 200,
      })
    ).toEqual({ ok: false, code: 'probe_already_deleted' })
  })

  it('refuses same-session verification GET and wrong/missing objectGeneration without recording read or delete receipts', async () => {
    const acct = syntheticId(0x10, 5)
    seedAccountWithProof({ accountId: acct, seed: 5 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 31), seed: 31 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 32), seed: 32 })
    const attempt = await setupActiveAttempt({ accountId: acct })
    const blob = syntheticCiphertext(48, 5)

    const putRes = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob,
      now: BASE_TIME + 100,
    })
    expect(putRes).toMatchObject({ ok: true, objectGeneration: 1 })

    // Same-session GET forbidden on active probe
    expect(
      await getContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 110,
      })
    ).toEqual({ ok: false, code: 'same_session_read_forbidden' })

    // Distinct session GET missing or wrong objectGeneration forbidden
    expect(
      await getContinuityProbe(env, readAuth, {
        ...bindingOf(attempt),
        now: BASE_TIME + 120,
      })
    ).toEqual({ ok: false, code: 'generation_mismatch' })
    expect(
      await getContinuityProbe(env, readAuth, {
        ...bindingOf(attempt),
        objectGeneration: 99,
        now: BASE_TIME + 130,
      })
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    // Wrong objectGeneration on DELETE refused; blob remains active
    expect(
      await deleteContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 99,
        now: BASE_TIME + 140,
      })
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    // No read or delete receipt recorded
    const receipt = await readContinuityProbeReceipt(env, writeAuth, {
      ...bindingOf(attempt),
      now: BASE_TIME + 150,
    })
    expect(receipt).toMatchObject({
      ok: true,
      receipt: {
        state: 'active',
        distinctSessionReadObserved: false,
        readAt: null,
        deletedObserved: false,
        deletedAt: null,
      },
    })

    // Valid delete then post-delete GET with wrong generation still refused
    expect(
      await deleteContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 160,
      })
    ).toMatchObject({ ok: true, deleted: true })
    expect(
      await getContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 99,
        now: BASE_TIME + 170,
      })
    ).toEqual({ ok: false, code: 'generation_mismatch' })
  })

  it('rejects wrong account, wrong challenge/token, replay across superseded attempts, and terminal/timed-out attempts', async () => {
    const acctA = syntheticId(0x10, 6)
    const acctB = syntheticId(0x10, 7)
    seedAccountWithProof({ accountId: acctA, seed: 6 })
    seedAccountWithProof({ accountId: acctB, seed: 7 })
    const authA1 = seedSession({ accountId: acctA, sessionId: syntheticId(0x20, 41), seed: 41 })
    const authA2 = seedSession({ accountId: acctA, sessionId: syntheticId(0x20, 42), seed: 42 })
    const authB1 = seedSession({ accountId: acctB, sessionId: syntheticId(0x20, 43), seed: 43 })
    const attempt1 = await setupActiveAttempt({
      accountId: acctA,
      attemptTimeoutMs: 60_000,
    })
    const blob = syntheticCiphertext(40, 6)

    // Wrong account cannot access A's attempt
    expect(
      await putContinuityProbe(env, authB1, {
        ...bindingOf(attempt1),
        blob,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'attempt_not_found' })

    // Wrong challenge and wrong probeObjectToken
    expect(
      await putContinuityProbe(env, authA1, {
        ...bindingOf(attempt1),
        challenge: 'WrongChallengeToken0123456789abcdef',
        blob,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'invalid_challenge' })
    expect(
      await putContinuityProbe(env, authA1, {
        ...bindingOf(attempt1),
        probeObjectToken: 'WrongProbeToken0123456789',
        blob,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'probe_object_mismatch' })

    // Write valid probe on attempt1
    const put1 = await putContinuityProbe(env, authA1, {
      ...bindingOf(attempt1),
      blob,
      now: BASE_TIME + 100,
    })
    expect(put1).toMatchObject({ ok: true, objectGeneration: 1 })

    // Past deadline refused on PUT, GET, DELETE
    const pastDeadline = attempt1.deadlineAt
    expect(
      await getContinuityProbe(env, authA2, {
        ...bindingOf(attempt1),
        objectGeneration: 1,
        now: pastDeadline,
      })
    ).toEqual({ ok: false, code: 'attempt_timed_out' })
    expect(
      await deleteContinuityProbe(env, authA1, {
        ...bindingOf(attempt1),
        objectGeneration: 1,
        now: pastDeadline,
      })
    ).toEqual({ ok: false, code: 'attempt_timed_out' })

    // Supersede attempt1 with a recovery attempt2
    const attempt2 = await beginRecoveryVerificationAttempt(env, {
      migrationVersion: V2,
      accountId: acctA,
      idempotencyKey: 'recovery-attempt-2',
      deviceMode: 'clean_device_restore',
      targetKeyEpoch: 1,
      now: pastDeadline + 100,
    })
    if (!attempt2.ok) throw new Error(`recovery start failed: ${attempt2.code}`)

    // Replay of attempt1 binding fails with stale_attempt
    expect(
      await getContinuityProbe(env, authA2, {
        ...bindingOf(attempt1),
        objectGeneration: 1,
        now: pastDeadline + 200,
      })
    ).toEqual({ ok: false, code: 'stale_attempt' })

    // Cross-attempt replay of attempt1's probeObjectToken or challenge on attempt2 fails
    expect(
      await putContinuityProbe(env, authA1, {
        migrationVersion: V2,
        attemptId: attempt2.attemptId,
        challenge: attempt2.challenge,
        probeObjectToken: attempt1.probeObjectToken,
        blob,
        now: pastDeadline + 200,
      })
    ).toEqual({ ok: false, code: 'probe_object_mismatch' })

    // Valid write on attempt2 gets monotonic generation 2; replaying generation 1 fails
    const put2 = await putContinuityProbe(env, authA1, {
      ...bindingOf(attempt2),
      blob,
      now: pastDeadline + 200,
    })
    expect(put2).toMatchObject({ ok: true, objectGeneration: 2 })
    expect(
      await getContinuityProbe(env, authA2, {
        ...bindingOf(attempt2),
        objectGeneration: 1,
        now: pastDeadline + 210,
      })
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    // Marking attempt2 failed refuses subsequent operations
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
      .run(attempt2.attemptId)
    expect(
      await getContinuityProbe(env, authA2, {
        ...bindingOf(attempt2),
        objectGeneration: 2,
        now: pastDeadline + 220,
      })
    ).toEqual({ ok: false, code: 'attempt_terminal' })
  })

  it('allows full verification and cleanup while rollout is paused (manual and incident auto-pause)', async () => {
    const acct = syntheticId(0x10, 8)
    seedAccountWithProof({ accountId: acct, seed: 8 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 51), seed: 51 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 52), seed: 52 })
    const attempt = await setupActiveAttempt({ accountId: acct })

    // Pause rollout manually, then reinforce with a confirmed incident
    const db = continuityDb(d1)
    expect(
      await pauseRollout(db, {
        expectedStateVersion: 2,
        reason: 'manual_pause_test',
        now: BASE_TIME + 50,
      })
    ).toMatchObject({ ok: true, rollout: { status: 'paused' } })
    expect(
      await recordConfirmedIncident(env, {
        migrationVersion: V2,
        incidentClass: 'data_loss',
        summaryCode: 'probe_pause_check',
        dedupKey: 'probe-pause-inc-1',
        cohortId: 'stage-1',
        platform: 'ios',
        appBuild: '1.61.0+1',
        now: BASE_TIME + 60,
      })
    ).toMatchObject({ ok: true, rolloutStatus: 'paused' })

    const blob = syntheticCiphertext(96, 8)
    const putRes = await putContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      blob,
      now: BASE_TIME + 100,
    })
    expect(putRes).toMatchObject({ ok: true, objectGeneration: 1 })

    const getRes = await getContinuityProbe(env, readAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 110,
    })
    expect(getRes.ok && getRes.found && getRes.blob).toEqual(blob)

    const delRes = await deleteContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 120,
    })
    expect(delRes).toMatchObject({ ok: true, deleted: true })

    const confirmRes = await getContinuityProbe(env, writeAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 130,
    })
    expect(confirmRes).toMatchObject({
      ok: true,
      found: false,
      absenceConfirmed: true,
      receipt: { postDeleteAbsenceConfirmed: true },
    })
  })

  it('refuses revoked, expired, uncommitted, v1, mismatched-epoch, and rotated-committed-generation credentials', async () => {
    const acct = syntheticId(0x10, 9)
    const acctEpoch = syntheticId(0x10, 10)
    seedAccountWithProof({ accountId: acct, seed: 9, keyEpoch: 1, proofGeneration: 2 })
    seedAccountWithProof({ accountId: acctEpoch, seed: 10, keyEpoch: 2, proofGeneration: 1 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 61), seed: 61, keyEpoch: 1 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 62), seed: 62, keyEpoch: 1 })
    const v1Auth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 63),
      seed: 63,
      proofVersion: 1,
      keyEpoch: 1,
    })
    const expiredAuth = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 64),
      seed: 64,
      keyEpoch: 1,
      expiresAt: BASE_TIME + 50,
    })
    const epochAuth = seedSession({
      accountId: acctEpoch,
      sessionId: syntheticId(0x20, 66),
      seed: 66,
      keyEpoch: 2,
    })
    await setupActiveCohortWithAccounts([{ accountId: acct }, { accountId: acctEpoch }])
    const attempt = await stageAttemptForAccount({ accountId: acct, keyEpoch: 1 })
    const epochAttempt = await stageAttemptForAccount({ accountId: acctEpoch, keyEpoch: 1 })
    const blob = syntheticCiphertext(64, 9)

    // v1 session on committed v2 account -> upgrade_required
    expect(
      await putContinuityProbe(env, v1Auth, {
        ...bindingOf(attempt),
        blob,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'upgrade_required' })

    // Spoofed proofVersion=2 on a v1 DB session -> unauthorized
    expect(
      await putContinuityProbe(env, { ...v1Auth, proofVersion: 2 }, {
        ...bindingOf(attempt),
        blob,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Expired session -> unauthorized
    expect(
      await putContinuityProbe(env, expiredAuth, {
        ...bindingOf(attempt),
        blob,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Missing keyEpoch on AccountAuth -> unauthorized
    expect(
      await putContinuityProbe(
        env,
        { ...writeAuth, keyEpoch: undefined },
        { ...bindingOf(attempt), blob, now: BASE_TIME + 100 }
      )
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Write valid probe under generation 2
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob,
        now: BASE_TIME + 100,
      })
    ).toMatchObject({ ok: true, objectGeneration: 1, receipt: { committedGeneration: 2 } })

    // Revoking readAuth refuses GET immediately
    d1.db
      .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
      .run(BASE_TIME + 105, readAuth.sessionId)
    expect(
      await getContinuityProbe(env, readAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 110,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Fresh live v2 session readAuth2 works before generation rotation, fails after committed generation rotates
    const readAuth2 = seedSession({
      accountId: acct,
      sessionId: syntheticId(0x20, 65),
      seed: 65,
      keyEpoch: 1,
    })
    d1.db
      .prepare('UPDATE account_proofs SET generation = 3 WHERE account_id = ?')
      .run(acct)
    expect(
      await getContinuityProbe(env, readAuth2, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 120,
      })
    ).toEqual({ ok: false, code: 'committed_generation_mismatch' })
    expect(
      await deleteContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 125,
      })
    ).toEqual({ ok: false, code: 'committed_generation_mismatch' })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob,
        now: BASE_TIME + 126,
      })
    ).toEqual({ ok: false, code: 'committed_generation_mismatch' })

    // Uncommitted account (no account_proofs row) -> unauthorized
    d1.db.prepare('DELETE FROM account_proofs WHERE account_id = ?').run(acct)
    expect(
      await getContinuityProbe(env, readAuth2, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 130,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })

    // Epoch mismatch: account+proof+session advance to epoch 2 while attempt targets epoch 1
    expect(
      await putContinuityProbe(env, epochAuth, {
        ...bindingOf(epochAttempt),
        blob,
        now: BASE_TIME + 140,
      })
    ).toEqual({ ok: false, code: 'epoch_mismatch' })
  })

  it('supports authorized cleanup after interruption, lost PUT/GET/DELETE responses, cleanup failure detection, and no fake receipt when PUT never landed', async () => {
    const acctNoPut = syntheticId(0x10, 11)
    const acctCrash = syntheticId(0x10, 12)
    const acctRetryGet = syntheticId(0x10, 13)
    seedAccountWithProof({ accountId: acctNoPut, seed: 11 })
    seedAccountWithProof({ accountId: acctCrash, seed: 12 })
    seedAccountWithProof({ accountId: acctRetryGet, seed: 13 })
    await setupActiveCohortWithAccounts([
      { accountId: acctNoPut },
      { accountId: acctCrash },
      { accountId: acctRetryGet },
    ])

    // A. PUT never reached server -> cleanup DELETE + post-delete GET produce NO probe receipt
    const authNoPut = seedSession({
      accountId: acctNoPut,
      sessionId: syntheticId(0x20, 71),
      seed: 71,
    })
    const attemptNoPut = await stageAttemptForAccount({ accountId: acctNoPut })

    expect(
      await deleteContinuityProbe(env, authNoPut, {
        ...bindingOf(attemptNoPut),
        now: BASE_TIME + 100,
      })
    ).toEqual({
      ok: true,
      deleted: false,
      deduplicated: false,
      objectGeneration: null,
      receipt: null,
    })
    expect(
      await getContinuityProbe(env, authNoPut, {
        ...bindingOf(attemptNoPut),
        now: BASE_TIME + 110,
      })
    ).toEqual({
      ok: true,
      found: false,
      absenceConfirmed: false,
      objectGeneration: null,
      receipt: null,
    })
    expect(
      d1.db
        .prepare('SELECT COUNT(*) AS n FROM continuity_probes WHERE attempt_id = ?')
        .get(attemptNoPut.attemptId)
    ).toEqual({ n: 0 })

    const missing = { ...bindingOf(attemptNoPut), objectGeneration: 1, now: BASE_TIME + 111 }
    for (const result of [
      await getContinuityProbe(env, authNoPut, missing),
      await deleteContinuityProbe(env, authNoPut, missing),
    ]) expect(result).toEqual({ ok: false, code: 'generation_mismatch' })

    // B. Crash after PUT (write session S1 revoked, no GET happened): fresh live v2 session S2
    //    cleans up without objectGeneration and confirms absence without faking a read receipt.
    const crashS1 = seedSession({
      accountId: acctCrash,
      sessionId: syntheticId(0x20, 72),
      seed: 72,
    })
    const crashS2 = seedSession({
      accountId: acctCrash,
      sessionId: syntheticId(0x20, 73),
      seed: 73,
    })
    const attemptCrash = await stageAttemptForAccount({
      accountId: acctCrash,
    })
    const blob = syntheticCiphertext(128, 12)

    const putCrash = await putContinuityProbe(env, crashS1, {
      ...bindingOf(attemptCrash),
      blob,
      now: BASE_TIME + 200,
    })
    expect(putCrash).toMatchObject({ ok: true, objectGeneration: 1 })

    // Simulate S1 revoked after crash; S2 runs cleanupOrphanedProbe without objectGeneration
    d1.db
      .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
      .run(BASE_TIME + 210, crashS1.sessionId)

    // Inject D1 failure during first DELETE attempt -> returns guard_error, probe stays active,
    // no delete receipt, and Sentry event leaks zero secrets/ciphertext.
    const failSpy = failQueries(d1, /update "continuity_probes"/i)
    const failedDel = await deleteContinuityProbe(env, crashS2, {
      ...bindingOf(attemptCrash),
      now: BASE_TIME + 220,
    })
    failSpy.mockRestore()
    expect(failedDel).toEqual({ ok: false, code: 'guard_error' })
    const sentryEvents = await recorder.events()
    expect(sentryEvents).toHaveLength(1)
    const sentrySerialized = JSON.stringify(sentryEvents)
    expect(sentrySerialized).not.toContain(acctCrash)
    expect(sentrySerialized).not.toContain(crashS2.sessionId)
    expect(sentrySerialized).not.toContain(attemptCrash.probeObjectToken)
    expect(sentrySerialized).not.toContain(attemptCrash.challenge)
    expect(sentrySerialized).not.toContain(bytesToBase64Url(blob))
    expect(consoleErrors).toEqual([])

    // Post-failed-delete GET from S2 (without objectGeneration) MUST NOT falsely report absent!
    expect(
      await getContinuityProbe(env, crashS2, {
        ...bindingOf(attemptCrash),
        now: BASE_TIME + 225,
      })
    ).toEqual({ ok: false, code: 'generation_mismatch' })

    // Retry DELETE from S2 without objectGeneration -> succeeds!
    const cleanDel = await deleteContinuityProbe(env, crashS2, {
      ...bindingOf(attemptCrash),
      now: BASE_TIME + 230,
    })
    expect(cleanDel).toMatchObject({
      ok: true,
      deleted: true,
      deduplicated: false,
      objectGeneration: 1,
      receipt: {
        distinctSessionReadObserved: false,
        readAt: null,
        deletedObserved: true,
        deletedAt: BASE_TIME + 230,
      },
    })

    // Lost DELETE response retry -> idempotent, preserves original deletedAt
    const retryDel = await deleteContinuityProbe(env, crashS2, {
      ...bindingOf(attemptCrash),
      now: BASE_TIME + 240,
    })
    expect(retryDel).toMatchObject({
      ok: true,
      deleted: true,
      deduplicated: true,
      objectGeneration: 1,
      receipt: { deletedAt: BASE_TIME + 230 },
    })

    // Crash again after DELETE. Neither original session is available.
    d1.db.prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
      .run(BASE_TIME + 241, crashS2.sessionId)
    const replacement = seedSession({
      accountId: acctCrash, sessionId: syntheticId(0x20, 76), seed: 76,
    })
    expect(await deleteContinuityProbe(env, replacement, {
      ...bindingOf(attemptCrash), now: BASE_TIME + 245,
    })).toMatchObject({
      ok: true, deduplicated: true,
      receipt: { deletedAt: BASE_TIME + 230, postDeleteAbsenceConfirmed: false },
    })
    const confirmCrash = await getContinuityProbe(env, replacement, {
      ...bindingOf(attemptCrash),
      now: BASE_TIME + 250,
    })
    expect(confirmCrash).toMatchObject({
      ok: true,
      found: false,
      absenceConfirmed: true,
      objectGeneration: 1,
      receipt: {
        distinctSessionReadObserved: false,
        deletedObserved: true,
        postDeleteAbsenceConfirmed: true,
        postDeleteAbsenceConfirmedAt: BASE_TIME + 250,
      },
    })

    // C. Lost GET response retry from distinct session preserves first readAt
    const gW = seedSession({ accountId: acctRetryGet, sessionId: syntheticId(0x20, 74), seed: 74 })
    const gR = seedSession({ accountId: acctRetryGet, sessionId: syntheticId(0x20, 75), seed: 75 })
    const attemptGet = await stageAttemptForAccount({
      accountId: acctRetryGet,
    })
    const putG = await putContinuityProbe(env, gW, {
      ...bindingOf(attemptGet),
      blob,
      now: BASE_TIME + 300,
    })
    if (!putG.ok) throw new Error('expected ok')
    const get1 = await getContinuityProbe(env, gR, {
      ...bindingOf(attemptGet),
      objectGeneration: putG.objectGeneration,
      now: BASE_TIME + 310,
    })
    const get2 = await getContinuityProbe(env, gR, {
      ...bindingOf(attemptGet),
      objectGeneration: putG.objectGeneration,
      now: BASE_TIME + 350,
    })
    expect(get1.ok && get1.found && get1.receipt.readAt).toBe(BASE_TIME + 310)
    expect(get2.ok && get2.found && get2.receipt.readAt).toBe(BASE_TIME + 310)
    expect(get2.ok && get2.found && get2.blob).toEqual(blob)
  })

  it.each(['detached', 'pre_existing_issue'])('sweeps an unexpired %s probe', async reason => {
    const accountId = syntheticId(0x10, 42)
    seedAccountWithProof({ accountId, seed: 42 })
    const session = seedSession({ accountId, sessionId: syntheticId(0x20, 42), seed: 42 })
    const attempt = await setupActiveAttempt({ accountId, keyEpoch: 1 })
    expect(await putContinuityProbe(env, session, {
      ...bindingOf(attempt), blob: syntheticCiphertext(16), now: BASE_TIME + 50,
    })).toMatchObject({ ok: true })
    const update = reason === 'detached'
      ? 'UPDATE continuity_assignments SET current_attempt_id = NULL WHERE account_id = ?'
      : "UPDATE continuity_assignments SET outcome = 'pre_existing_issue' WHERE account_id = ?"
    d1.db.prepare(update).run(accountId)
    expect(await cleanupExpiredContinuityProbes(env, { now: BASE_TIME + 60 }))
      .toMatchObject({ ok: true, expiredOrphansCleared: 1 })
    expect(d1.db.prepare('SELECT state, blob_b64, deleted_at FROM continuity_probes').get())
      .toEqual({ state: 'expired', blob_b64: null, deleted_at: null })
  })

  it('allows suspended account recovery but refuses malformed deletion receipts', async () => {
    const accountId = syntheticId(0x10, 43)
    seedAccountWithProof({ accountId, seed: 43 })
    const writer = seedSession({ accountId, sessionId: syntheticId(0x20, 43), seed: 43 })
    const reader = seedSession({ accountId, sessionId: syntheticId(0x20, 44), seed: 44 })
    const attempt = await setupActiveAttempt({ accountId, keyEpoch: 1 })
    const input = { ...bindingOf(attempt), now: BASE_TIME + 50 }
    d1.db.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(accountId)
    expect(await putContinuityProbe(env, writer, { ...input, blob: syntheticCiphertext(16) }))
      .toMatchObject({ ok: true, objectGeneration: 1 })
    const bound = { ...input, objectGeneration: 1 }
    expect(await getContinuityProbe(env, reader, bound)).toMatchObject({ ok: true, found: true })
    expect(await deleteContinuityProbe(env, writer, bound)).toMatchObject({ ok: true, deleted: true })
    d1.db.exec("UPDATE continuity_probes SET blob_b64 = 'AA'")
    for (const result of [
      await getContinuityProbe(env, writer, bound),
      await deleteContinuityProbe(env, writer, bound),
      await readContinuityProbeReceipt(env, writer, input),
    ]) expect(result).toEqual({ ok: false, code: 'guard_error' })
    d1.db.exec('UPDATE continuity_probes SET blob_b64 = NULL')
    expect(await getContinuityProbe(env, writer, bound)).toMatchObject({
      ok: true, found: false, absenceConfirmed: true,
      receipt: { postDeleteAbsenceConfirmed: true },
    })
  })

  it('bounds orphan expiry and sweeps orphans + terminal tombstones in bounded batches without recording delete receipts', async () => {
    const db = continuityDb(d1)
    const accountsList = [21, 22, 23, 24, 25].map((n) => syntheticId(0x10, n))
    for (let i = 0; i < accountsList.length; i++) {
      seedAccountWithProof({ accountId: accountsList[i], seed: 21 + i })
    }
    const sessions = accountsList.map((acct, i) =>
      seedSession({ accountId: acct, sessionId: syntheticId(0x20, 80 + i), seed: 80 + i })
    )
    const readSession0 = seedSession({
      accountId: accountsList[0],
      sessionId: syntheticId(0x20, 99),
      seed: 99,
    })

    // Create one cohort with all 5 accounts
    await freezeMigrationPopulation(db, {
      eligibleWithDataPopulation: 50,
      eligibleNoDataPopulation: 0,
      confirm: CONTINUITY_CONFIRMATIONS.freezePopulation,
      now: BASE_TIME,
    })
    await createDraftCohort(db, {
      cohortId: 'stage-orphan',
      plannedMemberCount: 10,
      now: BASE_TIME,
    })
    await addDraftCohortMembers(db, {
      cohortId: 'stage-orphan',
      members: accountsList.map((acct) => ({
        accountId: acct,
        priorData: true,
        isCanary: true,
        platform: 'ios',
        appBuild: '1.61.0+1',
      })),
      now: BASE_TIME,
    })
    await freezeCohort(db, { cohortId: 'stage-orphan', now: BASE_TIME })
    await expandRolloutToCohort(db, {
      cohortId: 'stage-orphan',
      expectedStateVersion: 1,
      confirm: CONTINUITY_CONFIRMATIONS.expandRollout,
      now: BASE_TIME,
    })

    // Stage 5 attempts with 1-hour deadline, but probes use bounded orphanTtlMs (10s for first 4, 15m for 5th)
    const attempts: StagedAttempt[] = []
    for (let i = 0; i < accountsList.length; i++) {
      const staged = await stageMigrationStart(env, {
        migrationVersion: V2,
        accountId: accountsList[i],
        idempotencyKey: `orphan-start-${i}`,
        deviceMode: 'clean_device_restore',
        targetKeyEpoch: 1,
        attemptTimeoutMs: 60 * 60 * 1000,
        now: BASE_TIME + 10,
      })
      if (!staged.ok) throw new Error('expected staged')
      attempts.push(staged)
      const put = await putContinuityProbe(env, sessions[i], {
        ...bindingOf(staged),
        blob: syntheticCiphertext(64, 100 + i),
        orphanTtlMs: i < 4 ? 10_000 : 15 * 60 * 1000,
        now: BASE_TIME + 100 + i,
      })
      expect(put).toMatchObject({
        ok: true,
        objectGeneration: i + 1,
        receipt: {
          expiresAt: BASE_TIME + 100 + i + (i < 4 ? 10_000 : 15 * 60 * 1000),
        },
      })
    }

    // Before sweep, probe #0 past orphanTtlMs is already refused with probe_expired even though attempt deadline is 1h away
    const afterTtl = BASE_TIME + 100 + 20_000
    expect(
      await getContinuityProbe(env, readSession0, {
        ...bindingOf(attempts[0]),
        objectGeneration: 1,
        now: afterTtl,
      })
    ).toEqual({ ok: false, code: 'probe_expired' })
    expect(
      await deleteContinuityProbe(env, sessions[0], {
        ...bindingOf(attempts[0]),
        objectGeneration: 1,
        now: afterTtl,
      })
    ).toEqual({ ok: false, code: 'probe_expired' })

    // Bounded cleanup with limit=2 sweeps 4 expired orphans across 2 passes; 5th active probe stays untouched!
    const pass1 = await cleanupExpiredContinuityProbes(env, {
      now: afterTtl,
      limit: 2,
      tombstoneRetentionMs: null,
    })
    expect(pass1).toEqual({
      ok: true,
      expiredOrphansCleared: 2,
      tombstonesPruned: 0,
      hasMoreOrphans: true,
      hasMoreTombstones: false,
    })
    const pass2 = await cleanupExpiredContinuityProbes(env, {
      now: afterTtl,
      limit: 2,
      tombstoneRetentionMs: null,
    })
    expect(pass2).toEqual({
      ok: true,
      expiredOrphansCleared: 2,
      tombstonesPruned: 0,
      hasMoreOrphans: false,
      hasMoreTombstones: false,
    })

    // Expired rows have ciphertext wiped, NO delete receipt, and refuse resurrection
    const expiredReceipt = await readContinuityProbeReceipt(env, sessions[0], {
      ...bindingOf(attempts[0]),
      now: afterTtl + 10,
    })
    expect(expiredReceipt).toMatchObject({
      ok: true,
      receipt: {
        state: 'expired',
        deletedObserved: false,
        deletedAt: null,
        postDeleteAbsenceConfirmed: false,
        expiredAt: afterTtl,
      },
    })
    const expiredRaw = d1.db
      .prepare('SELECT blob_b64, blob_size, delete_session_id, deleted_at FROM continuity_probes WHERE object_generation = 1')
      .get()
    expect(expiredRaw).toEqual({
      blob_b64: null,
      blob_size: null,
      delete_session_id: null,
      deleted_at: null,
    })
    expect(
      await putContinuityProbe(env, sessions[0], {
        ...bindingOf(attempts[0]),
        blob: syntheticCiphertext(64, 100),
        now: afterTtl + 20,
      })
    ).toEqual({ ok: false, code: 'probe_already_deleted' })

    // 5th probe is still active, but if its attempt fails early, cleanup sweeps it too!
    d1.db
      .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
      .run(attempts[4].attemptId)
    const passFailed = await cleanupExpiredContinuityProbes(env, {
      now: afterTtl + 30,
      limit: 10,
      tombstoneRetentionMs: 0,
    })
    // Tombstones for attempts[0..3] are NOT pruned yet because those attempts are still live before deadline!
    // Only attempts[4] is terminal, so its tombstone (just expired at afterTtl + 30 <= afterTtl + 30 - 0) is pruned!
    expect(passFailed).toEqual({
      ok: true,
      expiredOrphansCleared: 1,
      tombstonesPruned: 1,
      hasMoreOrphans: false,
      hasMoreTombstones: false,
    })

    // Once attempts[0..3] pass deadline and retention elapses, bounded tombstone pruning cleans them
    const longAfter = attempts[0].deadlineAt + 8 * 24 * 60 * 60 * 1000
    const prune1 = await cleanupExpiredContinuityProbes(env, {
      now: longAfter,
      limit: 2,
    })
    expect(prune1).toEqual({
      ok: true,
      expiredOrphansCleared: 0,
      tombstonesPruned: 2,
      hasMoreOrphans: false,
      hasMoreTombstones: true,
    })
    const prune2 = await cleanupExpiredContinuityProbes(env, {
      now: longAfter,
      limit: 10,
    })
    expect(prune2).toEqual({
      ok: true,
      expiredOrphansCleared: 0,
      tombstonesPruned: 2,
      hasMoreOrphans: false,
      hasMoreTombstones: false,
    })
    expect(d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_probes').get()).toEqual({ n: 0 })

    // Invalid cleanup options fail closed
    expect(await cleanupExpiredContinuityProbes(env, { limit: 0 })).toEqual({
      ok: false,
      code: 'invalid_input',
    })
    expect(await cleanupExpiredContinuityProbes(env, { limit: 501 })).toEqual({
      ok: false,
      code: 'invalid_input',
    })
    expect(await cleanupExpiredContinuityProbes(env, { tombstoneRetentionMs: -1 })).toEqual({
      ok: false,
      code: 'invalid_input',
    })
  })

  it('enforces transactional SQL guards against TOCTOU races (session revocation, proof rotation, concurrent PUT/GET/DELETE, attempt supersession)', async () => {
    const acct = syntheticId(0x10, 30)
    seedAccountWithProof({ accountId: acct, seed: 30, keyEpoch: 1, proofGeneration: 5 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 101), seed: 101, keyEpoch: 1 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 102), seed: 102, keyEpoch: 1 })
    const attempt = await setupActiveAttempt({ accountId: acct, keyEpoch: 1 })
    const blobA = syntheticCiphertext(80, 30)
    const blobB = syntheticCiphertext(80, 31)

    const origBatch = d1.batch.bind(d1)

    // 1. Race: writeAuth is revoked BETWEEN precheck and PUT's db.batch -> refused transactionally, 0 rows inserted!
    let injectedPutRevoke = false
    const revokePutSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedPutRevoke) {
        injectedPutRevoke = true
        d1.db
          .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
          .run(BASE_TIME + 95, writeAuth.sessionId)
      }
      return origBatch(stmts)
    })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: blobA,
        now: BASE_TIME + 100,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    revokePutSpy.mockRestore()
    expect(d1.db.prepare('SELECT COUNT(*) AS n FROM continuity_probes').get()).toEqual({ n: 0 })

    // Re-enable writeAuth and test concurrent PUT race (conflicting blobB wins before blobA's batch)
    d1.db
      .prepare('UPDATE account_sessions SET revoked_at = NULL WHERE id = ?')
      .run(writeAuth.sessionId)

    let injectedPutRace = false
    const putRaceSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedPutRace) {
        injectedPutRace = true
        putRaceSpy.mockImplementation(origBatch)
        const winner = await putContinuityProbe(env, writeAuth, {
          ...bindingOf(attempt),
          blob: blobB,
          now: BASE_TIME + 105,
        })
        expect(winner).toMatchObject({ ok: true, deduplicated: false, objectGeneration: 1 })
      }
      return origBatch(stmts)
    })
    expect(
      await putContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        blob: blobA,
        now: BASE_TIME + 106,
      })
    ).toEqual({ ok: false, code: 'probe_conflict' })
    putRaceSpy.mockRestore()

    // 2. Race: account_proofs.generation rotates from 5 -> 6 BETWEEN precheck and GET's db.batch -> refused!
    let injectedGenRotate = false
    const genRotateSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedGenRotate) {
        injectedGenRotate = true
        d1.db
          .prepare('UPDATE account_proofs SET generation = 6 WHERE account_id = ?')
          .run(acct)
      }
      return origBatch(stmts)
    })
    expect(
      await getContinuityProbe(env, readAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 110,
      })
    ).toEqual({ ok: false, code: 'committed_generation_mismatch' })
    genRotateSpy.mockRestore()

    // Restore generation 5, verify no read receipt was stamped by the raced GET
    d1.db
      .prepare('UPDATE account_proofs SET generation = 5 WHERE account_id = ?')
      .run(acct)
    expect(
      await readContinuityProbeReceipt(env, writeAuth, {
        ...bindingOf(attempt),
        now: BASE_TIME + 112,
      })
    ).toMatchObject({ ok: true, receipt: { distinctSessionReadObserved: false, readAt: null } })

    // 3. Race: DELETE commits BETWEEN precheck and GET's db.batch -> GET sees absence (never leaks blob or stamps read!)
    let injectedDeleteBeforeGet = false
    const deleteRaceSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedDeleteBeforeGet) {
        injectedDeleteBeforeGet = true
        deleteRaceSpy.mockImplementation(origBatch)
        const del = await deleteContinuityProbe(env, writeAuth, {
          ...bindingOf(attempt),
          objectGeneration: 1,
          now: BASE_TIME + 115,
        })
        expect(del).toMatchObject({ ok: true, deleted: true })
      }
      return origBatch(stmts)
    })
    const racedGet = await getContinuityProbe(env, readAuth, {
      ...bindingOf(attempt),
      objectGeneration: 1,
      now: BASE_TIME + 120,
    })
    deleteRaceSpy.mockRestore()
    expect(racedGet).toMatchObject({
      ok: true,
      found: false,
      absenceConfirmed: false,
      objectGeneration: 1,
      receipt: {
        distinctSessionReadObserved: false,
        deletedObserved: true,
        // readAuth is neither writeSessionId nor deleteSessionId, so post-delete confirmation stays false
        postDeleteAbsenceConfirmed: false,
      },
    })

    // 4. Race: attempt becomes terminal BETWEEN precheck and post-delete GET -> refused!
    let injectedFailBeforeConfirm = false
    const failRaceSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedFailBeforeConfirm) {
        injectedFailBeforeConfirm = true
        d1.db
          .prepare("UPDATE continuity_attempts SET status = 'failed' WHERE id = ?")
          .run(attempt.attemptId)
      }
      return origBatch(stmts)
    })
    expect(
      await getContinuityProbe(env, writeAuth, {
        ...bindingOf(attempt),
        objectGeneration: 1,
        now: BASE_TIME + 130,
      })
    ).toEqual({ ok: false, code: 'attempt_terminal' })
    failRaceSpy.mockRestore()
  })

  it('handles concurrent identical PUT race, DELETE-vs-PUT resurrection race, and DELETE session-revocation race transactionally', async () => {
    const acct1 = syntheticId(0x10, 40)
    const acct2 = syntheticId(0x10, 41)
    seedAccountWithProof({ accountId: acct1, seed: 40 })
    seedAccountWithProof({ accountId: acct2, seed: 41 })
    const s1 = seedSession({ accountId: acct1, sessionId: syntheticId(0x20, 111), seed: 111 })
    const s2 = seedSession({ accountId: acct2, sessionId: syntheticId(0x20, 112), seed: 112 })
    await setupActiveCohortWithAccounts([{ accountId: acct1 }, { accountId: acct2 }])
    const att1 = await stageAttemptForAccount({ accountId: acct1 })
    const att2 = await stageAttemptForAccount({ accountId: acct2 })
    const blob = syntheticCiphertext(72, 40)
    const origBatch = d1.batch.bind(d1)

    // 1. Concurrent identical PUTs: winner inserts (deduplicated: false), loser observes idempotent hit (deduplicated: true)
    let injectedIdenticalPut = false
    const identicalSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedIdenticalPut) {
        injectedIdenticalPut = true
        identicalSpy.mockImplementation(origBatch)
        const winner = await putContinuityProbe(env, s1, {
          ...bindingOf(att1),
          blob,
          now: BASE_TIME + 100,
        })
        expect(winner).toMatchObject({ ok: true, deduplicated: false, objectGeneration: 1 })
      }
      return origBatch(stmts)
    })
    expect(
      await putContinuityProbe(env, s1, {
        ...bindingOf(att1),
        blob: new Uint8Array(blob),
        now: BASE_TIME + 101,
      })
    ).toMatchObject({
      ok: true,
      deduplicated: true,
      objectGeneration: 1,
      receipt: { writtenAt: BASE_TIME + 100 },
    })
    identicalSpy.mockRestore()

    // 2. Race: DELETE commits BETWEEN precheck and an identical PUT retry -> probe_already_deleted (no resurrection!)
    let injectedDeleteBeforePutRetry = false
    const delVsPutSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedDeleteBeforePutRetry) {
        injectedDeleteBeforePutRetry = true
        delVsPutSpy.mockImplementation(origBatch)
        const del = await deleteContinuityProbe(env, s1, {
          ...bindingOf(att1),
          objectGeneration: 1,
          now: BASE_TIME + 110,
        })
        expect(del).toMatchObject({ ok: true, deleted: true })
      }
      return origBatch(stmts)
    })
    expect(
      await putContinuityProbe(env, s1, {
        ...bindingOf(att1),
        blob,
        now: BASE_TIME + 111,
      })
    ).toEqual({ ok: false, code: 'probe_already_deleted' })
    delVsPutSpy.mockRestore()

    // 3. Race: session revoked BETWEEN precheck and DELETE's db.batch -> refused transactionally, probe stays active!
    const put2 = await putContinuityProbe(env, s2, {
      ...bindingOf(att2),
      blob,
      now: BASE_TIME + 120,
    })
    expect(put2.ok).toBe(true)
    if (!put2.ok) throw new Error('expected ok')
    expect(put2.objectGeneration).toBeGreaterThan(1)
    let injectedDelRevoke = false
    const delRevokeSpy = vi.spyOn(d1, 'batch').mockImplementation(async (stmts) => {
      if (stmts.length === 5) return origBatch(stmts)
      if (!injectedDelRevoke) {
        injectedDelRevoke = true
        d1.db
          .prepare('UPDATE account_sessions SET revoked_at = ? WHERE id = ?')
          .run(BASE_TIME + 125, s2.sessionId)
      }
      return origBatch(stmts)
    })
    expect(
      await deleteContinuityProbe(env, s2, {
        ...bindingOf(att2),
        objectGeneration: put2.objectGeneration,
        now: BASE_TIME + 126,
      })
    ).toEqual({ ok: false, code: 'unauthorized' })
    delRevokeSpy.mockRestore()
    const stillActive = d1.db
      .prepare('SELECT state, deleted_at FROM continuity_probes WHERE object_generation = ?')
      .get(put2.objectGeneration)
    expect(stillActive).toEqual({ state: 'active', deleted_at: null })
  })

  it('matches client ContinuityProbePort roundtrip & cleanupOrphanedProbe semantics across pass, read failure, and cleanup failure', async () => {
    const acct = syntheticId(0x10, 50)
    seedAccountWithProof({ accountId: acct, seed: 50 })
    const writeAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 121), seed: 121 })
    const readAuth = seedSession({ accountId: acct, sessionId: syntheticId(0x20, 122), seed: 122 })
    const attempt = await setupActiveAttempt({ accountId: acct })
    const authBySession = new Map<string, AccountAuth>([
      [writeAuth.sessionId, writeAuth],
      [readAuth.sessionId, readAuth],
    ])
    let clock = BASE_TIME + 500
    const nextNow = () => {
      clock += 10
      return clock
    }

    // Minimal in-process adapter mirroring future API -> ContinuityProbePort contract
    const makePort = () => ({
      put: async (
        _handle: string,
        blob: Uint8Array,
        meta: {
          attemptId: string
          challenge: string
          migrationVersion: 2
          probeObjectToken: string
          sessionId?: string
        }
      ) => {
        const res = await putContinuityProbe(env, authBySession.get(meta.sessionId!)!, {
          migrationVersion: meta.migrationVersion,
          attemptId: meta.attemptId,
          challenge: meta.challenge,
          probeObjectToken: meta.probeObjectToken,
          blob,
          now: nextNow(),
        })
        if (!res.ok) throw new Error(res.code)
        return { objectGeneration: res.objectGeneration }
      },
      get: async (
        _handle: string,
        ctx: {
          sessionId: string
          attemptId: string
          challenge: string
          migrationVersion: 2
          probeObjectToken: string
          objectGeneration?: number
        }
      ) => {
        const res = await getContinuityProbe(env, authBySession.get(ctx.sessionId)!, {
          migrationVersion: ctx.migrationVersion,
          attemptId: ctx.attemptId,
          challenge: ctx.challenge,
          probeObjectToken: ctx.probeObjectToken,
          objectGeneration: ctx.objectGeneration,
          now: nextNow(),
        })
        if (!res.ok) throw new Error(res.code)
        return res.found
          ? { blob: res.blob, objectGeneration: res.objectGeneration }
          : null
      },
      delete: async (
        _handle: string,
        ctx: {
          sessionId: string
          attemptId: string
          challenge: string
          migrationVersion: 2
          probeObjectToken: string
          objectGeneration?: number
        }
      ) => {
        const res = await deleteContinuityProbe(env, authBySession.get(ctx.sessionId)!, {
          migrationVersion: ctx.migrationVersion,
          attemptId: ctx.attemptId,
          challenge: ctx.challenge,
          probeObjectToken: ctx.probeObjectToken,
          objectGeneration: ctx.objectGeneration,
          now: nextNow(),
        })
        if (!res.ok) throw new Error(res.code)
      },
    })

    const port = makePort()
    const blob = syntheticCiphertext(200, 50)
    const put = await port.put('ignored-untrusted-handle', blob, {
      ...bindingOf(attempt),
      sessionId: writeAuth.sessionId,
    })
    const fetched = await port.get('ignored-untrusted-handle', {
      ...bindingOf(attempt),
      sessionId: readAuth.sessionId,
      objectGeneration: put.objectGeneration,
    })
    expect(fetched).toEqual({ blob, objectGeneration: put.objectGeneration })

    // If delete silently fails (skipped), post-delete GET via write session MUST fail (not return null)!
    await expect(
      port.get('ignored-untrusted-handle', {
        ...bindingOf(attempt),
        sessionId: writeAuth.sessionId,
        objectGeneration: put.objectGeneration,
      })
    ).rejects.toThrow('same_session_read_forbidden')

    // After real delete, post-delete GET via write session returns null (confirming absence)
    await port.delete('ignored-untrusted-handle', {
      ...bindingOf(attempt),
      sessionId: writeAuth.sessionId,
      objectGeneration: put.objectGeneration,
    })
    const afterDelete = await port.get('ignored-untrusted-handle', {
      ...bindingOf(attempt),
      sessionId: writeAuth.sessionId,
      objectGeneration: put.objectGeneration,
    })
    expect(afterDelete).toBeNull()
  })

  it('applies migration 0015 cleanly on top of migrations 0000..0014 without altering existing tables', () => {
    const migrationsDir = fileURLToPath(
      new URL('../../migrations/accounts', import.meta.url)
    )
    const migrationFiles = readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort()
    const pre0015 = migrationFiles.filter((name) => name < '0015_')
    const mig0015 = migrationFiles.find((name) => name.startsWith('0015_'))
    if (!mig0015) throw new Error('expected 0015 migration file')

    const rawDb = new DatabaseSync(':memory:')
    rawDb.exec('PRAGMA foreign_keys = ON')
    for (const file of pre0015) {
      rawDb.exec(readFileSync(join(migrationsDir, file), 'utf8'))
    }
    rawDb.exec(
      `INSERT INTO continuity_rollout_state (id, migration_version, status, state_version, stage_order, sticky_incident_total, updated_at)
       VALUES (1, 2, 'disabled', 0, 0, 0, ${BASE_TIME})`
    )
    rawDb.exec(readFileSync(join(migrationsDir, mig0015), 'utf8'))

    // Rollout state remains untouched and default-disabled; continuity_probes exists with unique attempt index
    expect(
      rawDb.prepare('SELECT status FROM continuity_rollout_state WHERE id = 1').get()
    ).toEqual({ status: 'disabled' })
    const indexes = rawDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'continuity_probes' ORDER BY name")
      .all() as { name: string }[]
    expect(indexes.map((r) => r.name)).toEqual([
      'continuity_probes_account_idx',
      'continuity_probes_attempt_uniq',
      'continuity_probes_state_expires_idx',
    ])
    rawDb.close()
  })
})
