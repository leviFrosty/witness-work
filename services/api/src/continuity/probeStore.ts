import { and, eq, sql } from 'drizzle-orm'
import type { AccountAuth } from '../accounts/auth'
import {
  accountProofs,
  accounts,
  accountSessions,
  SESSION_PLATFORMS,
  type SessionPlatform,
} from '../accounts/schema'
import { base64ToBytes, bytesToBase64Url, timingSafeEqual } from '../crypto'
import { captureFailure } from '../sentry'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  isAttemptId,
  isChallengeToken,
  isKeyEpoch,
  isMigrationVersionV2,
  isProbeObjectToken,
  isValidAccountId,
  type ContinuityAttemptStatus,
  type ContinuityEnv,
  type ContinuityProbeRecordState,
} from './contracts'
import { batchChanges, continuityDb, type ContinuityDb } from './guard'
import {
  continuityAssignments,
  continuityAttempts,
  continuityProbes,
} from './schema'

/**
 * Disabled internal D1 storage for encrypted post-quantum continuity probe
 * roundtrips (migration version 2).
 *
 * Security & privacy invariants:
 * - Isolated in `continuity_probes` (D1 `ACCOUNTS_DB`), completely separate
 *   from user backup, sync, and photo slots or R2 buckets. Never accepts
 *   caller-chosen storage paths or slot identifiers.
 * - Input requires a trusted live `AccountAuth` plus attempt binding
 *   (`migrationVersion: 2`, `attemptId`, `challenge`, `probeObjectToken`).
 *   `challenge` and `probeObjectToken` are verified with `timingSafeEqual` and
 *   re-checked inside transactional SQL guards alongside account, key epoch,
 *   committed `account_proofs` v2 floor + generation, active non-revoked v2
 *   session, live current assignment + attempt, and deadline.
 * - Enforces one immutable probe per attempt (`UNIQUE(attempt_id)`) with a
 *   strictly positive monotonic server-assigned `objectGeneration` (>= 1).
 *   Supports idempotent identical PUT retries from the same write session,
 *   refuses different data (`probe_conflict`), and refuses resurrection after
 *   delete or expiry (`probe_already_deleted`).
 * - Verification `GET` requires a distinct live v2 session (`sessionId !==
 *   writeSessionId`), matching `committedGeneration`, and exact
 *   `objectGeneration`. Records only objective server-observed write, read,
 *   delete, and post-delete absence receipts; NEVER infers device plaintext
 *   decryption/match or marks continuity verification passed.
 * - Final post-delete `GET` confirms absence (`found: false`) for the
 *   original write or delete session (with or without `objectGeneration`), or
 *   for a fresh authorized live v2 replacement session after a crash when
 *   omitting `objectGeneration`.
 * - Remains open while rollout is paused and permits authorized cleanup after
 *   interruption on a live attempt (even before any GET or from a fresh live
 *   v2 session without `objectGeneration`). Orphan expiry is strictly bounded
 *   and swept by one bounded `cleanupExpiredContinuityProbes` call in hourly
 *   `maintainContinuity` (even while paused) without recording a delete
 *   receipt.
 * - Never logs or surfaces ciphertext, tokens, challenges, keys, fingerprints,
 *   or identifiers in errors or receipts.
 */

export const CONTINUITY_PROBE_MIN_BYTES = 1 as const
export const CONTINUITY_PROBE_MAX_BYTES = 4096 as const

export const CONTINUITY_PROBE_STORE_DEFAULTS = {
  /** Upper bound for orphan probe lifetime; always additionally capped by `attempt.deadline_at`. */
  defaultOrphanTtlMs: CONTINUITY_DEFAULTS.attemptTimeoutMs,
  minOrphanTtlMs: 1_000,
  maxOrphanTtlMs: CONTINUITY_DEFAULTS.attemptTimeoutMs,
  /** Default and max rows processed per bounded orphan cleanup step. */
  defaultCleanupLimit: 100,
  maxCleanupLimit: 500,
  /** Default retention before pruning terminal/past-deadline tombstones (7 days). */
  defaultTombstoneRetentionMs: 7 * 24 * 60 * 60 * 1000,
} as const

export interface ContinuityProbeBindingInput {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  attemptId: string
  challenge: string
  probeObjectToken: string
}

export interface PutContinuityProbeInput extends ContinuityProbeBindingInput {
  /** Opaque client-sealed probe ciphertext (1..4096 bytes). */
  blob: Uint8Array
  now?: number
  /** Optional bounded orphan TTL (1_000..maxOrphanTtlMs ms), always capped at `attempt.deadline_at`. */
  orphanTtlMs?: number
}

export interface GetContinuityProbeInput extends ContinuityProbeBindingInput {
  /** Required on verification GET of an active probe; optional on post-delete absence GET. */
  objectGeneration?: number
  now?: number
}

export interface DeleteContinuityProbeInput
  extends ContinuityProbeBindingInput {
  /** Optional on cleanup after lost PUT response or crash interruption; validated if provided. */
  objectGeneration?: number
  now?: number
}

export interface ReadContinuityProbeReceiptInput
  extends ContinuityProbeBindingInput {
  now?: number
}

export interface CleanupExpiredContinuityProbesOptions {
  now?: number
  /** Bounded maximum rows per sweep step (1..500, default 100). */
  limit?: number
  /**
   * Optional retention window for already-cleaned (`deleted` / `expired`)
   * tombstone rows whose attempt is terminal, superseded, or past deadline
   * (default 7 days). Pass `null` to skip tombstone pruning.
   */
  tombstoneRetentionMs?: number | null
}

/**
 * Objective server-observed receipts for a probe object.
 * Never includes ciphertext, tokens, challenges, keys, fingerprints, or
 * session/account identifiers, and never implies client plaintext match.
 */
export interface ContinuityProbeReceipt {
  objectGeneration: number
  state: ContinuityProbeRecordState
  keyEpoch: number
  committedGeneration: number
  writtenAt: number
  /** Objective receipt: distinct live v2 session fetched the active encrypted probe. */
  distinctSessionReadObserved: boolean
  readAt: number | null
  /** Objective receipt: authorized DELETE cleared an active probe (never set by orphan expiry). */
  deletedObserved: boolean
  deletedAt: number | null
  /** Objective receipt: post-delete GET via original write/delete session (or a generationless authorized replacement session after a crash) confirmed absence. */
  postDeleteAbsenceConfirmed: boolean
  postDeleteAbsenceConfirmedAt: number | null
  expiresAt: number
  /** Set only when swept by bounded orphan expiry cleanup. */
  expiredAt: number | null
}

export type ContinuityProbeStoreErrorCode =
  | 'db_unavailable'
  | 'unsupported_migration_version'
  | 'invalid_input'
  | 'blob_too_large'
  | 'unauthorized'
  | 'upgrade_required'
  | 'attempt_not_found'
  | 'invalid_challenge'
  | 'probe_object_mismatch'
  | 'epoch_mismatch'
  | 'committed_generation_mismatch'
  | 'stale_attempt'
  | 'attempt_timed_out'
  | 'attempt_terminal'
  | 'same_session_read_forbidden'
  | 'generation_mismatch'
  | 'probe_conflict'
  | 'probe_already_deleted'
  | 'probe_expired'
  | 'guard_error'

export type PutContinuityProbeResult =
  | {
      ok: true
      deduplicated: boolean
      objectGeneration: number
      receipt: ContinuityProbeReceipt
    }
  | { ok: false; code: ContinuityProbeStoreErrorCode }

export type GetContinuityProbeResult =
  | {
      ok: true
      found: true
      blob: Uint8Array
      objectGeneration: number
      receipt: ContinuityProbeReceipt
    }
  | {
      ok: true
      found: false
      /** This GET recorded cleanup. A missing row or racing verification GET never qualifies. */
      absenceConfirmed: boolean
      objectGeneration: number | null
      receipt: ContinuityProbeReceipt | null
    }
  | { ok: false; code: ContinuityProbeStoreErrorCode }

export type DeleteContinuityProbeResult =
  | {
      ok: true
      /** True when an active probe was deleted (or already explicitly deleted on idempotent retry). */
      deleted: boolean
      deduplicated: boolean
      objectGeneration: number | null
      /** Null when no probe was ever written for this attempt. */
      receipt: ContinuityProbeReceipt | null
    }
  | { ok: false; code: ContinuityProbeStoreErrorCode }

export type ReadContinuityProbeReceiptResult =
  | {
      ok: true
      receipt: ContinuityProbeReceipt | null
    }
  | { ok: false; code: ContinuityProbeStoreErrorCode }

export type CleanupExpiredContinuityProbesResult =
  | {
      ok: true
      expiredOrphansCleared: number
      tombstonesPruned: number
      hasMoreOrphans: boolean
      hasMoreTombstones: boolean
    }
  | { ok: false; code: 'db_unavailable' | 'invalid_input' | 'guard_error' }

interface NormalizedAuth {
  accountId: string
  sessionId: string
  platform: SessionPlatform
  keyEpoch: number
  proofVersion: 1 | 2
}

interface AccountRow {
  id: string
  keyEpoch: number
}

interface ProofRow {
  minimumVersion: number
  generation: number
  keyEpoch: number
}

interface SessionRow {
  id: string
  platform: SessionPlatform
  proofVersion: number
  keyEpoch: number
  revokedAt: Date | null
  expiresAt: Date
}

interface AttemptRow {
  id: string
  assignmentId: number
  targetKeyEpoch: number
  challenge: string
  probeObjectToken: string
  status: ContinuityAttemptStatus
  deadlineAt: Date
}

interface AssignmentRow {
  id: number
  outcome: string
  currentAttemptId: string | null
}

interface ProbeMetaRow {
  blobCleared: number
  objectGeneration: number
  keyEpoch: number
  committedGeneration: number
  state: ContinuityProbeRecordState
  writeSessionId: string
  writtenAt: Date
  readSessionId: string | null
  readAt: Date | null
  readCount: number
  deleteSessionId: string | null
  deletedAt: Date | null
  postDeleteAbsenceConfirmedAt: Date | null
  expiresAt: Date
  expiredAt: Date | null
}

interface ProbeFullRow extends ProbeMetaRow {
  blobB64: string | null
}

export const isPositiveSafeGeneration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1

const isSafeTimestampMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isSessionPlatform = (value: unknown): value is SessionPlatform =>
  typeof value === 'string' &&
  (SESSION_PLATFORMS as readonly string[]).includes(value)

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  let diff = a.byteLength ^ b.byteLength
  const len = Math.max(a.byteLength, b.byteLength)
  for (let i = 0; i < len; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  }
  return diff === 0
}

const parseTrustedAuth = (auth: unknown): NormalizedAuth | null => {
  if (!auth || typeof auth !== 'object') return null
  const candidate = auth as Partial<AccountAuth>
  if (
    !isValidAccountId(candidate.accountId) ||
    !isValidAccountId(candidate.sessionId) ||
    !isSessionPlatform(candidate.platform) ||
    !isKeyEpoch(candidate.keyEpoch)
  ) {
    return null
  }
  if (candidate.proofVersion !== undefined && candidate.proofVersion !== 2) {
    return null
  }
  return {
    accountId: candidate.accountId,
    sessionId: candidate.sessionId,
    platform: candidate.platform,
    keyEpoch: candidate.keyEpoch,
    proofVersion: candidate.proofVersion === 2 ? 2 : 1,
  }
}

const validateBindingInput = (
  input: ContinuityProbeBindingInput & { now?: number }
): ContinuityProbeStoreErrorCode | null => {
  if (!isMigrationVersionV2(input.migrationVersion)) {
    return 'unsupported_migration_version'
  }
  if (
    !isAttemptId(input.attemptId) ||
    !isChallengeToken(input.challenge) ||
    !isProbeObjectToken(input.probeObjectToken)
  ) {
    return 'invalid_input'
  }
  if (input.now !== undefined && !isSafeTimestampMs(input.now)) {
    return 'invalid_input'
  }
  return null
}

const validDeletion = (row: ProbeMetaRow): boolean =>
  row.state === 'deleted' && row.blobCleared === 1 &&
  row.deletedAt != null && row.deleteSessionId != null

const toReceipt = (row: ProbeMetaRow): ContinuityProbeReceipt => ({
  objectGeneration: row.objectGeneration,
  state: row.state,
  keyEpoch: row.keyEpoch,
  committedGeneration: row.committedGeneration,
  writtenAt: row.writtenAt.getTime(),
  distinctSessionReadObserved: row.readAt != null && row.readSessionId != null,
  readAt: row.readAt ? row.readAt.getTime() : null,
  deletedObserved: validDeletion(row),
  deletedAt: validDeletion(row) && row.deletedAt ? row.deletedAt.getTime() : null,
  postDeleteAbsenceConfirmed:
    validDeletion(row) && row.postDeleteAbsenceConfirmedAt != null,
  postDeleteAbsenceConfirmedAt:
    validDeletion(row) && row.postDeleteAbsenceConfirmedAt
      ? row.postDeleteAbsenceConfirmedAt.getTime()
      : null,
  expiresAt: row.expiresAt.getTime(),
  expiredAt: row.expiredAt ? row.expiredAt.getTime() : null,
})

// Single-table PK/unique-index queries used inside atomic `db.batch(...)` so
// D1's object-keyed batch result format can never suffer duplicate column name
// collisions across joined tables.

// Recovery remains available to suspended accounts, as it does for backups.
const accountRowQuery = (db: ContinuityDb, accountId: string) =>
  db
    .select({
      id: accounts.id,
      keyEpoch: accounts.keyEpoch,
    })
    .from(accounts)
    .where(eq(accounts.id, accountId))

const proofRowQuery = (db: ContinuityDb, accountId: string) =>
  db
    .select({
      minimumVersion: accountProofs.minimumVersion,
      generation: accountProofs.generation,
      keyEpoch: accountProofs.keyEpoch,
    })
    .from(accountProofs)
    .where(eq(accountProofs.accountId, accountId))

const sessionRowQuery = (
  db: ContinuityDb,
  accountId: string,
  sessionId: string
) =>
  db
    .select({
      id: accountSessions.id,
      platform: accountSessions.platform,
      proofVersion: accountSessions.proofVersion,
      keyEpoch: accountSessions.keyEpoch,
      revokedAt: accountSessions.revokedAt,
      expiresAt: accountSessions.expiresAt,
    })
    .from(accountSessions)
    .where(
      and(
        eq(accountSessions.id, sessionId),
        eq(accountSessions.accountId, accountId)
      )
    )

const attemptRowQuery = (
  db: ContinuityDb,
  accountId: string,
  attemptId: string
) =>
  db
    .select({
      id: continuityAttempts.id,
      assignmentId: continuityAttempts.assignmentId,
      targetKeyEpoch: continuityAttempts.targetKeyEpoch,
      challenge: continuityAttempts.challenge,
      probeObjectToken: continuityAttempts.probeObjectToken,
      status: continuityAttempts.status,
      deadlineAt: continuityAttempts.deadlineAt,
    })
    .from(continuityAttempts)
    .where(
      and(
        eq(continuityAttempts.id, attemptId),
        eq(continuityAttempts.accountId, accountId),
        eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
    )

const assignmentRowQuery = (db: ContinuityDb, accountId: string) =>
  db
    .select({
      id: continuityAssignments.id,
      outcome: continuityAssignments.outcome,
      currentAttemptId: continuityAssignments.currentAttemptId,
    })
    .from(continuityAssignments)
    .where(
      and(
        eq(continuityAssignments.accountId, accountId),
        eq(
          continuityAssignments.migrationVersion,
          CONTINUITY_MIGRATION_VERSION
        )
      )
    )

const probeMetaRowQuery = (
  db: ContinuityDb,
  accountId: string,
  attemptId: string
) =>
  db
    .select({
      objectGeneration: continuityProbes.objectGeneration,
      keyEpoch: continuityProbes.keyEpoch,
      committedGeneration: continuityProbes.committedGeneration,
      state: continuityProbes.state,
      blobCleared: sql<number>`(${continuityProbes.blobB64} IS NULL AND ${continuityProbes.blobSize} IS NULL)`.as('blob_cleared'),
      writeSessionId: continuityProbes.writeSessionId,
      writtenAt: continuityProbes.writtenAt,
      readSessionId: continuityProbes.readSessionId,
      readAt: continuityProbes.readAt,
      readCount: continuityProbes.readCount,
      deleteSessionId: continuityProbes.deleteSessionId,
      deletedAt: continuityProbes.deletedAt,
      postDeleteAbsenceConfirmedAt:
        continuityProbes.postDeleteAbsenceConfirmedAt,
      expiresAt: continuityProbes.expiresAt,
      expiredAt: continuityProbes.expiredAt,
    })
    .from(continuityProbes)
    .where(
      and(
        eq(continuityProbes.attemptId, attemptId),
        eq(continuityProbes.accountId, accountId),
        eq(continuityProbes.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
    )

const probeFullRowQuery = (
  db: ContinuityDb,
  accountId: string,
  attemptId: string
) =>
  db
    .select({
      objectGeneration: continuityProbes.objectGeneration,
      keyEpoch: continuityProbes.keyEpoch,
      committedGeneration: continuityProbes.committedGeneration,
      state: continuityProbes.state,
      blobCleared: sql<number>`(${continuityProbes.blobB64} IS NULL AND ${continuityProbes.blobSize} IS NULL)`.as('blob_cleared'),
      blobB64: continuityProbes.blobB64,
      writeSessionId: continuityProbes.writeSessionId,
      writtenAt: continuityProbes.writtenAt,
      readSessionId: continuityProbes.readSessionId,
      readAt: continuityProbes.readAt,
      readCount: continuityProbes.readCount,
      deleteSessionId: continuityProbes.deleteSessionId,
      deletedAt: continuityProbes.deletedAt,
      postDeleteAbsenceConfirmedAt:
        continuityProbes.postDeleteAbsenceConfirmedAt,
      expiresAt: continuityProbes.expiresAt,
      expiredAt: continuityProbes.expiredAt,
    })
    .from(continuityProbes)
    .where(
      and(
        eq(continuityProbes.attemptId, attemptId),
        eq(continuityProbes.accountId, accountId),
        eq(continuityProbes.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
    )

const evaluateAuthority = (
  accountRow: AccountRow | undefined,
  proofRow: ProofRow | undefined,
  sessionRow: SessionRow | undefined,
  auth: NormalizedAuth,
  now: number
):
  | { ok: true; committedGeneration: number }
  | { ok: false; code: 'unauthorized' | 'upgrade_required' } => {
  if (!accountRow || !sessionRow) {
    return { ok: false, code: 'unauthorized' }
  }
  if (
    sessionRow.platform !== auth.platform ||
    sessionRow.revokedAt != null ||
    sessionRow.expiresAt.getTime() <= now
  ) {
    return { ok: false, code: 'unauthorized' }
  }
  if (sessionRow.proofVersion !== auth.proofVersion) {
    return { ok: false, code: 'unauthorized' }
  }
  if (!proofRow) {
    return { ok: false, code: 'unauthorized' }
  }
  if (sessionRow.proofVersion < proofRow.minimumVersion) {
    return { ok: false, code: 'upgrade_required' }
  }
  if (proofRow.minimumVersion !== 2 || sessionRow.proofVersion !== 2) {
    return { ok: false, code: 'unauthorized' }
  }
  if (
    !isPositiveSafeGeneration(proofRow.generation) ||
    accountRow.keyEpoch !== auth.keyEpoch ||
    proofRow.keyEpoch !== accountRow.keyEpoch ||
    sessionRow.keyEpoch !== accountRow.keyEpoch
  ) {
    return { ok: false, code: 'unauthorized' }
  }
  return { ok: true, committedGeneration: proofRow.generation }
}

const evaluateAttemptBinding = (
  attemptRow: AttemptRow | undefined,
  assignmentRow: AssignmentRow | undefined,
  auth: NormalizedAuth,
  input: ContinuityProbeBindingInput,
  now: number
): ContinuityProbeStoreErrorCode | null => {
  if (!attemptRow || !assignmentRow || assignmentRow.id !== attemptRow.assignmentId) {
    return 'attempt_not_found'
  }
  // Always run both constant-time checks unconditionally to avoid short-circuit oracles.
  const challengeOk = timingSafeEqual(input.challenge, attemptRow.challenge)
  const tokenOk = timingSafeEqual(
    input.probeObjectToken,
    attemptRow.probeObjectToken
  )
  if (!challengeOk) return 'invalid_challenge'
  if (!tokenOk) return 'probe_object_mismatch'
  if (attemptRow.targetKeyEpoch !== auth.keyEpoch) return 'epoch_mismatch'
  if (assignmentRow.currentAttemptId !== attemptRow.id) return 'stale_attempt'
  if (attemptRow.status === 'timed_out') return 'attempt_timed_out'
  if (attemptRow.status !== 'started' && attemptRow.status !== 'verifying') {
    return 'attempt_terminal'
  }
  if (assignmentRow.outcome === 'pre_existing_issue') return 'attempt_terminal'
  if (now >= attemptRow.deadlineAt.getTime()) return 'attempt_timed_out'
  return null
}

/**
 * Transactional SQL predicate enforcing live committed v2 session authority,
 * exact epoch, committed proof generation, live current assignment + attempt,
 * deadline, and exact challenge + probeObjectToken inside D1 write/read
 * statements.
 */
const liveProbeAuthoritySql = (
  auth: NormalizedAuth,
  input: ContinuityProbeBindingInput,
  now: number
) => sql`EXISTS (
  SELECT 1
  FROM ${accounts} AS a
  INNER JOIN ${accountProofs} AS p
    ON p.account_id = a.id
  INNER JOIN ${accountSessions} AS s
    ON s.account_id = a.id
  INNER JOIN ${continuityAttempts} AS att
    ON att.account_id = a.id
  INNER JOIN ${continuityAssignments} AS asg
    ON asg.id = att.assignment_id
  WHERE a.id = ${continuityProbes.accountId}
    AND a.id = ${auth.accountId}
    AND a.key_epoch = ${auth.keyEpoch}
    AND a.key_epoch = ${continuityProbes.keyEpoch}
    AND p.minimum_version = 2
    AND p.key_epoch = a.key_epoch
    AND p.generation >= 1
    AND p.generation = ${continuityProbes.committedGeneration}
    AND s.id = ${auth.sessionId}
    AND s.platform = ${auth.platform}
    AND s.proof_version = 2
    AND s.key_epoch = a.key_epoch
    AND s.revoked_at IS NULL
    AND s.expires_at > ${now}
    AND att.id = ${continuityProbes.attemptId}
    AND att.id = ${input.attemptId}
    AND att.migration_version = ${CONTINUITY_MIGRATION_VERSION}
    AND att.target_key_epoch = a.key_epoch
    AND att.challenge = ${input.challenge}
    AND att.probe_object_token = ${input.probeObjectToken}
    AND att.status IN ('started', 'verifying')
    AND att.deadline_at > ${now}
    AND asg.account_id = a.id
    AND asg.migration_version = ${CONTINUITY_MIGRATION_VERSION}
    AND asg.current_attempt_id = att.id
    AND asg.outcome != 'pre_existing_issue'
)`

/**
 * Runs the authority + timing-safe binding precheck before touching any SQL
 * comparison on `challenge` / `probe_object_token`, preventing timing oracles
 * while every subsequent mutation/read re-enforces all guards transactionally.
 */
const precheckAuthorityAndTokens = async (
  db: ContinuityDb,
  auth: NormalizedAuth,
  input: ContinuityProbeBindingInput,
  now: number
): Promise<ContinuityProbeStoreErrorCode | null> => {
  const [accounts, proofs, sessions, attempts, assignments] = await db.batch([
    accountRowQuery(db, auth.accountId),
    proofRowQuery(db, auth.accountId),
    sessionRowQuery(db, auth.accountId, auth.sessionId),
    attemptRowQuery(db, auth.accountId, input.attemptId),
    assignmentRowQuery(db, auth.accountId),
  ])
  const authCheck = evaluateAuthority(accounts[0], proofs[0], sessions[0], auth, now)
  if (!authCheck.ok) return authCheck.code
  return evaluateAttemptBinding(attempts[0], assignments[0], auth, input, now)
}

/**
 * Stores one immutable encrypted probe blob (`1..4096` bytes) bound to the
 * live committed v2 session, account, epoch, committed generation, live
 * current assignment + attempt, deadline, challenge, and probeObjectToken.
 *
 * - Assigns a strictly positive monotonic `objectGeneration` (>= 1).
 * - Identical retry from the same write session while active is idempotent.
 * - Different blob data or a different write session fails with `probe_conflict`.
 * - Any PUT after delete or orphan expiry fails with `probe_already_deleted`.
 */
export const putContinuityProbe = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  input: PutContinuityProbeInput
): Promise<PutContinuityProbeResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const bindingErr = validateBindingInput(input)
  if (bindingErr) return { ok: false, code: bindingErr }
  if (!(input.blob instanceof Uint8Array)) {
    return { ok: false, code: 'invalid_input' }
  }
  if (input.blob.byteLength < CONTINUITY_PROBE_MIN_BYTES) {
    return { ok: false, code: 'invalid_input' }
  }
  if (input.blob.byteLength > CONTINUITY_PROBE_MAX_BYTES) {
    return { ok: false, code: 'blob_too_large' }
  }
  const orphanTtlMs =
    input.orphanTtlMs ?? CONTINUITY_PROBE_STORE_DEFAULTS.defaultOrphanTtlMs
  if (
    !Number.isSafeInteger(orphanTtlMs) ||
    orphanTtlMs < CONTINUITY_PROBE_STORE_DEFAULTS.minOrphanTtlMs ||
    orphanTtlMs > CONTINUITY_PROBE_STORE_DEFAULTS.maxOrphanTtlMs
  ) {
    return { ok: false, code: 'invalid_input' }
  }
  const normalizedAuth = parseTrustedAuth(auth)
  if (!normalizedAuth) return { ok: false, code: 'unauthorized' }

  const now = input.now ?? Date.now()
  const maxExpiresAt = now + orphanTtlMs
  const blobCopy = new Uint8Array(input.blob)
  const blobB64 = bytesToBase64Url(blobCopy)
  const blobSize = blobCopy.byteLength
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const preErr = await precheckAuthorityAndTokens(
      db,
      normalizedAuth,
      input,
      now
    )
    if (preErr) return { ok: false, code: preErr }

    // Atomic transactional insert + in-transaction snapshot.
    // All 19 columns of `continuity_probes` in schema order.
    const insertStmt = db.insert(continuityProbes).select(
      sql`SELECT
          NULL,
          att.id,
          a.id,
          ${CONTINUITY_MIGRATION_VERSION},
          a.key_epoch,
          p.generation,
          'active',
          ${blobB64},
          ${blobSize},
          s.id,
          ${now},
          NULL,
          NULL,
          0,
          NULL,
          NULL,
          NULL,
          MIN(att.deadline_at, ${maxExpiresAt}),
          NULL
        FROM ${accounts} AS a
        INNER JOIN ${accountProofs} AS p
          ON p.account_id = a.id
        INNER JOIN ${accountSessions} AS s
          ON s.account_id = a.id
        INNER JOIN ${continuityAttempts} AS att
          ON att.account_id = a.id
        INNER JOIN ${continuityAssignments} AS asg
          ON asg.id = att.assignment_id
        WHERE a.id = ${normalizedAuth.accountId}
          AND a.key_epoch = ${normalizedAuth.keyEpoch}
          AND p.minimum_version = 2
          AND p.key_epoch = a.key_epoch
          AND p.generation >= 1
          AND s.id = ${normalizedAuth.sessionId}
          AND s.platform = ${normalizedAuth.platform}
          AND s.proof_version = 2
          AND s.key_epoch = a.key_epoch
          AND s.revoked_at IS NULL
          AND s.expires_at > ${now}
          AND att.id = ${input.attemptId}
          AND att.migration_version = ${CONTINUITY_MIGRATION_VERSION}
          AND att.target_key_epoch = a.key_epoch
          AND att.challenge = ${input.challenge}
          AND att.probe_object_token = ${input.probeObjectToken}
          AND att.status IN ('started', 'verifying')
          AND att.deadline_at > ${now}
          AND asg.account_id = a.id
          AND asg.migration_version = ${CONTINUITY_MIGRATION_VERSION}
          AND asg.current_attempt_id = att.id
          AND asg.outcome != 'pre_existing_issue'
        ON CONFLICT (attempt_id) DO NOTHING`
    )

    const [
      insertRes,
      accountRows,
      proofRows,
      sessionRows,
      attemptRows,
      assignmentRows,
      probeRows,
    ] = await db.batch([
      insertStmt,
      accountRowQuery(db, normalizedAuth.accountId),
      proofRowQuery(db, normalizedAuth.accountId),
      sessionRowQuery(db, normalizedAuth.accountId, normalizedAuth.sessionId),
      attemptRowQuery(db, normalizedAuth.accountId, input.attemptId),
      assignmentRowQuery(db, normalizedAuth.accountId),
      probeFullRowQuery(db, normalizedAuth.accountId, input.attemptId),
    ])

    const probeRow: ProbeFullRow | undefined = probeRows[0]

    if (batchChanges(insertRes) === 1) {
      if (!probeRow) return { ok: false, code: 'guard_error' }
      return {
        ok: true,
        deduplicated: false,
        objectGeneration: probeRow.objectGeneration,
        receipt: toReceipt(probeRow),
      }
    }

    const authCheck = evaluateAuthority(
      accountRows[0],
      proofRows[0],
      sessionRows[0],
      normalizedAuth,
      now
    )
    if (!authCheck.ok) return { ok: false, code: authCheck.code }
    const attemptErr = evaluateAttemptBinding(
      attemptRows[0],
      assignmentRows[0],
      normalizedAuth,
      input,
      now
    )
    if (attemptErr) return { ok: false, code: attemptErr }

    if (!probeRow) return { ok: false, code: 'guard_error' }
    if (probeRow.state === 'deleted' || probeRow.state === 'expired') {
      return { ok: false, code: 'probe_already_deleted' }
    }
    if (probeRow.expiresAt.getTime() <= now) {
      return { ok: false, code: 'probe_expired' }
    }
    if (probeRow.keyEpoch !== normalizedAuth.keyEpoch) {
      return { ok: false, code: 'epoch_mismatch' }
    }
    if (probeRow.committedGeneration !== authCheck.committedGeneration) {
      return { ok: false, code: 'committed_generation_mismatch' }
    }
    if (probeRow.writeSessionId !== normalizedAuth.sessionId) {
      return { ok: false, code: 'probe_conflict' }
    }
    if (
      probeRow.blobB64 == null ||
      !sameBytes(base64ToBytes(probeRow.blobB64), blobCopy)
    ) {
      return { ok: false, code: 'probe_conflict' }
    }

    return {
      ok: true,
      deduplicated: true,
      objectGeneration: probeRow.objectGeneration,
      receipt: toReceipt(probeRow),
    }
  } catch (error) {
    captureFailure(error, 'continuity/probeStore/put')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Fetches an active encrypted probe for verification OR confirms post-delete
 * absence.
 *
 * - Active verification GET requires a distinct live v2 session
 *   (`auth.sessionId !== writeSessionId`), matching committed generation, and
 *   matching positive safe `objectGeneration`. Records only the objective
 *   distinct-session read receipt (NEVER infers plaintext match).
 * - The writer or deleter may confirm deletion by generation. After a crash,
 *   a fresh authorized session may resume cleanup without a generation.
 *   A verification read racing DELETE never doubles as that cleanup check.
 * - No prior PUT means no deletion receipt. A specific generation must exist.
 */
export const getContinuityProbe = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  input: GetContinuityProbeInput
): Promise<GetContinuityProbeResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const bindingErr = validateBindingInput(input)
  if (bindingErr) return { ok: false, code: bindingErr }
  if (
    input.objectGeneration !== undefined &&
    !isPositiveSafeGeneration(input.objectGeneration)
  ) {
    return { ok: false, code: 'invalid_input' }
  }
  const normalizedAuth = parseTrustedAuth(auth)
  if (!normalizedAuth) return { ok: false, code: 'unauthorized' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)
  const guardSql = liveProbeAuthoritySql(normalizedAuth, input, now)
  const expectedGeneration = input.objectGeneration ?? null

  try {
    const preErr = await precheckAuthorityAndTokens(
      db,
      normalizedAuth,
      input,
      now
    )
    if (preErr) return { ok: false, code: preErr }

    const verifyReadStmt = db
      .update(continuityProbes)
      .set({
        readSessionId: sql`COALESCE(${continuityProbes.readSessionId}, ${normalizedAuth.sessionId})`,
        readAt: sql`COALESCE(${continuityProbes.readAt}, ${now})`,
        readCount: sql`${continuityProbes.readCount} + 1`,
      })
      .where(
        and(
          eq(continuityProbes.attemptId, input.attemptId),
          eq(continuityProbes.accountId, normalizedAuth.accountId),
          eq(continuityProbes.migrationVersion, CONTINUITY_MIGRATION_VERSION),
          eq(continuityProbes.state, 'active'),
          sql`${continuityProbes.blobB64} IS NOT NULL`,
          sql`${continuityProbes.expiresAt} > ${now}`,
          sql`${continuityProbes.writeSessionId} != ${normalizedAuth.sessionId}`,
          expectedGeneration != null
            ? eq(continuityProbes.objectGeneration, expectedGeneration)
            : sql`0`,
          guardSql
        )
      )

    const confirmAbsenceStmt = db
      .update(continuityProbes)
      .set({
        postDeleteAbsenceConfirmedAt: sql`COALESCE(${continuityProbes.postDeleteAbsenceConfirmedAt}, ${now})`,
      })
      .where(
        and(
          eq(continuityProbes.attemptId, input.attemptId),
          eq(continuityProbes.accountId, normalizedAuth.accountId),
          eq(continuityProbes.migrationVersion, CONTINUITY_MIGRATION_VERSION),
          eq(continuityProbes.state, 'deleted'),
          sql`${continuityProbes.blobB64} IS NULL`,
          sql`${continuityProbes.blobSize} IS NULL`,
          sql`${continuityProbes.deletedAt} IS NOT NULL`,
          sql`${continuityProbes.deleteSessionId} IS NOT NULL`,
          expectedGeneration == null
            ? sql`1`
            : sql`(${continuityProbes.writeSessionId} = ${normalizedAuth.sessionId} OR ${continuityProbes.deleteSessionId} = ${normalizedAuth.sessionId})`,
          expectedGeneration != null
            ? eq(continuityProbes.objectGeneration, expectedGeneration)
            : sql`1`,
          guardSql
        )
      )

    const [
      verifyRes,
      confirmRes,
      accountRows,
      proofRows,
      sessionRows,
      attemptRows,
      assignmentRows,
      probeRows,
    ] = await db.batch([
      verifyReadStmt,
      confirmAbsenceStmt,
      accountRowQuery(db, normalizedAuth.accountId),
      proofRowQuery(db, normalizedAuth.accountId),
      sessionRowQuery(db, normalizedAuth.accountId, normalizedAuth.sessionId),
      attemptRowQuery(db, normalizedAuth.accountId, input.attemptId),
      assignmentRowQuery(db, normalizedAuth.accountId),
      probeFullRowQuery(db, normalizedAuth.accountId, input.attemptId),
    ])

    const probeRow: ProbeFullRow | undefined = probeRows[0]

    if (batchChanges(verifyRes) === 1) {
      if (!probeRow || probeRow.blobB64 == null) {
        return { ok: false, code: 'guard_error' }
      }
      return {
        ok: true,
        found: true,
        blob: base64ToBytes(probeRow.blobB64),
        objectGeneration: probeRow.objectGeneration,
        receipt: toReceipt(probeRow),
      }
    }

    if (batchChanges(confirmRes) === 1) {
      if (!probeRow || !validDeletion(probeRow) || !probeRow.postDeleteAbsenceConfirmedAt) {
        return { ok: false, code: 'guard_error' }
      }
      return {
        ok: true,
        found: false,
        absenceConfirmed: true,
        objectGeneration: probeRow.objectGeneration,
        receipt: toReceipt(probeRow),
      }
    }

    const authCheck = evaluateAuthority(
      accountRows[0],
      proofRows[0],
      sessionRows[0],
      normalizedAuth,
      now
    )
    if (!authCheck.ok) return { ok: false, code: authCheck.code }
    const attemptErr = evaluateAttemptBinding(
      attemptRows[0],
      assignmentRows[0],
      normalizedAuth,
      input,
      now
    )
    if (attemptErr) return { ok: false, code: attemptErr }

    if (!probeRow) {
      if (expectedGeneration != null) return { ok: false, code: 'generation_mismatch' }
      return {
        ok: true,
        found: false,
        absenceConfirmed: false,
        objectGeneration: null,
        receipt: null,
      }
    }

    if (probeRow.keyEpoch !== normalizedAuth.keyEpoch) {
      return { ok: false, code: 'epoch_mismatch' }
    }
    if (probeRow.committedGeneration !== authCheck.committedGeneration) {
      return { ok: false, code: 'committed_generation_mismatch' }
    }

    if (probeRow.state === 'expired') return { ok: false, code: 'probe_expired' }
    if (probeRow.state === 'deleted') {
      if (!validDeletion(probeRow)) return { ok: false, code: 'guard_error' }
      if (
        expectedGeneration != null &&
        probeRow.objectGeneration !== expectedGeneration
      ) {
        return { ok: false, code: 'generation_mismatch' }
      }
      return {
        ok: true,
        found: false,
        absenceConfirmed: false,
        objectGeneration: probeRow.objectGeneration,
        receipt: toReceipt(probeRow),
      }
    }

    if (probeRow.expiresAt.getTime() <= now) {
      return { ok: false, code: 'probe_expired' }
    }
    if (probeRow.writeSessionId === normalizedAuth.sessionId) {
      return { ok: false, code: 'same_session_read_forbidden' }
    }
    if (
      expectedGeneration == null ||
      probeRow.objectGeneration !== expectedGeneration
    ) {
      return { ok: false, code: 'generation_mismatch' }
    }
    return { ok: false, code: 'guard_error' }
  } catch (error) {
    captureFailure(error, 'continuity/probeStore/get')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Deletes an active encrypted probe blob, wipes ciphertext (`blob_b64 = NULL`),
 * leaves a tombstone preventing resurrection, and records the objective delete
 * receipt.
 *
 * - Allowed while rollout is paused and after interruption (before any GET or
 *   from another live v2 session of the same account, epoch, and committed
 *   generation, with or without `objectGeneration`).
 * - Idempotent on repeated DELETE after an explicit delete (preserves original
 *   delete receipt).
 * - If no probe was ever written, returns `deleted: false, receipt: null`
 *   without creating any probe receipt.
 * - Refuses wrong `objectGeneration`, expired probes, revoked sessions, or
 *   mismatched committed generation/epoch/attempt/tokens.
 */
export const deleteContinuityProbe = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  input: DeleteContinuityProbeInput
): Promise<DeleteContinuityProbeResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const bindingErr = validateBindingInput(input)
  if (bindingErr) return { ok: false, code: bindingErr }
  if (
    input.objectGeneration !== undefined &&
    !isPositiveSafeGeneration(input.objectGeneration)
  ) {
    return { ok: false, code: 'invalid_input' }
  }
  const normalizedAuth = parseTrustedAuth(auth)
  if (!normalizedAuth) return { ok: false, code: 'unauthorized' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)
  const guardSql = liveProbeAuthoritySql(normalizedAuth, input, now)
  const expectedGeneration = input.objectGeneration ?? null

  try {
    const preErr = await precheckAuthorityAndTokens(
      db,
      normalizedAuth,
      input,
      now
    )
    if (preErr) return { ok: false, code: preErr }

    const deleteStmt = db
      .update(continuityProbes)
      .set({
        state: 'deleted',
        blobB64: null,
        blobSize: null,
        deleteSessionId: normalizedAuth.sessionId,
        deletedAt: new Date(now),
      })
      .where(
        and(
          eq(continuityProbes.attemptId, input.attemptId),
          eq(continuityProbes.accountId, normalizedAuth.accountId),
          eq(continuityProbes.migrationVersion, CONTINUITY_MIGRATION_VERSION),
          eq(continuityProbes.state, 'active'),
          sql`${continuityProbes.expiresAt} > ${now}`,
          expectedGeneration != null
            ? eq(continuityProbes.objectGeneration, expectedGeneration)
            : sql`1`,
          guardSql
        )
      )

    const [
      deleteRes,
      accountRows,
      proofRows,
      sessionRows,
      attemptRows,
      assignmentRows,
      probeRows,
    ] = await db.batch([
      deleteStmt,
      accountRowQuery(db, normalizedAuth.accountId),
      proofRowQuery(db, normalizedAuth.accountId),
      sessionRowQuery(db, normalizedAuth.accountId, normalizedAuth.sessionId),
      attemptRowQuery(db, normalizedAuth.accountId, input.attemptId),
      assignmentRowQuery(db, normalizedAuth.accountId),
      probeMetaRowQuery(db, normalizedAuth.accountId, input.attemptId),
    ])

    const probeRow: ProbeMetaRow | undefined = probeRows[0]

    if (batchChanges(deleteRes) === 1) {
      if (!probeRow || !validDeletion(probeRow)) return { ok: false, code: 'guard_error' }
      return {
        ok: true,
        deleted: true,
        deduplicated: false,
        objectGeneration: probeRow.objectGeneration,
        receipt: toReceipt(probeRow),
      }
    }

    const authCheck = evaluateAuthority(
      accountRows[0],
      proofRows[0],
      sessionRows[0],
      normalizedAuth,
      now
    )
    if (!authCheck.ok) return { ok: false, code: authCheck.code }
    const attemptErr = evaluateAttemptBinding(
      attemptRows[0],
      assignmentRows[0],
      normalizedAuth,
      input,
      now
    )
    if (attemptErr) return { ok: false, code: attemptErr }

    if (!probeRow) {
      if (expectedGeneration != null) return { ok: false, code: 'generation_mismatch' }
      return {
        ok: true,
        deleted: false,
        deduplicated: false,
        objectGeneration: null,
        receipt: null,
      }
    }

    if (probeRow.keyEpoch !== normalizedAuth.keyEpoch) {
      return { ok: false, code: 'epoch_mismatch' }
    }
    if (probeRow.committedGeneration !== authCheck.committedGeneration) {
      return { ok: false, code: 'committed_generation_mismatch' }
    }
    if (probeRow.state === 'expired') return { ok: false, code: 'probe_expired' }
    if (probeRow.state === 'deleted') {
      if (!validDeletion(probeRow)) return { ok: false, code: 'guard_error' }
      if (
        expectedGeneration != null &&
        probeRow.objectGeneration !== expectedGeneration
      ) {
        return { ok: false, code: 'generation_mismatch' }
      }
      return {
        ok: true,
        deleted: true,
        deduplicated: true,
        objectGeneration: probeRow.objectGeneration,
        receipt: toReceipt(probeRow),
      }
    }
    if (probeRow.expiresAt.getTime() <= now) {
      return { ok: false, code: 'probe_expired' }
    }
    if (
      expectedGeneration != null &&
      probeRow.objectGeneration !== expectedGeneration
    ) {
      return { ok: false, code: 'generation_mismatch' }
    }
    return { ok: false, code: 'guard_error' }
  } catch (error) {
    captureFailure(error, 'continuity/probeStore/delete')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Internal read-only inspection of the objective probe receipt for a live
 * attempt without ever reading or returning ciphertext, tokens, keys, or
 * fingerprints.
 */
export const readContinuityProbeReceipt = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  input: ReadContinuityProbeReceiptInput
): Promise<ReadContinuityProbeReceiptResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const bindingErr = validateBindingInput(input)
  if (bindingErr) return { ok: false, code: bindingErr }
  const normalizedAuth = parseTrustedAuth(auth)
  if (!normalizedAuth) return { ok: false, code: 'unauthorized' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const [
      accountRows,
      proofRows,
      sessionRows,
      attemptRows,
      assignmentRows,
      probeRows,
    ] = await db.batch([
      accountRowQuery(db, normalizedAuth.accountId),
      proofRowQuery(db, normalizedAuth.accountId),
      sessionRowQuery(db, normalizedAuth.accountId, normalizedAuth.sessionId),
      attemptRowQuery(db, normalizedAuth.accountId, input.attemptId),
      assignmentRowQuery(db, normalizedAuth.accountId),
      probeMetaRowQuery(db, normalizedAuth.accountId, input.attemptId),
    ])

    const authCheck = evaluateAuthority(
      accountRows[0],
      proofRows[0],
      sessionRows[0],
      normalizedAuth,
      now
    )
    if (!authCheck.ok) return { ok: false, code: authCheck.code }
    const attemptErr = evaluateAttemptBinding(
      attemptRows[0],
      assignmentRows[0],
      normalizedAuth,
      input,
      now
    )
    if (attemptErr) return { ok: false, code: attemptErr }

    const probeRow: ProbeMetaRow | undefined = probeRows[0]
    if (!probeRow) return { ok: true, receipt: null }
    if (probeRow.keyEpoch !== normalizedAuth.keyEpoch) {
      return { ok: false, code: 'epoch_mismatch' }
    }
    if (probeRow.committedGeneration !== authCheck.committedGeneration) {
      return { ok: false, code: 'committed_generation_mismatch' }
    }
    if (probeRow.state === 'deleted' && !validDeletion(probeRow)) {
      return { ok: false, code: 'guard_error' }
    }
    return { ok: true, receipt: toReceipt(probeRow) }
  } catch (error) {
    captureFailure(error, 'continuity/probeStore/readReceipt')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Bounded orphan-expiry and tombstone cleanup primitive, invoked once per
 * hourly `maintainContinuity` run (even while paused).
 *
 * 1. Sweeps up to `limit` active probes whose `expires_at <= now` OR whose
 *    attempt is no longer live/current (`status NOT IN ('started', 'verifying')`,
 *    `deadline_at <= now`, or superseded): wipes ciphertext (`blob_b64 = NULL`,
 *    `blob_size = NULL`), marks `state = 'expired'`, and sets `expired_at`.
 *    NEVER records a delete receipt (`deleted_at` / `delete_session_id` stay NULL).
 * 2. Optionally prunes up to `limit` already-cleaned tombstones (`deleted` /
 *    `expired` with `blob_b64 IS NULL`) whose attempt is non-live/past-deadline
 *    and whose cleanup timestamp is older than `tombstoneRetentionMs`.
 *
 * Returns aggregate counts only — zero identifiers, ciphertext, or tokens.
 */
export const cleanupExpiredContinuityProbes = async (
  env: ContinuityEnv,
  options: CleanupExpiredContinuityProbesOptions = {}
): Promise<CleanupExpiredContinuityProbesResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const now = options.now ?? Date.now()
  if (!isSafeTimestampMs(now)) return { ok: false, code: 'invalid_input' }

  const limit =
    options.limit ?? CONTINUITY_PROBE_STORE_DEFAULTS.defaultCleanupLimit
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > CONTINUITY_PROBE_STORE_DEFAULTS.maxCleanupLimit
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const tombstoneRetentionMs =
    options.tombstoneRetentionMs === undefined
      ? CONTINUITY_PROBE_STORE_DEFAULTS.defaultTombstoneRetentionMs
      : options.tombstoneRetentionMs
  if (
    tombstoneRetentionMs !== null &&
    (!Number.isSafeInteger(tombstoneRetentionMs) || tombstoneRetentionMs < 0)
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const db = continuityDb(env.ACCOUNTS_DB)
  const nonLiveAttemptSql = sql`EXISTS (
    SELECT 1
    FROM ${continuityAttempts} AS att
    INNER JOIN ${continuityAssignments} AS asg
      ON asg.id = att.assignment_id
    WHERE att.id = p.attempt_id
      AND (
        att.status NOT IN ('started', 'verifying')
        OR att.deadline_at <= ${now}
        OR asg.current_attempt_id IS NOT att.id
        OR asg.outcome = 'pre_existing_issue'
      )
  )`
  const orphanWhereSql = sql`p.state = 'active'
    AND (p.expires_at <= ${now} OR ${nonLiveAttemptSql})`

  try {
    const expireOrphansStmt = db
      .update(continuityProbes)
      .set({
        state: 'expired',
        blobB64: null,
        blobSize: null,
        expiredAt: sql`COALESCE(${continuityProbes.expiredAt}, ${now})`,
      })
      .where(
        sql`${continuityProbes.objectGeneration} IN (
          SELECT p.object_generation
          FROM ${continuityProbes} AS p
          WHERE ${orphanWhereSql}
          ORDER BY p.expires_at ASC, p.object_generation ASC
          LIMIT ${limit}
        )`
      )

    const hasMoreOrphansStmt = db
      .select({ objectGeneration: continuityProbes.objectGeneration })
      .from(continuityProbes)
      .where(
        sql`${continuityProbes.objectGeneration} IN (
          SELECT p.object_generation
          FROM ${continuityProbes} AS p
          WHERE ${orphanWhereSql}
          LIMIT 1
        )`
      )

    if (tombstoneRetentionMs === null) {
      const [expireRes, moreOrphansRows] = await db.batch([
        expireOrphansStmt,
        hasMoreOrphansStmt,
      ])
      return {
        ok: true,
        expiredOrphansCleared: batchChanges(expireRes),
        tombstonesPruned: 0,
        hasMoreOrphans: moreOrphansRows.length > 0,
        hasMoreTombstones: false,
      }
    }

    const tombstoneCutoff = now - tombstoneRetentionMs
    const tombstoneWhereSql = sql`p.state IN ('deleted', 'expired')
      AND p.blob_b64 IS NULL
      AND COALESCE(p.deleted_at, p.expired_at) <= ${tombstoneCutoff}
      AND ${nonLiveAttemptSql}`

    const pruneTombstonesStmt = db.delete(continuityProbes).where(
      sql`${continuityProbes.objectGeneration} IN (
        SELECT p.object_generation
        FROM ${continuityProbes} AS p
        WHERE ${tombstoneWhereSql}
        ORDER BY p.object_generation ASC
        LIMIT ${limit}
      )`
    )

    const hasMoreTombstonesStmt = db
      .select({ objectGeneration: continuityProbes.objectGeneration })
      .from(continuityProbes)
      .where(
        sql`${continuityProbes.objectGeneration} IN (
          SELECT p.object_generation
          FROM ${continuityProbes} AS p
          WHERE ${tombstoneWhereSql}
          LIMIT 1
        )`
      )

    const [expireRes, moreOrphansRows, pruneRes, moreTombstonesRows] =
      await db.batch([
        expireOrphansStmt,
        hasMoreOrphansStmt,
        pruneTombstonesStmt,
        hasMoreTombstonesStmt,
      ])

    return {
      ok: true,
      expiredOrphansCleared: batchChanges(expireRes),
      tombstonesPruned: batchChanges(pruneRes),
      hasMoreOrphans: moreOrphansRows.length > 0,
      hasMoreTombstones: moreTombstonesRows.length > 0,
    }
  } catch (error) {
    captureFailure(error, 'continuity/probeStore/cleanup')
    return { ok: false, code: 'guard_error' }
  }
}
