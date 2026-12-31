import { and, count, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { bytesToBase64Url } from '../crypto'
import {
  CONTINUITY_CONFIRMATIONS,
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  isCohortId,
  isContinuityPlatform,
  isReasonCode,
  isValidAccountId,
  parseAppBuild,
  type ContinuityPlatform,
  type ContinuityRolloutStatus,
  type ExpansionGateStatus,
  type ResumeGateStatus,
} from './contracts'
import { evaluateExpansionGate, evaluateResumeGate } from './dashboard'
import { batchChanges, type ContinuityDb } from './guard'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityObservations,
  continuityRemediations,
  continuityRolloutState,
} from './schema'

/**
 * Protected operator controls for migration-wide denominator freezing, cohort
 * freezing, staged rollout expansion, manual pause, incident acknowledgement,
 * monotonic remediation floor recording, and guarded post-incident resume.
 *
 * Every mutation enforces its full preconditions INSIDE the atomic SQLite
 * transaction (eliminating preflight-to-commit TOCTOU windows) and never logs
 * or returns account ids.
 */

const D1_IN_CLAUSE_CHUNK_SIZE = 80

export interface DraftCohortMemberInput {
  accountId: string
  priorData: boolean
  isCanary?: boolean
  platform: ContinuityPlatform
  appBuild: string
}

export type RolloutControlError = {
  ok: false
  status: 400 | 404 | 409
  code: string
  message: string
  expansionGate?: ExpansionGateStatus
  resumeGate?: ResumeGateStatus
}

const err = (
  status: 400 | 404 | 409,
  code: string,
  message: string,
  extras?: {
    expansionGate?: ExpansionGateStatus
    resumeGate?: ResumeGateStatus
  }
): RolloutControlError => ({ ok: false, status, code, message, ...extras })

export const isUniqueConstraintError = (error: unknown): boolean => {
  const seen = new Set<unknown>()
  for (let current = error; current != null && !seen.has(current); ) {
    if (
      current instanceof Error &&
      /UNIQUE constraint failed/i.test(current.message)
    ) {
      return true
    }
    seen.add(current)
    current = (current as { cause?: unknown }).cause
  }
  return false
}

const ensureRolloutStateRow = (db: ContinuityDb, now: number) =>
  db
    .insert(continuityRolloutState)
    .values({
      id: CONTINUITY_ROLLOUT_STATE_ID,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      status: 'disabled',
      stateVersion: 0,
      stageOrder: 0,
      stickyIncidentTotal: 0,
      updatedAt: new Date(now),
    })
    .onConflictDoNothing({ target: continuityRolloutState.id })

export const freezeMigrationPopulation = async (
  db: ContinuityDb,
  input: {
    eligibleWithDataPopulation: unknown
    eligibleNoDataPopulation?: unknown
    confirm: unknown
    now?: number
  }
): Promise<
  | {
      ok: true
      population: {
        migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
        eligibleWithDataPopulation: number
        eligibleNoDataPopulation: number
        populationFrozenAt: number
        stateVersion: number
      }
    }
  | RolloutControlError
> => {
  if (
    typeof input.eligibleWithDataPopulation !== 'number' ||
    !Number.isInteger(input.eligibleWithDataPopulation) ||
    input.eligibleWithDataPopulation < 1
  ) {
    return err(
      400,
      'bad_request',
      'eligibleWithDataPopulation must be a positive integer'
    )
  }
  const eligibleNoData = input.eligibleNoDataPopulation ?? 0
  if (
    typeof eligibleNoData !== 'number' ||
    !Number.isInteger(eligibleNoData) ||
    eligibleNoData < 0
  ) {
    return err(
      400,
      'bad_request',
      'eligibleNoDataPopulation must be a non-negative integer'
    )
  }
  if (input.confirm !== CONTINUITY_CONFIRMATIONS.freezePopulation) {
    return err(
      400,
      'confirmation_required',
      `confirm must be "${CONTINUITY_CONFIRMATIONS.freezePopulation}"`
    )
  }

  const now = input.now ?? Date.now()
  const results = await db.batch([
    ensureRolloutStateRow(db, now),
    db
      .update(continuityRolloutState)
      .set({
        eligibleWithDataPopulation: input.eligibleWithDataPopulation,
        eligibleNoDataPopulation: eligibleNoData,
        populationFrozenAt: new Date(now),
        stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
        updatedAt: new Date(now),
      })
      .where(
        and(
          eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
          isNull(continuityRolloutState.populationFrozenAt)
        )
      ),
  ])

  if (batchChanges(results[1]) === 0) {
    return err(
      409,
      'population_already_frozen',
      'Migration-wide eligible population denominator is already frozen'
    )
  }

  const updated = await db
    .select({
      stateVersion: continuityRolloutState.stateVersion,
      populationFrozenAt: continuityRolloutState.populationFrozenAt,
    })
    .from(continuityRolloutState)
    .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
    .get()

  return {
    ok: true,
    population: {
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      eligibleWithDataPopulation: input.eligibleWithDataPopulation,
      eligibleNoDataPopulation: eligibleNoData,
      populationFrozenAt: updated?.populationFrozenAt?.getTime() ?? now,
      stateVersion: updated?.stateVersion ?? 1,
    },
  }
}

export const createDraftCohort = async (
  db: ContinuityDb,
  input: { cohortId: unknown; plannedMemberCount: unknown; now?: number }
): Promise<
  | {
      ok: true
      cohort: {
        cohortId: string
        migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
        status: 'draft'
        plannedMemberCount: number
        createdAt: number
      }
    }
  | RolloutControlError
> => {
  if (!isCohortId(input.cohortId))
    return err(400, 'bad_request', 'Invalid cohortId')
  if (
    typeof input.plannedMemberCount !== 'number' ||
    !Number.isInteger(input.plannedMemberCount) ||
    input.plannedMemberCount < 1
  ) {
    return err(
      400,
      'bad_request',
      'plannedMemberCount must be a positive integer'
    )
  }
  const now = input.now ?? Date.now()
  const results = await db.batch([
    ensureRolloutStateRow(db, now),
    db
      .insert(continuityCohorts)
      .values({
        cohortId: input.cohortId,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        status: 'draft',
        plannedMemberCount: input.plannedMemberCount,
        createdAt: new Date(now),
      })
      .onConflictDoNothing({ target: continuityCohorts.cohortId }),
  ])

  if (batchChanges(results[1]) === 0)
    return err(409, 'cohort_exists', 'Cohort already exists')

  return {
    ok: true,
    cohort: {
      cohortId: input.cohortId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      status: 'draft',
      plannedMemberCount: input.plannedMemberCount,
      createdAt: now,
    },
  }
}

/**
 * Adds distinct account assignments to a draft cohort using a per-request
 * unique transactional sentinel (`batchToken`) in `continuity_observations`
 * deleted before commit:
 * - Zero anchor-row overlap race across concurrent overlapping requests.
 * - All-or-nothing capacity check (`existing + batchSize <= planned_member_count`).
 * - Duplicate `(accountId, migrationVersion=2)` rolls back the entire batch.
 * - Conflict pre-checks chunked to <= 80 params (under D1's 100-param limit).
 */
export const addDraftCohortMembers = async (
  db: ContinuityDb,
  input: { cohortId: unknown; members: unknown; now?: number }
): Promise<
  | {
      ok: true
      cohortId: string
      addedCount: number
      assignedCount: number
      plannedMemberCount: number
    }
  | RolloutControlError
> => {
  if (!isCohortId(input.cohortId))
    return err(400, 'bad_request', 'Invalid cohortId')
  if (
    !Array.isArray(input.members) ||
    input.members.length === 0 ||
    input.members.length > CONTINUITY_DEFAULTS.maxMembersPerBatch
  ) {
    return err(
      400,
      'bad_request',
      `members must be a non-empty array of at most ${CONTINUITY_DEFAULTS.maxMembersPerBatch} items`
    )
  }

  const parsed: DraftCohortMemberInput[] = []
  const seenInBatch = new Set<string>()
  for (const raw of input.members) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      return err(400, 'bad_request', 'Invalid member entry')
    const entry = raw as Record<string, unknown>
    if (!isValidAccountId(entry.accountId))
      return err(400, 'bad_request', 'Invalid member accountId')
    if (typeof entry.priorData !== 'boolean')
      return err(400, 'bad_request', 'Member priorData must be boolean')
    if (entry.isCanary !== undefined && typeof entry.isCanary !== 'boolean')
      return err(400, 'bad_request', 'Member isCanary must be boolean')
    if (!isContinuityPlatform(entry.platform))
      return err(400, 'bad_request', 'Invalid member platform')
    const parsedBuild = parseAppBuild(entry.appBuild)
    if (!parsedBuild)
      return err(400, 'bad_request', 'Invalid member appBuild')
    if (seenInBatch.has(entry.accountId))
      return err(
        409,
        'duplicate_assignment',
        'Duplicate account assignment in request'
      )
    seenInBatch.add(entry.accountId)
    parsed.push({
      accountId: entry.accountId,
      priorData: entry.priorData,
      isCanary: entry.isCanary === true,
      platform: entry.platform,
      appBuild: parsedBuild.raw,
    })
  }

  const cohort = await db
    .select()
    .from(continuityCohorts)
    .where(eq(continuityCohorts.cohortId, input.cohortId))
    .get()
  if (!cohort) return err(404, 'cohort_not_found', 'Cohort not found')
  if (cohort.status !== 'draft')
    return err(
      409,
      'cohort_frozen',
      'Cohort is frozen or enrolled and cannot be modified'
    )

  const existingCountRow = await db
    .select({ total: count() })
    .from(continuityAssignments)
    .where(eq(continuityAssignments.cohortId, input.cohortId))
    .get()

  const accountIds = parsed.map((member) => member.accountId)
  for (let i = 0; i < accountIds.length; i += D1_IN_CLAUSE_CHUNK_SIZE) {
    const chunk = accountIds.slice(i, i + D1_IN_CLAUSE_CHUNK_SIZE)
    const conflicts = await db
      .select({ id: continuityAssignments.id })
      .from(continuityAssignments)
      .where(
        and(
          eq(
            continuityAssignments.migrationVersion,
            CONTINUITY_MIGRATION_VERSION
          ),
          inArray(continuityAssignments.accountId, chunk)
        )
      )
      .all()
    if (conflicts.length > 0) {
      return err(
        409,
        'duplicate_assignment',
        'One or more accounts are already assigned for migration version 2'
      )
    }
  }

  const currentAssigned = existingCountRow?.total ?? 0
  if (currentAssigned + parsed.length > cohort.plannedMemberCount) {
    return err(
      400,
      'exceeds_planned_members',
      'Assigned members cannot exceed cohort plannedMemberCount'
    )
  }

  const now = input.now ?? Date.now()
  const batchSize = parsed.length
  const batchScope = `cohort_batch:${input.cohortId}`
  const batchToken = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(12)))

  // Statement 0 acquires the per-request transactional sentinel iff the cohort
  // is still draft and has room for the entire batch.
  const sentinelInsert = db.insert(continuityObservations).select(
    sql`SELECT
        NULL,
        ${batchScope},
        'cohort_member_batch',
        ${batchToken},
        'passed',
        ${now}
      WHERE EXISTS (
        SELECT 1 FROM continuity_cohorts AS c
        WHERE c.cohort_id = ${input.cohortId}
          AND c.status = 'draft'
          AND (
            SELECT COUNT(*) FROM continuity_assignments AS existing
            WHERE existing.cohort_id = c.cohort_id
          ) + ${batchSize} <= c.planned_member_count
      )`
  )

  const memberInserts = parsed.map((member) =>
    db.insert(continuityAssignments).select(
      sql`SELECT
          NULL,
          ${input.cohortId},
          ${member.accountId},
          ${CONTINUITY_MIGRATION_VERSION},
          ${member.priorData ? 1 : 0},
          ${member.isCanary ? 1 : 0},
          ${member.platform},
          ${member.appBuild},
          ${member.appBuild},
          NULL,
          'not_started',
          NULL,
          NULL,
          NULL,
          0,
          0,
          0,
          0,
          0,
          NULL,
          NULL,
          NULL,
          ${now},
          NULL,
          NULL,
          NULL,
          ${now}
        WHERE EXISTS (
          SELECT 1 FROM continuity_observations AS s
          WHERE s.scope_key = ${batchScope}
            AND s.observation_kind = 'cohort_member_batch'
            AND s.dedup_key = ${batchToken}
        )
        AND EXISTS (
          SELECT 1 FROM continuity_cohorts AS c
          WHERE c.cohort_id = ${input.cohortId}
            AND c.status = 'draft'
        )`
    )
  )

  const sentinelCleanup = db
    .delete(continuityObservations)
    .where(
      and(
        eq(continuityObservations.scopeKey, batchScope),
        eq(continuityObservations.observationKind, 'cohort_member_batch'),
        eq(continuityObservations.dedupKey, batchToken)
      )
    )

  const statements: BatchItem<'sqlite'>[] = [
    sentinelInsert,
    ...memberInserts,
    sentinelCleanup,
  ]

  try {
    const results = await db.batch(
      statements as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
    )
    const sentinelAcquired = batchChanges(results[0]) === 1
    const addedCount = results
      .slice(1, 1 + parsed.length)
      .reduce((sum, result) => sum + batchChanges(result), 0)

    if (!sentinelAcquired || addedCount !== parsed.length) {
      const latestCohort = await db
        .select({ status: continuityCohorts.status })
        .from(continuityCohorts)
        .where(eq(continuityCohorts.cohortId, input.cohortId))
        .get()
      if (latestCohort?.status !== 'draft') {
        return err(
          409,
          'cohort_frozen',
          'Cohort was frozen concurrently before members could be added'
        )
      }
      return err(
        409,
        'exceeds_planned_members',
        'Concurrent member additions exceeded cohort plannedMemberCount'
      )
    }

    const updatedCountRow = await db
      .select({ total: count() })
      .from(continuityAssignments)
      .where(eq(continuityAssignments.cohortId, input.cohortId))
      .get()

    return {
      ok: true,
      cohortId: input.cohortId,
      addedCount,
      assignedCount: updatedCountRow?.total ?? currentAssigned + addedCount,
      plannedMemberCount: cohort.plannedMemberCount,
    }
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return err(
        409,
        'duplicate_assignment',
        'One or more accounts are already assigned for migration version 2'
      )
    }
    throw error
  }
}

export const freezeCohort = async (
  db: ContinuityDb,
  input: { cohortId: unknown; now?: number }
): Promise<
  | {
      ok: true
      cohort: {
        cohortId: string
        migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
        status: 'frozen'
        frozenMemberCount: number
        plannedMemberCount: number
        frozenAt: number
      }
    }
  | RolloutControlError
> => {
  if (!isCohortId(input.cohortId))
    return err(400, 'bad_request', 'Invalid cohortId')

  const cohort = await db
    .select()
    .from(continuityCohorts)
    .where(eq(continuityCohorts.cohortId, input.cohortId))
    .get()
  if (!cohort) return err(404, 'cohort_not_found', 'Cohort not found')
  if (cohort.status !== 'draft')
    return err(
      409,
      'cohort_already_frozen',
      'Cohort is already frozen or enrolled'
    )

  const memberCountRow = await db
    .select({ total: count() })
    .from(continuityAssignments)
    .where(eq(continuityAssignments.cohortId, input.cohortId))
    .get()
  const memberCount = memberCountRow?.total ?? 0
  if (memberCount === 0)
    return err(400, 'empty_cohort', 'Cannot freeze a cohort with zero members')
  if (memberCount > cohort.plannedMemberCount)
    return err(
      400,
      'exceeds_planned_members',
      'Member count exceeds plannedMemberCount'
    )

  const now = input.now ?? Date.now()
  const result = await db
    .update(continuityCohorts)
    .set({
      status: 'frozen',
      frozenAt: new Date(now),
      frozenMemberCount: sql`(
        SELECT COUNT(*) FROM ${continuityAssignments}
        WHERE cohort_id = ${input.cohortId}
      )`,
    })
    .where(
      and(
        eq(continuityCohorts.cohortId, input.cohortId),
        eq(continuityCohorts.status, 'draft'),
        sql`(SELECT COUNT(*) FROM ${continuityAssignments} WHERE cohort_id = ${input.cohortId}) > 0`,
        sql`(SELECT COUNT(*) FROM ${continuityAssignments} WHERE cohort_id = ${input.cohortId}) <= ${continuityCohorts.plannedMemberCount}`
      )
    )

  if (batchChanges(result) === 0)
    return err(409, 'cohort_already_frozen', 'Cohort state changed concurrently')

  const updated = await db
    .select()
    .from(continuityCohorts)
    .where(eq(continuityCohorts.cohortId, input.cohortId))
    .get()

  return {
    ok: true,
    cohort: {
      cohortId: input.cohortId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      status: 'frozen',
      frozenMemberCount: updated?.frozenMemberCount ?? memberCount,
      plannedMemberCount: cohort.plannedMemberCount,
      frozenAt: updated?.frozenAt?.getTime() ?? now,
    },
  }
}

/**
 * Activates the first frozen canary cohort or expands rollout to the next
 * frozen cohort.
 *
 * Enforces ALL preconditions BOTH in preflight (for crisp operator diagnostics)
 * AND directly inside the atomic SQLite `UPDATE` `WHERE` clause:
 * - Migration-wide eligible populations frozen and cumulative enrolled + target
 *   with-data and no-data assignment counts `<=` frozen eligible populations.
 * - First expansion (`stage_order = 0`) restricted to a controlled canary group:
 *   `>= 1` prior-data canary AND ALL members designated `is_canary = 1`
 *   (including any no-data members).
 * - Subsequent expansions (`stage_order > 0`) require zero unresolved enrolled
 *   assignments, zero overdue live attempts, and `>= 1` verified explicit
 *   `is_canary = 1` enrolled prior-data `clean_device_restore` attempt with
 *   verified clean recovery proof.
 */
export const expandRolloutToCohort = async (
  db: ContinuityDb,
  input: {
    cohortId: unknown
    expectedStateVersion: unknown
    confirm: unknown
    now?: number
    stalledThresholdMs?: number
  }
): Promise<
  | {
      ok: true
      rollout: {
        status: 'active'
        stateVersion: number
        activeCohortId: string
        stageOrder: number
        activatedAt: number
      }
    }
  | RolloutControlError
> => {
  if (!isCohortId(input.cohortId))
    return err(400, 'bad_request', 'Invalid cohortId')
  if (
    typeof input.expectedStateVersion !== 'number' ||
    !Number.isInteger(input.expectedStateVersion) ||
    input.expectedStateVersion < 0
  ) {
    return err(
      400,
      'bad_request',
      'expectedStateVersion must be a non-negative integer'
    )
  }
  if (input.confirm !== CONTINUITY_CONFIRMATIONS.expandRollout) {
    return err(
      400,
      'confirmation_required',
      `confirm must be "${CONTINUITY_CONFIRMATIONS.expandRollout}"`
    )
  }

  const now = input.now ?? Date.now()
  await ensureRolloutStateRow(db, now)

  const [stateRow, cohort, gate, targetMembers, enrolledCounts] =
    await Promise.all([
      db
        .select()
        .from(continuityRolloutState)
        .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
        .get(),
      db
        .select()
        .from(continuityCohorts)
        .where(eq(continuityCohorts.cohortId, input.cohortId))
        .get(),
      evaluateExpansionGate(db, {
        now,
        stalledThresholdMs: input.stalledThresholdMs,
      }),
      db
        .select({
          priorData: continuityAssignments.priorData,
          isCanary: continuityAssignments.isCanary,
        })
        .from(continuityAssignments)
        .where(eq(continuityAssignments.cohortId, input.cohortId))
        .all(),
      db
        .select({
          priorData: continuityAssignments.priorData,
        })
        .from(continuityAssignments)
        .innerJoin(
          continuityCohorts,
          eq(continuityCohorts.cohortId, continuityAssignments.cohortId)
        )
        .where(
          and(
            eq(
              continuityAssignments.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            ),
            inArray(continuityCohorts.status, ['active', 'completed'])
          )
        )
        .all(),
    ])

  if (!cohort) return err(404, 'cohort_not_found', 'Cohort not found')
  if (cohort.status === 'draft' || cohort.frozenAt == null) {
    return err(
      409,
      'cohort_not_frozen',
      'Cohort must be frozen before enrollment'
    )
  }
  if (cohort.status !== 'frozen') {
    return err(
      409,
      'cohort_already_enrolled',
      'Cohort is already active or completed'
    )
  }
  if (!stateRow || stateRow.stateVersion !== input.expectedStateVersion) {
    return err(
      409,
      'state_version_conflict',
      'Rollout stateVersion changed; refresh dashboard before expanding'
    )
  }
  if (!gate.canExpand) {
    return err(
      409,
      'expansion_blocked',
      'Expansion blocked by unresolved rollout state, denominator, canary, or cohort outcomes',
      { expansionGate: gate }
    )
  }

  // First expansion MUST be a controlled canary cohort: >=1 prior-data canary
  // AND every member designated isCanary (including no-data users).
  if (stateRow.stageOrder === 0) {
    const hasPriorDataCanary = targetMembers.some(
      (m) => m.priorData && m.isCanary
    )
    const hasNonCanary = targetMembers.some((m) => !m.isCanary)
    if (!hasPriorDataCanary || hasNonCanary) {
      return err(
        409,
        'first_cohort_must_be_canary',
        'First rollout cohort must contain at least one prior-data canary and have all members designated as canaries'
      )
    }
  }

  // Cumulative assignment bounds across enrolled + target <= frozen populations.
  const cumulativeWithData =
    enrolledCounts.filter((m) => m.priorData).length +
    targetMembers.filter((m) => m.priorData).length
  const cumulativeNoData =
    enrolledCounts.filter((m) => !m.priorData).length +
    targetMembers.filter((m) => !m.priorData).length
  if (
    cumulativeWithData > (stateRow.eligibleWithDataPopulation ?? 0) ||
    cumulativeNoData > (stateRow.eligibleNoDataPopulation ?? 0)
  ) {
    return err(
      409,
      'exceeds_frozen_population',
      'Cumulative enrolled + target assignments exceed frozen eligible populations'
    )
  }

  const nextStage = stateRow.stageOrder + 1
  const nextVersion = stateRow.stateVersion + 1
  const previousActiveId = stateRow.activeCohortId

  // Full atomic SQL gate eliminating preflight-to-commit TOCTOU windows.
  const stateMatches = and(
    eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
    eq(continuityRolloutState.stateVersion, input.expectedStateVersion),
    sql`${continuityRolloutState.status} != 'paused'`,
    sql`${continuityRolloutState.populationFrozenAt} IS NOT NULL`,
    sql`${continuityRolloutState.eligibleWithDataPopulation} > 0`,
    sql`NOT EXISTS (SELECT 1 FROM ${continuityIncidents} WHERE acknowledged_at IS NULL)`,
    sql`EXISTS (
      SELECT 1 FROM ${continuityCohorts}
      WHERE cohort_id = ${input.cohortId}
        AND status = 'frozen'
        AND frozen_at IS NOT NULL
        AND COALESCE(frozen_member_count, 0) > 0
    )`,
    // Cumulative with-data and no-data bounds across enrolled + target.
    sql`(
      SELECT COUNT(*) FROM ${continuityAssignments} a
      INNER JOIN ${continuityCohorts} c ON c.cohort_id = a.cohort_id
      WHERE a.migration_version = ${CONTINUITY_MIGRATION_VERSION}
        AND a.prior_data = 1
        AND (c.status IN ('active', 'completed') OR c.cohort_id = ${input.cohortId})
    ) <= ${continuityRolloutState.eligibleWithDataPopulation}`,
    sql`(
      SELECT COUNT(*) FROM ${continuityAssignments} a
      INNER JOIN ${continuityCohorts} c ON c.cohort_id = a.cohort_id
      WHERE a.migration_version = ${CONTINUITY_MIGRATION_VERSION}
        AND a.prior_data = 0
        AND (c.status IN ('active', 'completed') OR c.cohort_id = ${input.cohortId})
    ) <= COALESCE(${continuityRolloutState.eligibleNoDataPopulation}, 0)`,
    // Zero unresolved enrolled assignments and zero overdue live attempts.
    sql`NOT EXISTS (
      SELECT 1 FROM ${continuityAssignments} a
      INNER JOIN ${continuityCohorts} c ON c.cohort_id = a.cohort_id
      WHERE c.status IN ('active', 'completed')
        AND a.migration_version = ${CONTINUITY_MIGRATION_VERSION}
        AND a.outcome != 'verified'
    )`,
    sql`NOT EXISTS (
      SELECT 1 FROM ${continuityAttempts} t
      INNER JOIN ${continuityCohorts} c ON c.cohort_id = t.cohort_id
      WHERE c.status IN ('active', 'completed')
        AND t.status IN ('started', 'verifying')
        AND t.deadline_at <= ${now}
    )`,
    // Stage 0 -> controlled canary cohort; Stage > 0 -> verified explicit canary in enrolled cohort.
    sql`(
      (${continuityRolloutState.stageOrder} = 0
        AND EXISTS (
          SELECT 1 FROM ${continuityAssignments}
          WHERE cohort_id = ${input.cohortId}
            AND prior_data = 1
            AND is_canary = 1
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${continuityAssignments}
          WHERE cohort_id = ${input.cohortId}
            AND is_canary = 0
        ))
      OR (${continuityRolloutState.stageOrder} > 0
        AND EXISTS (
          SELECT 1 FROM ${continuityAttempts} ca
          INNER JOIN ${continuityAssignments} a ON a.id = ca.assignment_id
          INNER JOIN ${continuityCohorts} c ON c.cohort_id = ca.cohort_id
          WHERE a.is_canary = 1
            AND a.outcome = 'verified'
            AND c.status IN ('active', 'completed')
            AND ca.device_mode = 'clean_device_restore'
            AND ca.had_prior_data = 1
            AND ca.clean_recovery_proof_status = 'passed'
            AND ca.status = 'verified'
        ))
    )`
  )

  const results = await db.batch([
    db
      .update(continuityRolloutState)
      .set({
        status: 'active',
        activeCohortId: input.cohortId,
        stageOrder: nextStage,
        stateVersion: nextVersion,
        updatedAt: new Date(now),
      })
      .where(stateMatches),
    db
      .update(continuityCohorts)
      .set({
        status: 'completed',
        completedAt: new Date(now),
      })
      .where(
        and(
          previousActiveId
            ? eq(continuityCohorts.cohortId, previousActiveId)
            : sql`0`,
          eq(continuityCohorts.status, 'active'),
          sql`EXISTS (
            SELECT 1 FROM ${continuityRolloutState}
            WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
              AND state_version = ${nextVersion}
              AND active_cohort_id = ${input.cohortId}
          )`
        )
      ),
    db
      .update(continuityCohorts)
      .set({
        status: 'active',
        stageOrder: nextStage,
        activatedAt: new Date(now),
      })
      .where(
        and(
          eq(continuityCohorts.cohortId, input.cohortId),
          eq(continuityCohorts.status, 'frozen'),
          sql`EXISTS (
            SELECT 1 FROM ${continuityRolloutState}
            WHERE id = ${CONTINUITY_ROLLOUT_STATE_ID}
              AND state_version = ${nextVersion}
              AND active_cohort_id = ${input.cohortId}
          )`
        )
      ),
  ])

  if (batchChanges(results[0]) === 0) {
    return err(
      409,
      'state_version_conflict',
      'Rollout state or expansion gates changed concurrently; expansion aborted'
    )
  }

  return {
    ok: true,
    rollout: {
      status: 'active',
      stateVersion: nextVersion,
      activeCohortId: input.cohortId,
      stageOrder: nextStage,
      activatedAt: now,
    },
  }
}

export const pauseRollout = async (
  db: ContinuityDb,
  input: {
    expectedStateVersion: unknown
    reason: unknown
    now?: number
  }
): Promise<
  | {
      ok: true
      rollout: {
        status: 'paused'
        stateVersion: number
        pauseReason: 'manual'
        pausedAt: number
        verificationAndRecoveryOpen: true
      }
    }
  | RolloutControlError
> => {
  if (
    typeof input.expectedStateVersion !== 'number' ||
    !Number.isInteger(input.expectedStateVersion) ||
    input.expectedStateVersion < 0
  ) {
    return err(
      400,
      'bad_request',
      'expectedStateVersion must be a non-negative integer'
    )
  }
  if (!isReasonCode(input.reason))
    return err(400, 'bad_request', 'Invalid reason code')

  const now = input.now ?? Date.now()
  await ensureRolloutStateRow(db, now)

  const current = await db
    .select({
      status: continuityRolloutState.status,
      stateVersion: continuityRolloutState.stateVersion,
    })
    .from(continuityRolloutState)
    .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
    .get()
  if (current?.status === 'paused') {
    return err(
      409,
      'rollout_already_paused',
      'Rollout is already paused; cannot overwrite active pause metadata'
    )
  }

  const result = await db
    .update(continuityRolloutState)
    .set({
      status: 'paused',
      pauseReason: 'manual',
      pausedAt: new Date(now),
      pauseFirstIncidentId: null,
      pauseIncidentId: null,
      stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
        eq(continuityRolloutState.stateVersion, input.expectedStateVersion),
        sql`${continuityRolloutState.status} != 'paused'`
      )
    )

  if (batchChanges(result) === 0) {
    return err(
      409,
      'state_version_conflict',
      'Rollout stateVersion changed; refresh dashboard before pausing'
    )
  }

  return {
    ok: true,
    rollout: {
      status: 'paused',
      stateVersion: input.expectedStateVersion + 1,
      pauseReason: 'manual',
      pausedAt: now,
      verificationAndRecoveryOpen: true,
    },
  }
}

export const acknowledgeIncident = async (
  db: ContinuityDb,
  input: {
    incidentNumber: unknown
    acknowledgedCode: unknown
    confirm: unknown
    now?: number
  }
): Promise<
  | {
      ok: true
      incidentNumber: number
      acknowledgedAt: number
      acknowledgedCode: string
      remainingUnacknowledged: number
    }
  | RolloutControlError
> => {
  if (
    typeof input.incidentNumber !== 'number' ||
    !Number.isInteger(input.incidentNumber) ||
    input.incidentNumber < 1
  ) {
    return err(400, 'bad_request', 'incidentNumber must be a positive integer')
  }
  if (!isReasonCode(input.acknowledgedCode))
    return err(400, 'bad_request', 'Invalid acknowledgedCode')
  if (input.confirm !== CONTINUITY_CONFIRMATIONS.acknowledgeIncident) {
    return err(
      400,
      'confirmation_required',
      `confirm must be "${CONTINUITY_CONFIRMATIONS.acknowledgeIncident}"`
    )
  }

  const incident = await db
    .select({
      id: continuityIncidents.id,
      acknowledgedAt: continuityIncidents.acknowledgedAt,
      acknowledgedCode: continuityIncidents.acknowledgedCode,
    })
    .from(continuityIncidents)
    .where(eq(continuityIncidents.id, input.incidentNumber))
    .get()
  if (!incident) return err(404, 'incident_not_found', 'Incident not found')

  const now = input.now ?? Date.now()
  if (incident.acknowledgedAt == null) {
    await db
      .update(continuityIncidents)
      .set({
        acknowledgedAt: new Date(now),
        acknowledgedCode: input.acknowledgedCode,
      })
      .where(
        and(
          eq(continuityIncidents.id, input.incidentNumber),
          isNull(continuityIncidents.acknowledgedAt)
        )
      )
  }

  const [updated, remainingRow] = await Promise.all([
    db
      .select({
        acknowledgedAt: continuityIncidents.acknowledgedAt,
        acknowledgedCode: continuityIncidents.acknowledgedCode,
      })
      .from(continuityIncidents)
      .where(eq(continuityIncidents.id, input.incidentNumber))
      .get(),
    db
      .select({ total: count() })
      .from(continuityIncidents)
      .where(isNull(continuityIncidents.acknowledgedAt))
      .get(),
  ])

  return {
    ok: true,
    incidentNumber: input.incidentNumber,
    acknowledgedAt: updated?.acknowledgedAt?.getTime() ?? now,
    acknowledgedCode: updated?.acknowledgedCode ?? input.acknowledgedCode,
    remainingUnacknowledged: remainingRow?.total ?? 0,
  }
}

/**
 * Records durable remediation metadata for a confirmed incident and raises
 * `min_app_build` / `min_app_build_sort_key` MONOTONICALLY inside SQLite (never
 * downgrading under concurrency and never keying off timestamps).
 */
export const recordRemediation = async (
  db: ContinuityDb,
  input: {
    incidentNumber: unknown
    remediationCode: unknown
    fixedAppBuild: unknown
    confirm: unknown
    now?: number
  }
): Promise<
  | {
      ok: true
      remediation: {
        incidentNumber: number
        remediationCode: string
        fixedAppBuild: string
        minAppBuild: string
        remediatedAt: number
        stateVersion: number
      }
    }
  | RolloutControlError
> => {
  if (
    typeof input.incidentNumber !== 'number' ||
    !Number.isInteger(input.incidentNumber) ||
    input.incidentNumber < 1
  ) {
    return err(400, 'bad_request', 'incidentNumber must be a positive integer')
  }
  if (!isReasonCode(input.remediationCode))
    return err(400, 'bad_request', 'Invalid remediationCode')
  const parsedBuild = parseAppBuild(input.fixedAppBuild)
  if (!parsedBuild) {
    return err(
      400,
      'invalid_fixed_app_build',
      'fixedAppBuild must be a valid major.minor.patch[+build] version'
    )
  }
  if (input.confirm !== CONTINUITY_CONFIRMATIONS.recordRemediation) {
    return err(
      400,
      'confirmation_required',
      `confirm must be "${CONTINUITY_CONFIRMATIONS.recordRemediation}"`
    )
  }

  const incident = await db
    .select({
      id: continuityIncidents.id,
      createdAt: continuityIncidents.createdAt,
    })
    .from(continuityIncidents)
    .where(eq(continuityIncidents.id, input.incidentNumber))
    .get()
  if (!incident) return err(404, 'incident_not_found', 'Incident not found')

  const now = Math.max(input.now ?? Date.now(), incident.createdAt.getTime())
  const notRemediatedYet = sql`NOT EXISTS (
    SELECT 1 FROM ${continuityRemediations}
    WHERE incident_id = ${input.incidentNumber}
  )`

  const results = await db.batch([
    ensureRolloutStateRow(db, now),
    // Atomic monotonic floor update guarded by `NOT EXISTS` BEFORE insert.
    db
      .update(continuityRolloutState)
      .set({
        minAppBuild: sql`CASE
          WHEN ${continuityRolloutState.minAppBuildSortKey} IS NULL
            OR ${parsedBuild.sortKey} > ${continuityRolloutState.minAppBuildSortKey}
          THEN ${parsedBuild.raw}
          ELSE ${continuityRolloutState.minAppBuild}
        END`,
        minAppBuildSortKey: sql`CASE
          WHEN ${continuityRolloutState.minAppBuildSortKey} IS NULL
            OR ${parsedBuild.sortKey} > ${continuityRolloutState.minAppBuildSortKey}
          THEN ${parsedBuild.sortKey}
          ELSE ${continuityRolloutState.minAppBuildSortKey}
        END`,
        stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
        updatedAt: new Date(now),
      })
      .where(
        and(
          eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
          notRemediatedYet
        )
      ),
    db
      .insert(continuityRemediations)
      .values({
        incidentId: input.incidentNumber,
        remediationCode: input.remediationCode,
        fixedAppBuild: parsedBuild.raw,
        fixedAppBuildSortKey: parsedBuild.sortKey,
        remediatedAt: new Date(now),
      })
      .onConflictDoNothing({ target: continuityRemediations.incidentId }),
  ])

  if (batchChanges(results[2]) === 0) {
    return err(
      409,
      'remediation_already_recorded',
      'Remediation has already been recorded for this incident'
    )
  }

  const updated = await db
    .select({
      minAppBuild: continuityRolloutState.minAppBuild,
      stateVersion: continuityRolloutState.stateVersion,
    })
    .from(continuityRolloutState)
    .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
    .get()

  return {
    ok: true,
    remediation: {
      incidentNumber: input.incidentNumber,
      remediationCode: input.remediationCode,
      fixedAppBuild: parsedBuild.raw,
      minAppBuild: updated?.minAppBuild ?? parsedBuild.raw,
      remediatedAt: now,
      stateVersion: updated?.stateVersion ?? 1,
    },
  }
}

/**
 * Resumes migration starts after a pause — or resets to `disabled` (default
 * DENY) when paused before the first cohort was activated.
 *
 * For incident pauses, atomically enforces ALL durable preconditions inside
 * SQLite on current `state_version` + `pause_first_incident_id` +
 * `pause_incident_id`:
 * - Zero unacknowledged incidents
 * - Zero unremediated incidents with `id >= COALESCE(pause_first_incident_id, 1)`
 * - Zero affected accounts lacking post-remediation verification
 * - Zero affected `(cohort_id, platform)` groups with failed assignments or
 *   without a post-remediation verified attempt on a fixed build
 * - Fresh post-remediation explicit `is_canary = 1` enrolled with-data
 *   `clean_device_restore` canary started AND completed after the latest
 *   pause-window remediation on a build `>= min_app_build_sort_key`
 */
export const resumeRollout = async (
  db: ContinuityDb,
  input: {
    expectedStateVersion: unknown
    expectedPauseIncidentNumber: unknown
    confirm: unknown
    reason: unknown
    now?: number
  }
): Promise<
  | {
      ok: true
      rollout: {
        status: 'active' | 'disabled'
        stateVersion: number
        activeCohortId: string | null
        minAppBuild: string | null
        stickyIncidentTotal: number
      }
    }
  | RolloutControlError
> => {
  if (
    typeof input.expectedStateVersion !== 'number' ||
    !Number.isInteger(input.expectedStateVersion) ||
    input.expectedStateVersion < 0
  ) {
    return err(
      400,
      'bad_request',
      'expectedStateVersion must be a non-negative integer'
    )
  }
  if (
    input.expectedPauseIncidentNumber !== null &&
    (typeof input.expectedPauseIncidentNumber !== 'number' ||
      !Number.isInteger(input.expectedPauseIncidentNumber) ||
      input.expectedPauseIncidentNumber < 1)
  ) {
    return err(
      400,
      'bad_request',
      'expectedPauseIncidentNumber must be a positive integer or null'
    )
  }
  if (input.confirm !== CONTINUITY_CONFIRMATIONS.resumeStarts) {
    return err(
      400,
      'confirmation_required',
      `confirm must be "${CONTINUITY_CONFIRMATIONS.resumeStarts}"`
    )
  }
  if (!isReasonCode(input.reason))
    return err(400, 'bad_request', 'Invalid reason code')

  const now = input.now ?? Date.now()
  const [stateRow, resumeGate] = await Promise.all([
    db
      .select()
      .from(continuityRolloutState)
      .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
      .get(),
    evaluateResumeGate(db),
  ])

  const status: ContinuityRolloutStatus = stateRow?.status ?? 'disabled'
  if (!stateRow || status !== 'paused')
    return err(409, 'rollout_not_paused', 'Rollout is not currently paused')
  if (stateRow.stateVersion !== input.expectedStateVersion) {
    return err(
      409,
      'state_version_conflict',
      'Rollout stateVersion changed; refresh dashboard before resuming'
    )
  }
  const currentPauseIncident = stateRow.pauseIncidentId ?? null
  if (currentPauseIncident !== input.expectedPauseIncidentNumber) {
    return err(
      409,
      'pause_incident_mismatch',
      'expectedPauseIncidentNumber does not match the active pause incident'
    )
  }

  if (!resumeGate.canResume) {
    const primaryCode = resumeGate.blockedReasons[0] ?? 'resume_blocked'
    return err(
      409,
      primaryCode,
      'Cannot resume rollout until all post-incident remediation, reverification, and canary gates pass',
      { resumeGate }
    )
  }

  const nextStatus: 'active' | 'disabled' = stateRow.activeCohortId
    ? 'active'
    : 'disabled'

  const incidentMatchSql =
    input.expectedPauseIncidentNumber === null
      ? and(
          isNull(continuityRolloutState.pauseIncidentId),
          isNull(continuityRolloutState.pauseFirstIncidentId)
        )
      : and(
          eq(
            continuityRolloutState.pauseIncidentId,
            input.expectedPauseIncidentNumber
          ),
          stateRow.pauseFirstIncidentId === null
            ? isNull(continuityRolloutState.pauseFirstIncidentId)
            : eq(
                continuityRolloutState.pauseFirstIncidentId,
                stateRow.pauseFirstIncidentId
              )
        )

  const activeCohortGuardSql = stateRow.activeCohortId
    ? sql`EXISTS (
        SELECT 1 FROM ${continuityCohorts}
        WHERE cohort_id = ${stateRow.activeCohortId}
          AND status = 'active'
          AND frozen_at IS NOT NULL
      )`
    : isNull(continuityRolloutState.activeCohortId)

  const pauseWindowIncidentsSql = sql`(
    i.migration_version = ${CONTINUITY_MIGRATION_VERSION}
    AND i.id >= COALESCE(${continuityRolloutState.pauseFirstIncidentId}, 1)
  )`
  const latestRemediationIdSql = sql`COALESCE((
    SELECT MAX(r_max.id)
    FROM ${continuityRemediations} r_max
    INNER JOIN ${continuityIncidents} i_max ON i_max.id = r_max.incident_id
    WHERE i_max.migration_version = ${CONTINUITY_MIGRATION_VERSION}
      AND i_max.id >= COALESCE(${continuityRolloutState.pauseFirstIncidentId}, 1)
  ), 0)`

  const postIncidentSqlGuards =
    input.expectedPauseIncidentNumber != null
      ? [
          // Every incident in the current monotonic pause window has a remediation row.
          sql`EXISTS (
            SELECT 1 FROM ${continuityRemediations}
            WHERE incident_id = ${input.expectedPauseIncidentNumber}
          )`,
          sql`NOT EXISTS (
            SELECT 1 FROM ${continuityIncidents} i
            WHERE ${pauseWindowIncidentsSql}
              AND NOT EXISTS (
                SELECT 1 FROM ${continuityRemediations} r
                WHERE r.incident_id = i.id
              )
          )`,
          ...(stateRow.activeCohortId
            ? [
                // Every affected enrolled account has a post-remediation verified attempt on a fixed build.
                sql`NOT EXISTS (
                  SELECT 1 FROM ${continuityIncidents} i
                  INNER JOIN ${continuityAssignments} a ON a.id = i.assignment_id
                  INNER JOIN ${continuityCohorts} ac ON ac.cohort_id = a.cohort_id
                  WHERE ${pauseWindowIncidentsSql}
                    AND ac.status IN ('active', 'completed')
                    AND (
                      a.outcome != 'verified'
                      OR NOT EXISTS (
                        SELECT 1 FROM ${continuityAttempts} ata
                        WHERE ata.assignment_id = a.id
                          AND ata.status = 'verified'
                          AND ata.remediation_watermark > 0
                          AND ata.remediation_watermark >= ${latestRemediationIdSql}
                          AND (
                            ${continuityRolloutState.minAppBuildSortKey} IS NULL
                            OR ata.app_build_sort_key >= ${continuityRolloutState.minAppBuildSortKey}
                          )
                      )
                    )
                )`,
                // Every affected enrolled (cohort, platform) group has no failed assignments
                // and at least one post-remediation verified attempt on a fixed build.
                sql`NOT EXISTS (
                  SELECT 1 FROM ${continuityIncidents} i
                  WHERE ${pauseWindowIncidentsSql}
                    AND i.cohort_id != 'unscoped'
                    AND EXISTS (
                      SELECT 1 FROM ${continuityAssignments} ga
                      INNER JOIN ${continuityCohorts} gc ON gc.cohort_id = ga.cohort_id
                      WHERE ga.cohort_id = i.cohort_id
                        AND ga.platform = i.platform
                        AND gc.status IN ('active', 'completed')
                    )
                    AND (
                      EXISTS (
                        SELECT 1 FROM ${continuityAssignments} ga
                        INNER JOIN ${continuityCohorts} gc ON gc.cohort_id = ga.cohort_id
                        WHERE ga.cohort_id = i.cohort_id
                          AND ga.platform = i.platform
                          AND gc.status IN ('active', 'completed')
                          AND ga.outcome = 'failed'
                      )
                      OR NOT EXISTS (
                        SELECT 1 FROM ${continuityAttempts} gta
                        INNER JOIN ${continuityAssignments} gaa ON gaa.id = gta.assignment_id
                        INNER JOIN ${continuityCohorts} gtc ON gtc.cohort_id = gta.cohort_id
                        WHERE gta.cohort_id = i.cohort_id
                          AND gta.platform = i.platform
                          AND gtc.status IN ('active', 'completed')
                          AND gaa.outcome = 'verified'
                          AND gta.status = 'verified'
                          AND gta.remediation_watermark > 0
                          AND gta.remediation_watermark >= ${latestRemediationIdSql}
                          AND (
                            ${continuityRolloutState.minAppBuildSortKey} IS NULL
                            OR gta.app_build_sort_key >= ${continuityRolloutState.minAppBuildSortKey}
                          )
                      )
                    )
                )`,
                // Fresh post-remediation explicit canary rerun on a fixed build in an enrolled cohort.
                sql`EXISTS (
                  SELECT 1 FROM ${continuityAttempts} ca
                  INNER JOIN ${continuityAssignments} a ON a.id = ca.assignment_id
                  INNER JOIN ${continuityCohorts} c ON c.cohort_id = ca.cohort_id
                  WHERE a.is_canary = 1
                    AND a.outcome = 'verified'
                    AND c.status IN ('active', 'completed')
                    AND ca.device_mode = 'clean_device_restore'
                    AND ca.had_prior_data = 1
                    AND ca.clean_recovery_proof_status = 'passed'
                    AND ca.status = 'verified'
                    AND ca.remediation_watermark > 0
                    AND ca.remediation_watermark >= ${latestRemediationIdSql}
                    AND (
                      ${continuityRolloutState.minAppBuildSortKey} IS NULL
                      OR ca.app_build_sort_key >= ${continuityRolloutState.minAppBuildSortKey}
                    )
                )`,
              ]
            : []),
        ]
      : []

  const result = await db
    .update(continuityRolloutState)
    .set({
      status: nextStatus,
      pauseReason: null,
      pausedAt: null,
      pauseFirstIncidentId: null,
      pauseIncidentId: null,
      stateVersion: sql`${continuityRolloutState.stateVersion} + 1`,
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID),
        eq(continuityRolloutState.status, 'paused'),
        eq(continuityRolloutState.stateVersion, input.expectedStateVersion),
        incidentMatchSql,
        sql`NOT EXISTS (SELECT 1 FROM ${continuityIncidents} WHERE acknowledged_at IS NULL)`,
        activeCohortGuardSql,
        ...postIncidentSqlGuards
      )
    )

  if (batchChanges(result) === 0) {
    return err(
      409,
      'state_version_conflict',
      'Rollout state or restart gates changed concurrently; resume aborted'
    )
  }

  return {
    ok: true,
    rollout: {
      status: nextStatus,
      stateVersion: input.expectedStateVersion + 1,
      activeCohortId: stateRow.activeCohortId ?? null,
      minAppBuild: stateRow.minAppBuild ?? null,
      stickyIncidentTotal: stateRow.stickyIncidentTotal,
    },
  }
}

/**
 * Audited post-repair reopening for an assignment previously marked
 * `pre_existing_issue`. Transitions `outcome` from `pre_existing_issue` to
 * `failed` (NEVER to `verified`, and NEVER excluding the account from the
 * frozen denominator or expansion blockers) so the account can run a genuine
 * v2 verification attempt after pre-existing data repair. Never echoes
 * `accountId` in the response.
 */
export const reopenPreExistingIssue = async (
  db: ContinuityDb,
  input: {
    accountId: unknown
    repairCode: unknown
    confirm: unknown
    now?: number
  }
): Promise<
  | {
      ok: true
      cohortId: string
      outcome: 'failed'
      repairedAt: number
    }
  | RolloutControlError
> => {
  if (!isValidAccountId(input.accountId))
    return err(400, 'bad_request', 'Invalid accountId')
  if (!isReasonCode(input.repairCode))
    return err(400, 'bad_request', 'Invalid repairCode')
  if (input.confirm !== CONTINUITY_CONFIRMATIONS.reopenPreExisting) {
    return err(
      400,
      'confirmation_required',
      `confirm must be "${CONTINUITY_CONFIRMATIONS.reopenPreExisting}"`
    )
  }

  const assignment = await db
    .select({
      id: continuityAssignments.id,
      cohortId: continuityAssignments.cohortId,
      outcome: continuityAssignments.outcome,
    })
    .from(continuityAssignments)
    .where(
      and(
        eq(continuityAssignments.accountId, input.accountId),
        eq(continuityAssignments.migrationVersion, CONTINUITY_MIGRATION_VERSION)
      )
    )
    .get()
  if (!assignment)
    return err(404, 'assignment_not_found', 'Assignment not found')
  if (assignment.outcome !== 'pre_existing_issue') {
    return err(
      409,
      'not_pre_existing_issue',
      'Assignment is not in pre_existing_issue state'
    )
  }

  const now = input.now ?? Date.now()
  const result = await db
    .update(continuityAssignments)
    .set({
      outcome: 'failed',
      preExistingRepairedAt: new Date(now),
      preExistingRepairCode: input.repairCode,
      updatedAt: new Date(now),
    })
    .where(
      and(
        eq(continuityAssignments.id, assignment.id),
        eq(continuityAssignments.outcome, 'pre_existing_issue')
      )
    )
  if (batchChanges(result) === 0) {
    return err(
      409,
      'not_pre_existing_issue',
      'Assignment state changed concurrently'
    )
  }

  return {
    ok: true,
    cohortId: assignment.cohortId,
    outcome: 'failed',
    repairedAt: now,
  }
}
