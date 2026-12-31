import { and, eq, inArray, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { AccountAuth } from '../accounts/auth'
import {
  accountProofs,
  accounts,
  accountSessions,
  SESSION_PLATFORMS,
  type SessionPlatform,
} from '../accounts/schema'
import { timingSafeEqual } from '../crypto'
import { captureFailure } from '../sentry'
import { configuredOwnerAlertSink } from './alerts'
import {
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  isAttemptId,
  isChallengeToken,
  isKeyEpoch,
  isMigrationVersionV2,
  isProbeObjectToken,
  isValidAccountId,
  type ContinuityAssignmentOutcome,
  type ContinuityAttemptStatus,
  type ContinuityCheckStatus,
  type ContinuityDeviceMode,
  type ContinuityEnv,
  type ContinuityOperationOptions,
  type ContinuityPlatform,
  type ContinuityProbeRecordState,
} from './contracts'
import { batchChanges, continuityDb, type ContinuityDb } from './guard'
import {
  insertObservationIfLive,
  probePhaseOrderCondition,
  probePhaseOrderGuardSql,
  promoteAttemptToVerifiedStatements,
  recordConfirmedIncidentAtomic,
} from './observations'
import {
  isPositiveSafeGeneration,
  readContinuityProbeReceipt,
  type ContinuityProbeReceipt,
  type ContinuityProbeStoreErrorCode,
} from './probeStore'
import {
  continuityAssignments,
  continuityAttempts,
  continuityIncidents,
  continuityObservations,
  continuityProbes,
  continuityRolloutState,
} from './schema'

/**
 * Dormant internal API bridge reconciling objective D1 continuity probe
 * receipts (`readContinuityProbeReceipt`) with strictly validated client-local
 * comparison evidence into the existing continuity observation ledger.
 *
 * Security & privacy invariants:
 * - Requires a trusted live committed v2 `AccountAuth` and strictly allowlisted
 *   client evidence (`migrationVersion: 2`, `attemptId`, `challenge`,
 *   `probeObjectToken`, `localComparison: 'matched' | 'mismatch' | 'incomplete'`,
 *   and public per-account `objectGeneration` = `attempt.attemptNumber`).
 * - Rejects raw device-provided booleans for service outcomes and any
 *   unexpected fields. Never accepts or returns raw D1 autoincrement IDs
 *   (`continuity_probes.object_generation`, `continuity_assignments.id`,
 *   `continuity_incidents.id`).
 * - Resolves the objective service receipt through `readContinuityProbeReceipt`
 *   and re-binds EVERY ledger mutation atomically inside a single `db.batch`
 *   transaction against the same live current account, committed v2 proof floor
 *   + generation, live non-revoked v2 session, key epoch, live current
 *   (non-superseded) attempt, challenge, probeObjectToken, attemptNumber, and
 *   objective probe receipt to eliminate TOCTOU races.
 * - Requires explicit local `matched`, objective distinct-session read,
 *   explicit authorized deletion, and post-delete absence confirmation to
 *   reconcile `write -> read -> delete` as passed. Never calls
 *   `recordClientVerificationResult` or infers overall account success from the
 *   probe alone.
 * - Treats `incomplete`, missing/unwritten probes, missing distinct reads,
 *   orphan cleanup, and expired receipts fail-closed without marking passed or
 *   triggering incidents.
 * - Treats explicit `mismatch` with an objective matching distinct-session
 *   service read as a confirmed `checksum_mismatch` incident triggering the
 *   existing sticky automatic pause and deduplicated sanitized owner alert even
 *   when probe cleanup is still pending; later retries cannot hide the incident.
 * - Remains open during rollout pause and never logs or returns plaintext,
 *   keys, comparison digests, tokens, challenges, dedup keys, or identifiers.
 */

export const CONTINUITY_PROBE_LOCAL_COMPARISONS = [
  'matched',
  'mismatch',
  'incomplete',
] as const

export type ContinuityProbeLocalComparison =
  (typeof CONTINUITY_PROBE_LOCAL_COMPARISONS)[number]

export interface ReconcileContinuityProbeEvidence {
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  attemptId: string
  challenge: string
  probeObjectToken: string
  /**
   * Public per-account generation = server `attempt.attemptNumber` (>= 1).
   * Required for `matched` and `mismatch`; optional for `incomplete` (strictly
   * validated against `attempt.attemptNumber` whenever provided). Raw D1
   * autoincrement probe IDs are never accepted or returned.
   */
  objectGeneration?: number
  localComparison: ContinuityProbeLocalComparison
}

export type ReconcileContinuityProbeErrorCode =
  | 'db_unavailable'
  | 'unsupported_migration_version'
  | 'invalid_input'
  | 'unauthorized'
  | 'upgrade_required'
  | 'attempt_not_found'
  | 'invalid_challenge'
  | 'probe_object_mismatch'
  | 'epoch_mismatch'
  | 'committed_generation_mismatch'
  | 'generation_mismatch'
  | 'stale_attempt'
  | 'attempt_timed_out'
  | 'attempt_terminal'
  | 'probe_expired'
  | 'probe_cleanup_incomplete'
  | 'incomplete_evidence'
  | 'probe_out_of_order'
  | 'guard_error'

export type ReconcileContinuityProbeResult =
  | {
      ok: true
      deduplicated: boolean
      outcome: 'passed' | 'incident_recorded'
      /** Public per-account generation (`attempt.attemptNumber`), never a raw autoincrement ID. */
      objectGeneration: number
      probePassed: boolean
      attemptStatus: ContinuityAttemptStatus
      assignmentOutcome: ContinuityAssignmentOutcome
      verified: boolean
      incidentTriggered: boolean
      rolloutPaused: boolean
      verificationAndRecoveryOpen: true
    }
  | {
      ok: false
      code: ReconcileContinuityProbeErrorCode
    }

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

interface AttemptSnapshotRow {
  id: string
  assignmentId: number
  cohortId: string
  attemptNumber: number
  deviceMode: ContinuityDeviceMode
  targetKeyEpoch: number
  hadPriorData: boolean
  platform: ContinuityPlatform
  appBuild: string
  challenge: string
  probeObjectToken: string
  probeGeneration: number | null
  probeWriteStatus: ContinuityCheckStatus
  probeReadStatus: ContinuityCheckStatus
  probeDeleteStatus: ContinuityCheckStatus
  status: ContinuityAttemptStatus
  deadlineAt: Date
}

interface AssignmentSnapshotRow {
  id: number
  outcome: ContinuityAssignmentOutcome
  currentAttemptId: string | null
}

interface ProbeSnapshotRow {
  blobCleared: number
  keyEpoch: number
  committedGeneration: number
  state: ContinuityProbeRecordState
  writeSessionId: string
  writtenAt: Date
  readSessionId: string | null
  readAt: Date | null
  deleteSessionId: string | null
  deletedAt: Date | null
  postDeleteAbsenceConfirmedAt: Date | null
  expiresAt: Date
  expiredAt: Date | null
}

interface ObservationSnapshotRow {
  id: number
  outcome: string
}

interface IncidentSnapshotRow {
  id: number
}

interface RolloutStatusRow {
  status: string
}

const EVIDENCE_ALLOWED_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'objectGeneration',
  'localComparison',
])

const OPTIONS_ALLOWED_KEYS = new Set(['now', 'alertSink'])

export const isContinuityProbeLocalComparison = (
  value: unknown
): value is ContinuityProbeLocalComparison =>
  typeof value === 'string' &&
  (CONTINUITY_PROBE_LOCAL_COMPARISONS as readonly string[]).includes(value)

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const isSafeTimestampMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isSessionPlatform = (value: unknown): value is SessionPlatform =>
  typeof value === 'string' &&
  (SESSION_PLATFORMS as readonly string[]).includes(value)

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

const validateEvidence = (
  evidence: unknown
):
  | { ok: true; value: ReconcileContinuityProbeEvidence }
  | { ok: false; code: 'unsupported_migration_version' | 'invalid_input' } => {
  if (!isPlainObject(evidence)) {
    return { ok: false, code: 'invalid_input' }
  }
  for (const key of Object.keys(evidence)) {
    if (!EVIDENCE_ALLOWED_KEYS.has(key)) {
      return { ok: false, code: 'invalid_input' }
    }
  }
  if (!isMigrationVersionV2(evidence.migrationVersion)) {
    return { ok: false, code: 'unsupported_migration_version' }
  }
  if (
    !isAttemptId(evidence.attemptId) ||
    !isChallengeToken(evidence.challenge) ||
    !isProbeObjectToken(evidence.probeObjectToken) ||
    !isContinuityProbeLocalComparison(evidence.localComparison)
  ) {
    return { ok: false, code: 'invalid_input' }
  }

  const generation = evidence.objectGeneration
  if (evidence.localComparison === 'incomplete') {
    if (generation !== undefined && !isPositiveSafeGeneration(generation)) {
      return { ok: false, code: 'invalid_input' }
    }
  } else {
    if (!isPositiveSafeGeneration(generation)) {
      return { ok: false, code: 'invalid_input' }
    }
  }

  return {
    ok: true,
    value: {
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      attemptId: evidence.attemptId,
      challenge: evidence.challenge,
      probeObjectToken: evidence.probeObjectToken,
      ...(generation !== undefined ? { objectGeneration: generation } : {}),
      localComparison: evidence.localComparison,
    },
  }
}

const validateOptions = (
  options: unknown
): { ok: true; value: ContinuityOperationOptions } | { ok: false } => {
  if (options === undefined) return { ok: true, value: {} }
  if (!isPlainObject(options)) return { ok: false }
  for (const key of Object.keys(options)) {
    if (!OPTIONS_ALLOWED_KEYS.has(key)) return { ok: false }
  }
  if (options.now !== undefined && !isSafeTimestampMs(options.now)) {
    return { ok: false }
  }
  if (
    options.alertSink !== undefined &&
    typeof options.alertSink !== 'function'
  ) {
    return { ok: false }
  }
  return {
    ok: true,
    value: {
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.alertSink !== undefined
        ? { alertSink: options.alertSink as ContinuityOperationOptions['alertSink'] }
        : {}),
    },
  }
}

// Deterministic server-owned dedup keys derived solely from server attempt metadata.
const writeDedupKeyFor = (attemptNumber: number): string =>
  `probe_reconcile:w:${attemptNumber}`

const readMatchDedupKeyFor = (attemptNumber: number): string =>
  `probe_reconcile:r:${attemptNumber}`

const deleteDedupKeyFor = (attemptNumber: number): string =>
  `probe_reconcile:d:${attemptNumber}`

const readMismatchDedupKeyFor = (attemptNumber: number): string =>
  `probe_reconcile:rm:${attemptNumber}`

const mismatchIncidentDedupKeyFor = (
  attemptId: string,
  attemptNumber: number
): string => `${attemptId}:probe_mismatch:${readMismatchDedupKeyFor(attemptNumber)}`

const isReceiptExpired = (
  receipt: ContinuityProbeReceipt,
  now: number
): boolean =>
  receipt.state === 'expired' ||
  receipt.expiredAt != null ||
  (receipt.state === 'active' && receipt.expiresAt <= now)

const hasDistinctSessionRead = (row: ProbeSnapshotRow): boolean =>
  row.readAt != null &&
  row.readSessionId != null &&
  row.readSessionId !== row.writeSessionId

const hasValidExplicitDeletion = (row: ProbeSnapshotRow): boolean =>
  row.state === 'deleted' &&
  row.blobCleared === 1 &&
  row.deletedAt != null &&
  row.deleteSessionId != null &&
  row.expiredAt == null

const isProbeSnapshotExpired = (
  row: ProbeSnapshotRow,
  now: number
): boolean =>
  row.state === 'expired' ||
  row.expiredAt != null ||
  (row.state === 'active' && row.expiresAt.getTime() <= now)

const hasFullPassReceipt = (row: ProbeSnapshotRow): boolean =>
  hasDistinctSessionRead(row) &&
  hasValidExplicitDeletion(row) &&
  row.postDeleteAbsenceConfirmedAt != null

// Single-table snapshot queries used inside atomic `db.batch(...)` transactions.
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

const attemptSnapshotQuery = (
  db: ContinuityDb,
  accountId: string,
  attemptId: string
) =>
  db
    .select({
      id: continuityAttempts.id,
      assignmentId: continuityAttempts.assignmentId,
      cohortId: continuityAttempts.cohortId,
      attemptNumber: continuityAttempts.attemptNumber,
      deviceMode: continuityAttempts.deviceMode,
      targetKeyEpoch: continuityAttempts.targetKeyEpoch,
      hadPriorData: continuityAttempts.hadPriorData,
      platform: continuityAttempts.platform,
      appBuild: continuityAttempts.appBuild,
      challenge: continuityAttempts.challenge,
      probeObjectToken: continuityAttempts.probeObjectToken,
      probeGeneration: continuityAttempts.probeGeneration,
      probeWriteStatus: continuityAttempts.probeWriteStatus,
      probeReadStatus: continuityAttempts.probeReadStatus,
      probeDeleteStatus: continuityAttempts.probeDeleteStatus,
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

const assignmentSnapshotQuery = (db: ContinuityDb, accountId: string) =>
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

const probeSnapshotQuery = (
  db: ContinuityDb,
  accountId: string,
  attemptId: string
) =>
  db
    .select({
      blobCleared: sql<number>`(${continuityProbes.blobB64} IS NULL AND ${continuityProbes.blobSize} IS NULL)`.as(
        'blob_cleared'
      ),
      keyEpoch: continuityProbes.keyEpoch,
      committedGeneration: continuityProbes.committedGeneration,
      state: continuityProbes.state,
      writeSessionId: continuityProbes.writeSessionId,
      writtenAt: continuityProbes.writtenAt,
      readSessionId: continuityProbes.readSessionId,
      readAt: continuityProbes.readAt,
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

const deleteObservationQuery = (
  db: ContinuityDb,
  attemptId: string,
  attemptNumber: number
) =>
  db
    .select({
      id: continuityObservations.id,
      outcome: continuityObservations.outcome,
    })
    .from(continuityObservations)
    .where(
      and(
        eq(continuityObservations.scopeKey, `attempt:${attemptId}`),
        eq(continuityObservations.observationKind, 'probe_delete'),
        eq(continuityObservations.dedupKey, deleteDedupKeyFor(attemptNumber))
      )
    )

const mismatchIncidentQuery = (
  db: ContinuityDb,
  attemptId: string,
  attemptNumber: number
) =>
  db
    .select({
      id: continuityIncidents.id,
    })
    .from(continuityIncidents)
    .where(
      and(
        eq(continuityIncidents.migrationVersion, CONTINUITY_MIGRATION_VERSION),
        eq(continuityIncidents.incidentClass, 'checksum_mismatch'),
        eq(
          continuityIncidents.dedupKey,
          mismatchIncidentDedupKeyFor(attemptId, attemptNumber)
        )
      )
    )

const rolloutStatusQuery = (db: ContinuityDb) =>
  db
    .select({
      status: continuityRolloutState.status,
    })
    .from(continuityRolloutState)
    .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))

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

const evaluateCommonBinding = (
  attemptRow: AttemptSnapshotRow | undefined,
  assignmentRow: AssignmentSnapshotRow | undefined,
  auth: NormalizedAuth,
  evidence: ReconcileContinuityProbeEvidence
): ReconcileContinuityProbeErrorCode | null => {
  if (
    !attemptRow ||
    !assignmentRow ||
    assignmentRow.id !== attemptRow.assignmentId
  ) {
    return 'attempt_not_found'
  }
  // Always evaluate both constant-time checks unconditionally.
  const challengeOk = timingSafeEqual(evidence.challenge, attemptRow.challenge)
  const tokenOk = timingSafeEqual(
    evidence.probeObjectToken,
    attemptRow.probeObjectToken
  )
  if (!challengeOk) return 'invalid_challenge'
  if (!tokenOk) return 'probe_object_mismatch'
  if (attemptRow.targetKeyEpoch !== auth.keyEpoch) return 'epoch_mismatch'
  if (
    evidence.objectGeneration !== undefined &&
    attemptRow.attemptNumber !== evidence.objectGeneration
  ) {
    return 'generation_mismatch'
  }
  if (assignmentRow.currentAttemptId !== attemptRow.id) return 'stale_attempt'
  if (assignmentRow.outcome === 'pre_existing_issue') return 'attempt_terminal'
  return null
}

/**
 * Transactional SQL predicate atomically binding mutations to the same live
 * committed v2 account, proof floor + committed generation, non-revoked
 * unexpired v2 session, key epoch, live current (non-superseded) attempt,
 * public generation (`attempt_number`), challenge, probeObjectToken, and
 * objective D1 probe receipt.
 */
const liveReconciliationGuardSql = (params: {
  auth: NormalizedAuth
  evidence: ReconcileContinuityProbeEvidence
  expectedGeneration: number
  now: number
  mode: 'pass' | 'pass_post_promote' | 'mismatch'
}) => {
  const { auth, evidence, expectedGeneration, now, mode } = params

  const attemptStatusPredicate =
    mode === 'pass_post_promote'
      ? sql`att.status = 'verified'`
      : sql`att.status IN ('started', 'verifying') AND att.deadline_at > ${now}`

  const receiptPredicate =
    mode === 'mismatch'
      ? sql`pr.expired_at IS NULL
        AND (
          (pr.state = 'active' AND pr.expires_at > ${now})
          OR (
            pr.state = 'deleted'
            AND pr.blob_b64 IS NULL
            AND pr.blob_size IS NULL
            AND pr.deleted_at IS NOT NULL
            AND pr.delete_session_id IS NOT NULL
          )
        )`
      : sql`pr.state = 'deleted'
        AND pr.blob_b64 IS NULL
        AND pr.blob_size IS NULL
        AND pr.deleted_at IS NOT NULL
        AND pr.delete_session_id IS NOT NULL
        AND pr.post_delete_absence_confirmed_at IS NOT NULL
        AND pr.expired_at IS NULL`

  const orderPredicate =
    mode === 'mismatch'
      ? sql`AND (
          (
            att.probe_write_status = 'pending'
            AND att.probe_read_status = 'pending'
            AND att.probe_delete_status = 'pending'
          )
          OR (
            att.probe_write_status = 'passed'
            AND att.probe_generation = ${expectedGeneration}
            AND att.probe_read_status = 'pending'
            AND att.probe_delete_status = 'pending'
          )
        )`
      : sql``

  return sql`EXISTS (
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
    INNER JOIN ${continuityProbes} AS pr
      ON pr.attempt_id = att.id
    WHERE a.id = ${auth.accountId}
      AND a.key_epoch = ${auth.keyEpoch}
      AND p.minimum_version = 2
      AND p.key_epoch = a.key_epoch
      AND p.generation >= 1
      AND s.id = ${auth.sessionId}
      AND s.platform = ${auth.platform}
      AND s.proof_version = 2
      AND s.key_epoch = a.key_epoch
      AND s.revoked_at IS NULL
      AND s.expires_at > ${now}
      AND att.id = ${evidence.attemptId}
      AND att.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND att.attempt_number = ${expectedGeneration}
      AND att.target_key_epoch = a.key_epoch
      AND att.challenge = ${evidence.challenge}
      AND att.probe_object_token = ${evidence.probeObjectToken}
      AND ${attemptStatusPredicate}
      ${orderPredicate}
      AND asg.account_id = a.id
      AND asg.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND asg.current_attempt_id = att.id
      AND asg.outcome != 'pre_existing_issue'
      AND pr.account_id = a.id
      AND pr.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND pr.key_epoch = a.key_epoch
      AND pr.committed_generation = p.generation
      AND pr.written_at IS NOT NULL
      AND pr.write_session_id IS NOT NULL
      AND pr.read_at IS NOT NULL
      AND pr.read_session_id IS NOT NULL
      AND pr.read_session_id != pr.write_session_id
      AND ${receiptPredicate}
  )`
}

const classifyPassSnapshotFailure = (params: {
  accountRow: AccountRow | undefined
  proofRow: ProofRow | undefined
  sessionRow: SessionRow | undefined
  attemptRow: AttemptSnapshotRow | undefined
  assignmentRow: AssignmentSnapshotRow | undefined
  probeRow: ProbeSnapshotRow | undefined
  deleteObsRow: ObservationSnapshotRow | undefined
  rolloutRow: RolloutStatusRow | undefined
  auth: NormalizedAuth
  evidence: ReconcileContinuityProbeEvidence
  now: number
}): ReconcileContinuityProbeResult => {
  const {
    accountRow,
    proofRow,
    sessionRow,
    attemptRow,
    assignmentRow,
    probeRow,
    deleteObsRow,
    rolloutRow,
    auth,
    evidence,
    now,
  } = params

  const authCheck = evaluateAuthority(accountRow, proofRow, sessionRow, auth, now)
  if (!authCheck.ok) return { ok: false, code: authCheck.code }

  const bindingErr = evaluateCommonBinding(
    attemptRow,
    assignmentRow,
    auth,
    evidence
  )
  if (bindingErr) return { ok: false, code: bindingErr }
  const attempt = attemptRow!
  const assignment = assignmentRow!

  if (
    attempt.status === 'timed_out' ||
    ((attempt.status === 'started' || attempt.status === 'verifying') &&
      now >= attempt.deadlineAt.getTime())
  ) {
    return { ok: false, code: 'attempt_timed_out' }
  }

  if (probeRow) {
    if (probeRow.keyEpoch !== auth.keyEpoch) {
      return { ok: false, code: 'epoch_mismatch' }
    }
    if (probeRow.committedGeneration !== authCheck.committedGeneration) {
      return { ok: false, code: 'committed_generation_mismatch' }
    }

    // Idempotent replay of an earlier successful pass from this bridge.
    if (
      deleteObsRow?.outcome === 'passed' &&
      attempt.probeWriteStatus === 'passed' &&
      attempt.probeReadStatus === 'passed' &&
      attempt.probeDeleteStatus === 'passed' &&
      attempt.probeGeneration === attempt.attemptNumber &&
      hasFullPassReceipt(probeRow) &&
      (attempt.status === 'verified' || attempt.status === 'verifying')
    ) {
      return {
        ok: true,
        deduplicated: true,
        outcome: 'passed',
        objectGeneration: attempt.attemptNumber,
        probePassed: true,
        attemptStatus: attempt.status,
        assignmentOutcome: assignment.outcome,
        verified:
          attempt.status === 'verified' && assignment.outcome === 'verified',
        incidentTriggered: false,
        rolloutPaused: rolloutRow?.status === 'paused',
        verificationAndRecoveryOpen: true,
      }
    }
  }

  if (attempt.status !== 'started' && attempt.status !== 'verifying') {
    return { ok: false, code: 'attempt_terminal' }
  }
  if (!probeRow) return { ok: false, code: 'incomplete_evidence' }
  if (isProbeSnapshotExpired(probeRow, now)) {
    return { ok: false, code: 'probe_expired' }
  }
  if (!hasDistinctSessionRead(probeRow)) {
    return { ok: false, code: 'incomplete_evidence' }
  }
  if (!hasFullPassReceipt(probeRow)) {
    return { ok: false, code: 'probe_cleanup_incomplete' }
  }
  if (
    attempt.probeDeleteStatus !== 'pending' ||
    attempt.probeWriteStatus === 'failed' ||
    attempt.probeReadStatus === 'failed' ||
    (attempt.probeWriteStatus === 'passed' &&
      attempt.probeGeneration !== attempt.attemptNumber)
  ) {
    return { ok: false, code: 'probe_out_of_order' }
  }
  return { ok: false, code: 'guard_error' }
}

const classifyMismatchSnapshotFailure = (params: {
  accountRow: AccountRow | undefined
  proofRow: ProofRow | undefined
  sessionRow: SessionRow | undefined
  attemptRow: AttemptSnapshotRow | undefined
  assignmentRow: AssignmentSnapshotRow | undefined
  probeRow: ProbeSnapshotRow | undefined
  incidentRow: IncidentSnapshotRow | undefined
  rolloutRow: RolloutStatusRow | undefined
  auth: NormalizedAuth
  evidence: ReconcileContinuityProbeEvidence
  now: number
}): ReconcileContinuityProbeResult => {
  const {
    accountRow,
    proofRow,
    sessionRow,
    attemptRow,
    assignmentRow,
    probeRow,
    incidentRow,
    rolloutRow,
    auth,
    evidence,
    now,
  } = params

  const authCheck = evaluateAuthority(accountRow, proofRow, sessionRow, auth, now)
  if (!authCheck.ok) return { ok: false, code: authCheck.code }

  const bindingErr = evaluateCommonBinding(
    attemptRow,
    assignmentRow,
    auth,
    evidence
  )
  if (bindingErr) return { ok: false, code: bindingErr }
  const attempt = attemptRow!
  const assignment = assignmentRow!

  if (
    attempt.status === 'timed_out' ||
    ((attempt.status === 'started' || attempt.status === 'verifying') &&
      now >= attempt.deadlineAt.getTime())
  ) {
    return { ok: false, code: 'attempt_timed_out' }
  }

  if (probeRow) {
    if (probeRow.keyEpoch !== auth.keyEpoch) {
      return { ok: false, code: 'epoch_mismatch' }
    }
    if (probeRow.committedGeneration !== authCheck.committedGeneration) {
      return { ok: false, code: 'committed_generation_mismatch' }
    }

    // Idempotent replay of a previously recorded mismatch incident for this
    // attempt (even if orphan cleanup later expired the uncleaned probe blob).
    if (
      incidentRow &&
      attempt.status === 'failed' &&
      attempt.probeReadStatus === 'failed' &&
      hasDistinctSessionRead(probeRow)
    ) {
      return {
        ok: true,
        deduplicated: true,
        outcome: 'incident_recorded',
        objectGeneration: attempt.attemptNumber,
        probePassed: false,
        attemptStatus: attempt.status,
        assignmentOutcome: assignment.outcome,
        verified: false,
        incidentTriggered: false,
        rolloutPaused: rolloutRow?.status === 'paused',
        verificationAndRecoveryOpen: true,
      }
    }
  }

  if (attempt.status !== 'started' && attempt.status !== 'verifying') {
    return { ok: false, code: 'attempt_terminal' }
  }
  if (!probeRow) return { ok: false, code: 'incomplete_evidence' }
  if (isProbeSnapshotExpired(probeRow, now)) {
    return { ok: false, code: 'probe_expired' }
  }
  if (!hasDistinctSessionRead(probeRow)) {
    return { ok: false, code: 'incomplete_evidence' }
  }
  if (
    probeRow.state !== 'active' &&
    !hasValidExplicitDeletion(probeRow)
  ) {
    return { ok: false, code: 'guard_error' }
  }
  if (
    attempt.probeReadStatus !== 'pending' ||
    attempt.probeDeleteStatus !== 'pending' ||
    attempt.probeWriteStatus === 'failed' ||
    (attempt.probeWriteStatus === 'passed' &&
      attempt.probeGeneration !== attempt.attemptNumber)
  ) {
    return { ok: false, code: 'probe_out_of_order' }
  }
  return { ok: false, code: 'guard_error' }
}

/**
 * Checks whether an `attempt_terminal` response from `readContinuityProbeReceipt`
 * is an exact idempotent retry of a previously reconciled pass (attempt since
 * promoted to `verified`) or previously recorded mismatch incident (attempt
 * marked `failed`), while still enforcing live committed v2 session authority,
 * constant-time token binding, public generation parity, and probe receipt
 * integrity.
 */
const checkTerminalIdempotentReplay = async (
  db: ContinuityDb,
  auth: NormalizedAuth,
  evidence: ReconcileContinuityProbeEvidence,
  now: number
): Promise<ReconcileContinuityProbeResult> => {
  const expectedGeneration = evidence.objectGeneration!
  const [
    accountRows,
    proofRows,
    sessionRows,
    attemptRows,
    assignmentRows,
    probeRows,
    replayRows,
    rolloutRows,
  ] = await db.batch([
    accountRowQuery(db, auth.accountId),
    proofRowQuery(db, auth.accountId),
    sessionRowQuery(db, auth.accountId, auth.sessionId),
    attemptSnapshotQuery(db, auth.accountId, evidence.attemptId),
    assignmentSnapshotQuery(db, auth.accountId),
    probeSnapshotQuery(db, auth.accountId, evidence.attemptId),
    evidence.localComparison === 'matched'
      ? deleteObservationQuery(db, evidence.attemptId, expectedGeneration)
      : mismatchIncidentQuery(db, evidence.attemptId, expectedGeneration),
    rolloutStatusQuery(db),
  ])

  if (evidence.localComparison === 'matched') {
    return classifyPassSnapshotFailure({
      accountRow: accountRows[0],
      proofRow: proofRows[0],
      sessionRow: sessionRows[0],
      attemptRow: attemptRows[0],
      assignmentRow: assignmentRows[0],
      probeRow: probeRows[0],
      deleteObsRow: replayRows[0] as ObservationSnapshotRow | undefined,
      rolloutRow: rolloutRows[0],
      auth,
      evidence,
      now,
    })
  }

  return classifyMismatchSnapshotFailure({
    accountRow: accountRows[0],
    proofRow: proofRows[0],
    sessionRow: sessionRows[0],
    attemptRow: attemptRows[0],
    assignmentRow: assignmentRows[0],
    probeRow: probeRows[0],
    incidentRow: replayRows[0] as IncidentSnapshotRow | undefined,
    rolloutRow: rolloutRows[0],
    auth,
    evidence,
    now,
  })
}

const mapReceiptErrorCode = (
  code: ContinuityProbeStoreErrorCode
): ReconcileContinuityProbeErrorCode => {
  switch (code) {
    case 'db_unavailable':
    case 'unsupported_migration_version':
    case 'invalid_input':
    case 'unauthorized':
    case 'upgrade_required':
    case 'attempt_not_found':
    case 'invalid_challenge':
    case 'probe_object_mismatch':
    case 'epoch_mismatch':
    case 'committed_generation_mismatch':
    case 'stale_attempt':
    case 'attempt_timed_out':
    case 'attempt_terminal':
    case 'generation_mismatch':
    case 'probe_expired':
    case 'guard_error':
      return code
    case 'blob_too_large':
    case 'same_session_read_forbidden':
    case 'probe_conflict':
    case 'probe_already_deleted':
      return 'guard_error'
  }
}

/**
 * Reconciles an objective service continuity probe receipt (resolved via
 * `readContinuityProbeReceipt`) with strictly validated client-local comparison
 * evidence into the existing continuity ledger (`observeIsolatedProbe` +
 * sticky incident pause semantics).
 */
export const reconcileContinuityProbe = async (
  env: ContinuityEnv,
  auth: AccountAuth,
  evidence: ReconcileContinuityProbeEvidence,
  options?: ContinuityOperationOptions
): Promise<ReconcileContinuityProbeResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }

  const validatedEvidence = validateEvidence(evidence)
  if (!validatedEvidence.ok) {
    return { ok: false, code: validatedEvidence.code }
  }
  const validatedOptions = validateOptions(options)
  if (!validatedOptions.ok) {
    return { ok: false, code: 'invalid_input' }
  }
  const normalizedAuth = parseTrustedAuth(auth)
  if (!normalizedAuth) {
    return { ok: false, code: 'unauthorized' }
  }

  const parsedEvidence = validatedEvidence.value
  const now = validatedOptions.value.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const receiptResult = await readContinuityProbeReceipt(env, auth, {
      migrationVersion: parsedEvidence.migrationVersion,
      attemptId: parsedEvidence.attemptId,
      challenge: parsedEvidence.challenge,
      probeObjectToken: parsedEvidence.probeObjectToken,
      now,
    })

    if (!receiptResult.ok) {
      if (
        receiptResult.code === 'attempt_terminal' &&
        (parsedEvidence.localComparison === 'matched' ||
          parsedEvidence.localComparison === 'mismatch')
      ) {
        return await checkTerminalIdempotentReplay(
          db,
          normalizedAuth,
          parsedEvidence,
          now
        )
      }
      return { ok: false, code: mapReceiptErrorCode(receiptResult.code) }
    }

    const attemptRows = await attemptSnapshotQuery(
      db,
      normalizedAuth.accountId,
      parsedEvidence.attemptId
    )
    const attempt = attemptRows[0]
    if (!attempt) return { ok: false, code: 'attempt_not_found' }

    if (
      parsedEvidence.objectGeneration !== undefined &&
      parsedEvidence.objectGeneration !== attempt.attemptNumber
    ) {
      return { ok: false, code: 'generation_mismatch' }
    }

    const receipt = receiptResult.receipt

    if (parsedEvidence.localComparison === 'incomplete') {
      if (receipt && isReceiptExpired(receipt, now)) {
        return { ok: false, code: 'probe_expired' }
      }
      return { ok: false, code: 'incomplete_evidence' }
    }

    if (!receipt) {
      return { ok: false, code: 'incomplete_evidence' }
    }
    if (isReceiptExpired(receipt, now)) {
      return { ok: false, code: 'probe_expired' }
    }
    if (!receipt.distinctSessionReadObserved) {
      return { ok: false, code: 'incomplete_evidence' }
    }

    const publicGeneration = attempt.attemptNumber
    const scopeKey = `attempt:${attempt.id}`
    const writeDedupKey = writeDedupKeyFor(publicGeneration)

    if (parsedEvidence.localComparison === 'matched') {
      if (
        receipt.state !== 'deleted' ||
        !receipt.deletedObserved ||
        !receipt.postDeleteAbsenceConfirmed
      ) {
        return { ok: false, code: 'probe_cleanup_incomplete' }
      }

      const readDedupKey = readMatchDedupKeyFor(publicGeneration)
      const deleteDedupKey = deleteDedupKeyFor(publicGeneration)

      const passGuardSql = liveReconciliationGuardSql({
        auth: normalizedAuth,
        evidence: parsedEvidence,
        expectedGeneration: publicGeneration,
        now,
        mode: 'pass',
      })
      const postPromoteGuardSql = liveReconciliationGuardSql({
        auth: normalizedAuth,
        evidence: parsedEvidence,
        expectedGeneration: publicGeneration,
        now,
        mode: 'pass_post_promote',
      })

      // Ensure zero partial writes if probe_delete is already resolved or an
      // earlier external write recorded a conflicting probe_generation.
      const canReconcilePassOrderSql = sql`EXISTS (
        SELECT 1 FROM ${continuityAttempts}
        WHERE id = ${attempt.id}
          AND probe_delete_status = 'pending'
          AND (
            (probe_write_status = 'pending' AND probe_read_status = 'pending')
            OR (
              probe_write_status = 'passed'
              AND probe_generation = ${publicGeneration}
              AND probe_read_status IN ('pending', 'passed')
            )
          )
      )`

      const [promoteAttemptStmt, promoteAssignmentStmt] =
        promoteAttemptToVerifiedStatements(
          db,
          {
            id: attempt.id,
            assignmentId: attempt.assignmentId,
            appBuild: attempt.appBuild,
            deviceMode: attempt.deviceMode,
          },
          now,
          {
            attemptGuardSql: passGuardSql,
            assignmentGuardSql: and(
              postPromoteGuardSql,
              sql`EXISTS (
                SELECT 1 FROM ${continuityAttempts}
                WHERE id = ${attempt.id}
                  AND status = 'verified'
                  AND completed_at = ${now}
              )`,
              sql`NOT (
                ${continuityAssignments.outcome} = 'verified'
                AND ${continuityAssignments.verifiedAt} = ${now}
                AND ${continuityAssignments.verifiedDeviceMode} = ${attempt.deviceMode}
                AND ${continuityAssignments.verifiedAppBuild} = ${attempt.appBuild}
              )`
            ),
          }
        )

      const writePhaseGuardSql = sql`(${passGuardSql} AND ${canReconcilePassOrderSql} AND ${probePhaseOrderGuardSql(attempt.id, 'write')})`
      const readPhaseGuardSql = sql`(${passGuardSql} AND ${probePhaseOrderGuardSql(attempt.id, 'read', publicGeneration)})`
      const deletePhaseGuardSql = sql`(${passGuardSql} AND ${probePhaseOrderGuardSql(attempt.id, 'delete', publicGeneration)})`

      const results = await db.batch([
        insertObservationIfLive(
          db,
          scopeKey,
          'probe_write',
          writeDedupKey,
          'passed',
          now,
          attempt.id,
          writePhaseGuardSql
        ),
        db
          .update(continuityAttempts)
          .set({
            status: 'verifying',
            probeWriteStatus: 'passed',
            probeGeneration: publicGeneration,
            lastObservedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`,
              probePhaseOrderCondition('write'),
              passGuardSql
            )
          ),
        insertObservationIfLive(
          db,
          scopeKey,
          'probe_read',
          readDedupKey,
          'passed',
          now,
          attempt.id,
          readPhaseGuardSql
        ),
        db
          .update(continuityAttempts)
          .set({
            status: 'verifying',
            probeReadStatus: 'passed',
            lastObservedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`,
              probePhaseOrderCondition('read', publicGeneration),
              passGuardSql
            )
          ),
        insertObservationIfLive(
          db,
          scopeKey,
          'probe_delete',
          deleteDedupKey,
          'passed',
          now,
          attempt.id,
          deletePhaseGuardSql
        ),
        db
          .update(continuityAssignments)
          .set({
            lastActivityAt: new Date(now),
            updatedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAssignments.id, attempt.assignmentId),
              eq(continuityAssignments.currentAttemptId, attempt.id),
              deletePhaseGuardSql
            )
          ),
        db
          .update(continuityAttempts)
          .set({
            status: 'verifying',
            probeDeleteStatus: 'passed',
            probeCompletedAt: sql`COALESCE(${continuityAttempts.probeCompletedAt}, ${now})`,
            lastObservedAt: new Date(now),
          })
          .where(
            and(
              eq(continuityAttempts.id, attempt.id),
              inArray(continuityAttempts.status, ['started', 'verifying']),
              sql`${continuityAttempts.deadlineAt} > ${now}`,
              probePhaseOrderCondition('delete', publicGeneration),
              passGuardSql
            )
          ),
        promoteAttemptStmt,
        promoteAssignmentStmt,
        accountRowQuery(db, normalizedAuth.accountId),
        proofRowQuery(db, normalizedAuth.accountId),
        sessionRowQuery(db, normalizedAuth.accountId, normalizedAuth.sessionId),
        attemptSnapshotQuery(db, normalizedAuth.accountId, attempt.id),
        assignmentSnapshotQuery(db, normalizedAuth.accountId),
        probeSnapshotQuery(db, normalizedAuth.accountId, attempt.id),
        deleteObservationQuery(db, attempt.id, publicGeneration),
        rolloutStatusQuery(db),
      ])

      const accountRows = results[9] as AccountRow[]
      const proofRows = results[10] as ProofRow[]
      const sessionRows = results[11] as SessionRow[]
      const updatedAttemptRows = results[12] as AttemptSnapshotRow[]
      const assignmentRows = results[13] as AssignmentSnapshotRow[]
      const probeRows = results[14] as ProbeSnapshotRow[]
      const deleteObsRows = results[15] as ObservationSnapshotRow[]
      const rolloutRows = results[16] as RolloutStatusRow[]

      if (batchChanges(results[6]) === 1) {
        const updatedAttempt = updatedAttemptRows[0]
        const updatedAssignment = assignmentRows[0]
        if (!updatedAttempt || !updatedAssignment) {
          return { ok: false, code: 'guard_error' }
        }
        return {
          ok: true,
          deduplicated: false,
          outcome: 'passed',
          objectGeneration: publicGeneration,
          probePassed: true,
          attemptStatus: updatedAttempt.status,
          assignmentOutcome: updatedAssignment.outcome,
          verified:
            updatedAttempt.status === 'verified' &&
            updatedAssignment.outcome === 'verified',
          incidentTriggered: false,
          rolloutPaused: rolloutRows[0]?.status === 'paused',
          verificationAndRecoveryOpen: true,
        }
      }

      return classifyPassSnapshotFailure({
        accountRow: accountRows[0],
        proofRow: proofRows[0],
        sessionRow: sessionRows[0],
        attemptRow: updatedAttemptRows[0],
        assignmentRow: assignmentRows[0],
        probeRow: probeRows[0],
        deleteObsRow: deleteObsRows[0],
        rolloutRow: rolloutRows[0],
        auth: normalizedAuth,
        evidence: parsedEvidence,
        now,
      })
    }

    // Confirmed local content mismatch with matching distinct-session service
    // read triggers the existing sticky automatic incident pause + owner alert
    // even when probe cleanup is still pending.
    const mismatchReadDedupKey = readMismatchDedupKeyFor(publicGeneration)
    const incidentDedupKey = mismatchIncidentDedupKeyFor(
      attempt.id,
      publicGeneration
    )
    const mismatchGuardSql = liveReconciliationGuardSql({
      auth: normalizedAuth,
      evidence: parsedEvidence,
      expectedGeneration: publicGeneration,
      now,
      mode: 'mismatch',
    })

    const snapshotStatements: BatchItem<'sqlite'>[] = [
      accountRowQuery(db, normalizedAuth.accountId),
      proofRowQuery(db, normalizedAuth.accountId),
      sessionRowQuery(db, normalizedAuth.accountId, normalizedAuth.sessionId),
      attemptSnapshotQuery(db, normalizedAuth.accountId, attempt.id),
      assignmentSnapshotQuery(db, normalizedAuth.accountId),
      probeSnapshotQuery(db, normalizedAuth.accountId, attempt.id),
      mismatchIncidentQuery(db, attempt.id, publicGeneration),
      rolloutStatusQuery(db),
    ]

    const incident = await recordConfirmedIncidentAtomic({
      db,
      incidentClass: 'checksum_mismatch',
      summaryCode: 'probe_read_checksum_mismatch',
      dedupKey: incidentDedupKey,
      cohortId: attempt.cohortId,
      assignmentId: attempt.assignmentId,
      attemptId: attempt.id,
      platform: attempt.platform,
      appBuild: attempt.appBuild,
      hadPriorData: attempt.hadPriorData,
      now,
      alertSink:
        validatedOptions.value.alertSink ?? configuredOwnerAlertSink(env),
      extraObservations: [
        {
          scopeKey,
          kind: 'probe_write',
          dedupKey: writeDedupKey,
          outcome: 'passed',
          guardSql: probePhaseOrderGuardSql(attempt.id, 'write'),
        },
      ],
      observation: {
        scopeKey,
        kind: 'probe_read',
        dedupKey: mismatchReadDedupKey,
      },
      attemptFailureSet: {
        probeWriteStatus: 'passed',
        probeGeneration: publicGeneration,
        probeReadStatus: 'failed',
      },
      transactionGuardSql: mismatchGuardSql,
      snapshotStatements,
    })

    if (incident.inserted) {
      return {
        ok: true,
        deduplicated: false,
        outcome: 'incident_recorded',
        objectGeneration: publicGeneration,
        probePassed: false,
        attemptStatus: 'failed',
        assignmentOutcome: 'failed',
        verified: false,
        incidentTriggered: true,
        rolloutPaused: true,
        verificationAndRecoveryOpen: true,
      }
    }

    const snapshots = incident.snapshotResults ?? []
    const accountRows = (snapshots[0] ?? []) as AccountRow[]
    const proofRows = (snapshots[1] ?? []) as ProofRow[]
    const sessionRows = (snapshots[2] ?? []) as SessionRow[]
    const updatedAttemptRows = (snapshots[3] ?? []) as AttemptSnapshotRow[]
    const assignmentRows = (snapshots[4] ?? []) as AssignmentSnapshotRow[]
    const probeRows = (snapshots[5] ?? []) as ProbeSnapshotRow[]
    const incidentRows = (snapshots[6] ?? []) as IncidentSnapshotRow[]
    const rolloutRows = (snapshots[7] ?? []) as RolloutStatusRow[]

    return classifyMismatchSnapshotFailure({
      accountRow: accountRows[0],
      proofRow: proofRows[0],
      sessionRow: sessionRows[0],
      attemptRow: updatedAttemptRows[0],
      assignmentRow: assignmentRows[0],
      probeRow: probeRows[0],
      incidentRow: incidentRows[0],
      rolloutRow: rolloutRows[0],
      auth: normalizedAuth,
      evidence: parsedEvidence,
      now,
    })
  } catch (error) {
    captureFailure(error, 'continuity/probeReconciliation')
    return { ok: false, code: 'guard_error' }
  }
}
