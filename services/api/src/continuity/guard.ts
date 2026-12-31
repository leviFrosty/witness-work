import { and, eq, inArray, lte, sql, type SQL } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { bytesToBase64Url } from '../crypto'
import { captureFailure } from '../sentry'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_ROLLOUT_STATE_ID,
  isContinuityPlatform,
  isDedupKey,
  isDeviceMode,
  isKeyEpoch,
  isMigrationVersionV2,
  isReasonCode,
  isValidAccountId,
  parseAppBuild,
  type BeginRecoveryAttemptInput,
  type BeginRecoveryAttemptResult,
  type CanStartMigrationResult,
  type ContinuityDeviceMode,
  type ContinuityEnv,
  type ContinuityRolloutStatus,
  type RecordStartFailureInput,
  type RecordStartFailureResult,
  type StageMigrationStartInput,
  type StageMigrationStartResult,
} from './contracts'
import {
  continuityAssignments,
  continuityAttempts,
  continuityCohorts,
  continuityIncidents,
  continuityObservations,
  continuityRemediations,
  continuityRolloutState,
} from './schema'

export const continuityDb = (d1: D1Database) => drizzle(d1)
export type ContinuityDb = ReturnType<typeof continuityDb>

export const batchChanges = (result: unknown): number =>
  (result as { meta?: { changes?: number } })?.meta?.changes ?? 0

const newAttemptId = (): string =>
  bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))

const newChallengeToken = (): string =>
  bytesToBase64Url(crypto.getRandomValues(new Uint8Array(24)))

const newProbeObjectToken = (): string =>
  bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))

/**
 * Compares two strict `major.minor.patch[+build]` versions using canonical
 * parsed sort keys. Fails closed (`-1`) if either build is unparseable.
 */
export const compareAppBuilds = (actual: string, required: string): number => {
  const a = parseAppBuild(actual)
  const b = parseAppBuild(required)
  if (!a || !b) return -1
  if (a.sortKey === b.sortKey) return 0
  return a.sortKey < b.sortKey ? -1 : 1
}

/**
 * Reusable parameterized SQL predicate that holds if and only if the durable
 * rollout control row has a frozen migration-wide denominator, is explicitly
 * `active` for `cohortId`, that cohort is frozen and active, the migration
 * version is 2, and (when `appBuildSortKey` is provided) the build meets or
 * exceeds any durable `min_app_build_sort_key` floor.
 */
export const activeRolloutGuardSql = (
  cohortId: string,
  appBuildSortKey?: string
) => sql`(
  EXISTS (
    SELECT 1 FROM ${continuityRolloutState}
    WHERE ${continuityRolloutState.id} = ${CONTINUITY_ROLLOUT_STATE_ID}
      AND ${continuityRolloutState.migrationVersion} = ${CONTINUITY_MIGRATION_VERSION}
      AND ${continuityRolloutState.status} = 'active'
      AND ${continuityRolloutState.activeCohortId} = ${cohortId}
      AND ${continuityRolloutState.populationFrozenAt} IS NOT NULL
      AND ${continuityRolloutState.eligibleWithDataPopulation} > 0
      ${
        appBuildSortKey !== undefined
          ? sql`AND (${continuityRolloutState.minAppBuildSortKey} IS NULL OR ${appBuildSortKey} >= ${continuityRolloutState.minAppBuildSortKey})`
          : sql``
      }
  )
  AND EXISTS (
    SELECT 1 FROM ${continuityCohorts}
    WHERE ${continuityCohorts.cohortId} = ${cohortId}
      AND ${continuityCohorts.migrationVersion} = ${CONTINUITY_MIGRATION_VERSION}
      AND ${continuityCohorts.status} = 'active'
      AND ${continuityCohorts.frozenAt} IS NOT NULL
  )
)`

const lookupRolloutAndAssignment = async (
  db: ContinuityDb,
  accountId: string
) => {
  const [rolloutRow, assignmentRow] = await Promise.all([
    db
      .select({
        status: continuityRolloutState.status,
        activeCohortId: continuityRolloutState.activeCohortId,
        populationFrozenAt: continuityRolloutState.populationFrozenAt,
        eligibleWithDataPopulation:
          continuityRolloutState.eligibleWithDataPopulation,
        minAppBuild: continuityRolloutState.minAppBuild,
        minAppBuildSortKey: continuityRolloutState.minAppBuildSortKey,
        pauseFirstIncidentId: continuityRolloutState.pauseFirstIncidentId,
        pauseIncidentId: continuityRolloutState.pauseIncidentId,
      })
      .from(continuityRolloutState)
      .where(eq(continuityRolloutState.id, CONTINUITY_ROLLOUT_STATE_ID))
      .get(),
    db
      .select({
        assignmentId: continuityAssignments.id,
        cohortId: continuityAssignments.cohortId,
        cohortStatus: continuityCohorts.status,
        cohortFrozenAt: continuityCohorts.frozenAt,
        priorData: continuityAssignments.priorData,
        isCanary: continuityAssignments.isCanary,
        platform: continuityAssignments.platform,
        appBuild: continuityAssignments.appBuild,
        outcome: continuityAssignments.outcome,
        currentAttemptId: continuityAssignments.currentAttemptId,
        verifiedDeviceMode: continuityAssignments.verifiedDeviceMode,
        firstStartedAt: continuityAssignments.firstStartedAt,
        attemptCount: continuityAssignments.attemptCount,
      })
      .from(continuityAssignments)
      .innerJoin(
        continuityCohorts,
        eq(continuityCohorts.cohortId, continuityAssignments.cohortId)
      )
      .where(
        and(
          eq(continuityAssignments.accountId, accountId),
          eq(
            continuityAssignments.migrationVersion,
            CONTINUITY_MIGRATION_VERSION
          )
        )
      )
      .get(),
  ])

  return {
    rollout: rolloutRow ?? null,
    assignment: assignmentRow ?? null,
  }
}

/**
 * Fail-closed eligibility check for starting a new migration v2 attempt.
 *
 * Defaults to DENY in every environment. Allows an already-verified account
 * ONLY when it is a designated prior-data canary (`isCanary && priorData`)
 * previously verified on `returning_device` that is explicitly requesting a
 * `clean_device_restore` canary verification recheck.
 */
export const canStartMigration = async (
  env: ContinuityEnv,
  accountId: string,
  options: { appBuild?: string; deviceMode?: ContinuityDeviceMode } = {}
): Promise<CanStartMigrationResult> => {
  if (!env.ACCOUNTS_DB) return { allowed: false, reason: 'db_unavailable' }
  if (!isValidAccountId(accountId))
    return { allowed: false, reason: 'invalid_account' }

  try {
    const db = continuityDb(env.ACCOUNTS_DB)
    const { rollout, assignment } = await lookupRolloutAndAssignment(
      db,
      accountId
    )
    if (!rollout || rollout.status === 'disabled')
      return { allowed: false, reason: 'rollout_disabled' }
    if (rollout.status === 'paused')
      return { allowed: false, reason: 'rollout_paused' }
    if (
      rollout.populationFrozenAt == null ||
      (rollout.eligibleWithDataPopulation ?? 0) <= 0
    ) {
      return { allowed: false, reason: 'population_not_frozen' }
    }
    if (rollout.status !== 'active' || !rollout.activeCohortId)
      return { allowed: false, reason: 'rollout_inactive' }
    if (!assignment) return { allowed: false, reason: 'not_assigned' }
    if (
      assignment.cohortStatus !== 'active' ||
      assignment.cohortFrozenAt == null ||
      assignment.cohortId !== rollout.activeCohortId
    )
      return { allowed: false, reason: 'cohort_not_active' }

    const canRecheckCanaryCleanRestore =
      assignment.outcome === 'verified' &&
      assignment.isCanary &&
      assignment.priorData &&
      assignment.verifiedDeviceMode !== 'clean_device_restore' &&
      options.deviceMode === 'clean_device_restore'

    if (assignment.outcome === 'verified' && !canRecheckCanaryCleanRestore)
      return { allowed: false, reason: 'already_verified' }
    if (assignment.outcome === 'pre_existing_issue')
      return { allowed: false, reason: 'pre_existing_issue' }

    const effectiveBuild = options.appBuild ?? assignment.appBuild
    const parsedEffective = parseAppBuild(effectiveBuild)
    if (!parsedEffective)
      return { allowed: false, reason: 'build_below_minimum' }
    if (
      rollout.minAppBuildSortKey &&
      parsedEffective.sortKey < rollout.minAppBuildSortKey
    ) {
      return { allowed: false, reason: 'build_below_minimum' }
    }

    return {
      allowed: true,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      cohortId: assignment.cohortId,
      assignmentId: assignment.assignmentId,
      priorData: assignment.priorData,
      isCanary: assignment.isCanary,
      platform: assignment.platform,
      appBuild: parsedEffective.raw,
      assignmentAppBuild: assignment.appBuild,
    }
  } catch (error) {
    captureFailure(error, 'continuity/canStartMigration')
    return { allowed: false, reason: 'guard_error' }
  }
}

const findAttemptByIdempotencyKey = async (
  db: ContinuityDb,
  accountId: string,
  idempotencyKey: string
) =>
  (await db
    .select({
      id: continuityAttempts.id,
      challenge: continuityAttempts.challenge,
      probeObjectToken: continuityAttempts.probeObjectToken,
      attemptNumber: continuityAttempts.attemptNumber,
      isRecovery: continuityAttempts.isRecovery,
      status: continuityAttempts.status,
      cohortId: continuityAttempts.cohortId,
      deviceMode: continuityAttempts.deviceMode,
      targetKeyEpoch: continuityAttempts.targetKeyEpoch,
      hadPriorData: continuityAttempts.hadPriorData,
      platform: continuityAttempts.platform,
      appBuild: continuityAttempts.appBuild,
      appBuildSortKey: continuityAttempts.appBuildSortKey,
      deadlineAt: continuityAttempts.deadlineAt,
    })
    .from(continuityAttempts)
    .where(
      and(
        eq(continuityAttempts.accountId, accountId),
        eq(continuityAttempts.migrationVersion, CONTINUITY_MIGRATION_VERSION),
        eq(continuityAttempts.idempotencyKey, idempotencyKey)
      )
    )
    .get()) ?? null

/**
 * Deferred `INSERT ... SELECT` builder for `continuity_attempts` (all 45
 * columns in schema order) so `db.batch(...)` executes it atomically with
 * bound parameters inside one SQLite transaction.
 */
const attemptInsertSelect = (
  db: ContinuityDb,
  params: {
    attemptId: string
    assignmentId: number
    accountId: string
    deviceMode: ContinuityDeviceMode
    targetKeyEpoch: number
    platform: string
    appBuild: string
    appBuildSortKey: string
    idempotencyKey: string
    challenge: string
    probeObjectToken: string
    isRecovery: boolean
    now: number
    deadlineAt: number
    allowVerifiedCanaryRerun?: boolean
    allowReturningCanaryCleanRecheck?: boolean
    extraWhere: ReturnType<typeof sql>
  }
) => {
  const cleanProofInitial =
    params.deviceMode === 'clean_device_restore' ? 'pending' : 'not_required'
  const outcomeGuard = params.allowVerifiedCanaryRerun
    ? sql`a.outcome != 'pre_existing_issue'`
    : params.allowReturningCanaryCleanRecheck
      ? sql`(
          a.outcome NOT IN ('verified', 'pre_existing_issue')
          OR (
            a.outcome = 'verified'
            AND a.is_canary = 1
            AND a.prior_data = 1
            AND COALESCE(a.verified_device_mode, '') != 'clean_device_restore'
            AND ${params.deviceMode} = 'clean_device_restore'
          )
        )`
      : sql`a.outcome NOT IN ('verified', 'pre_existing_issue')`

  return db.insert(continuityAttempts).select(
    sql`SELECT
        ${params.attemptId},
        a.id,
        a.account_id,
        a.cohort_id,
        ${CONTINUITY_MIGRATION_VERSION},
        a.attempt_count + 1,
        ${params.isRecovery ? sql`1` : sql`CASE WHEN a.attempt_count > 0 THEN 1 ELSE 0 END`},
        ${params.isRecovery ? 1 : 0},
        ${params.deviceMode},
        ${params.targetKeyEpoch},
        a.prior_data,
        ${params.platform},
        ${params.appBuild},
        ${params.appBuildSortKey},
        ${params.idempotencyKey},
        ${params.challenge},
        ${params.probeObjectToken},
        NULL,
        'started',
        'pending',
        NULL,
        0,
        ${cleanProofInitial},
        NULL,
        NULL,
        'pending',
        NULL,
        NULL,
        NULL,
        'pending',
        'pending',
        'pending',
        NULL,
        'pending',
        NULL,
        NULL,
        NULL,
        'pending',
        NULL,
        NULL,
        ${params.now},
        ${params.deadlineAt},
        NULL,
        NULL,
        COALESCE((SELECT MAX(id) FROM continuity_remediations), 0)
      FROM continuity_assignments AS a
      WHERE a.id = ${params.assignmentId}
        AND a.account_id = ${params.accountId}
        AND a.migration_version = ${CONTINUITY_MIGRATION_VERSION}
        AND ${outcomeGuard}
        AND ${params.extraWhere}
        AND NOT EXISTS (
          SELECT 1 FROM continuity_attempts AS live
          WHERE live.assignment_id = a.id
            AND live.status IN ('started', 'verifying')
            AND live.deadline_at > ${params.now}
        )
      ON CONFLICT (account_id, migration_version, idempotency_key) DO NOTHING`
  )
}

const expireOverdueForAssignment = (
  db: ContinuityDb,
  assignmentId: number,
  now: number,
  guardSql?: SQL
) =>
  [
    db
      .update(continuityAssignments)
      .set({
        timedOutAttemptCount: sql`${continuityAssignments.timedOutAttemptCount} + (
          SELECT COUNT(*) FROM ${continuityAttempts}
          WHERE assignment_id = ${assignmentId}
            AND status IN ('started', 'verifying')
            AND deadline_at <= ${now}
        )`,
      })
      .where(
        and(
          eq(continuityAssignments.id, assignmentId),
          guardSql,
          sql`EXISTS (
            SELECT 1 FROM ${continuityAttempts}
            WHERE assignment_id = ${assignmentId}
              AND status IN ('started', 'verifying')
              AND deadline_at <= ${now}
          )`
        )
      ),
    db
      .update(continuityAttempts)
      .set({
        status: 'timed_out',
        failureCode: sql`COALESCE(${continuityAttempts.failureCode}, 'attempt_timed_out')`,
        completedAt: sql`COALESCE(${continuityAttempts.completedAt}, ${now})`,
      })
      .where(
        and(
          eq(continuityAttempts.assignmentId, assignmentId),
          guardSql,
          inArray(continuityAttempts.status, ['started', 'verifying']),
          lte(continuityAttempts.deadlineAt, new Date(now))
        )
      ),
  ] as const

/**
 * Narrow internal options for `stageMigrationStart`, allowing enrollment
 * callers to bind an additional SQL eligibility predicate inside the staging
 * transaction without duplicating `stageMigrationStart` SQL or changing
 * ordinary recovery/verification semantics.
 */
export interface StageMigrationStartOptions {
  additionalEligibilitySql?: SQL
}

/**
 * Fail-closed durable guard for atomic migration staging.
 *
 * Rechecks frozen population, active rollout, frozen active cohort, AND
 * `min_app_build_sort_key` floor (plus any internal `additionalEligibilitySql`)
 * INSIDE the atomic D1 batch transaction on both first staging and deduplicated
 * retries. Supports designated prior-data canaries first verified on
 * `returning_device` to stage a `clean_device_restore` verification recheck.
 */
export const stageMigrationStart = async (
  env: ContinuityEnv,
  input: StageMigrationStartInput,
  options?: StageMigrationStartOptions
): Promise<StageMigrationStartResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isDedupKey(input.idempotencyKey) ||
    !isDeviceMode(input.deviceMode) ||
    !isKeyEpoch(input.targetKeyEpoch)
  ) {
    return { ok: false, code: 'invalid_input' }
  }
  if (input.platform !== undefined && !isContinuityPlatform(input.platform))
    return { ok: false, code: 'invalid_input' }
  if (input.appBuild !== undefined && !parseAppBuild(input.appBuild))
    return { ok: false, code: 'invalid_input' }
  const timeoutMs =
    input.attemptTimeoutMs ?? CONTINUITY_DEFAULTS.attemptTimeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 86_400_000)
    return { ok: false, code: 'invalid_input' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const eligibility = await canStartMigration(env, input.accountId, {
      appBuild: input.appBuild,
      deviceMode: input.deviceMode,
    })
    if (!eligibility.allowed) return { ok: false, code: eligibility.reason }

    const parsedBuild = parseAppBuild(eligibility.appBuild)
    if (!parsedBuild) return { ok: false, code: 'invalid_input' }

    const rolloutGuard = activeRolloutGuardSql(
      eligibility.cohortId,
      parsedBuild.sortKey
    )
    const extraWhere = options?.additionalEligibilitySql
      ? sql`(${rolloutGuard} AND (${options.additionalEligibilitySql}))`
      : rolloutGuard

    const assignmentOutcomeEligible = sql`(
      ${continuityAssignments.outcome} NOT IN ('verified', 'pre_existing_issue')
      OR (
        ${continuityAssignments.outcome} = 'verified'
        AND ${continuityAssignments.isCanary} = 1
        AND ${continuityAssignments.priorData} = 1
        AND COALESCE(${continuityAssignments.verifiedDeviceMode}, '') != 'clean_device_restore'
        AND ${input.deviceMode} = 'clean_device_restore'
      )
    )`

    const selectGuardedAttempt = () =>
      db
        .select({
          id: continuityAttempts.id,
          challenge: continuityAttempts.challenge,
          probeObjectToken: continuityAttempts.probeObjectToken,
          attemptNumber: continuityAttempts.attemptNumber,
          isRecovery: continuityAttempts.isRecovery,
          status: continuityAttempts.status,
          cohortId: continuityAttempts.cohortId,
          deviceMode: continuityAttempts.deviceMode,
          targetKeyEpoch: continuityAttempts.targetKeyEpoch,
          hadPriorData: continuityAttempts.hadPriorData,
          platform: continuityAttempts.platform,
          appBuild: continuityAttempts.appBuild,
          appBuildSortKey: continuityAttempts.appBuildSortKey,
          deadlineAt: continuityAttempts.deadlineAt,
        })
        .from(continuityAttempts)
        .innerJoin(
          continuityAssignments,
          eq(continuityAssignments.id, continuityAttempts.assignmentId)
        )
        .where(
          and(
            eq(continuityAttempts.accountId, input.accountId),
            eq(
              continuityAttempts.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            ),
            eq(continuityAttempts.idempotencyKey, input.idempotencyKey),
            eq(continuityAttempts.isRecovery, false),
            eq(continuityAttempts.deviceMode, input.deviceMode),
            eq(continuityAttempts.targetKeyEpoch, input.targetKeyEpoch),
            eq(continuityAttempts.cohortId, eligibility.cohortId),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`,
            eq(continuityAssignments.accountId, input.accountId),
            eq(
              continuityAssignments.migrationVersion,
              CONTINUITY_MIGRATION_VERSION
            ),
            eq(continuityAssignments.cohortId, eligibility.cohortId),
            eq(continuityAssignments.currentAttemptId, continuityAttempts.id),
            assignmentOutcomeEligible,
            input.platform !== undefined
              ? eq(continuityAttempts.platform, input.platform)
              : undefined,
            input.appBuild !== undefined
              ? eq(continuityAttempts.appBuild, parsedBuild.raw)
              : undefined,
            sql`EXISTS (
              SELECT 1 FROM ${continuityRolloutState}
              WHERE ${continuityRolloutState.id} = ${CONTINUITY_ROLLOUT_STATE_ID}
                AND (
                  ${continuityRolloutState.minAppBuildSortKey} IS NULL
                  OR ${continuityAttempts.appBuildSortKey} >= ${continuityRolloutState.minAppBuildSortKey}
                )
            )`,
            extraWhere
          )
        )

    const formatSuccess = (
      row: Awaited<ReturnType<typeof selectGuardedAttempt>>[number],
      deduplicated: boolean
    ): StageMigrationStartResult => ({
      ok: true,
      deduplicated,
      attemptId: row.id,
      challenge: row.challenge,
      probeObjectToken: row.probeObjectToken,
      attemptNumber: row.attemptNumber,
      cohortId: row.cohortId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      deviceMode: row.deviceMode,
      targetKeyEpoch: row.targetKeyEpoch,
      priorData: row.hadPriorData,
      platform: row.platform,
      appBuild: row.appBuild,
      assignmentAppBuild: eligibility.assignmentAppBuild,
      deadlineAt: row.deadlineAt.getTime(),
    })

    const classifyExistingRefusal = async (): Promise<StageMigrationStartResult> => {
      const recheck = await canStartMigration(env, input.accountId, {
        appBuild: input.appBuild,
        deviceMode: input.deviceMode,
      })
      if (!recheck.allowed) return { ok: false, code: recheck.reason }

      const [{ rollout, assignment }, latestExisting] = await Promise.all([
        lookupRolloutAndAssignment(db, input.accountId),
        findAttemptByIdempotencyKey(db, input.accountId, input.idempotencyKey),
      ])
      if (!latestExisting) return { ok: false, code: 'rollout_state_changed' }

      if (
        latestExisting.isRecovery ||
        latestExisting.deviceMode !== input.deviceMode ||
        latestExisting.targetKeyEpoch !== input.targetKeyEpoch ||
        latestExisting.cohortId !== recheck.cohortId ||
        (input.platform !== undefined &&
          latestExisting.platform !== input.platform)
      ) {
        return { ok: false, code: 'invalid_input' }
      }
      if (
        (latestExisting.status !== 'started' &&
          latestExisting.status !== 'verifying') ||
        latestExisting.deadlineAt.getTime() <= now ||
        assignment?.currentAttemptId !== latestExisting.id
      ) {
        return { ok: false, code: 'attempt_terminal' }
      }
      if (
        rollout?.minAppBuildSortKey &&
        latestExisting.appBuildSortKey < rollout.minAppBuildSortKey
      ) {
        return { ok: false, code: 'build_below_minimum' }
      }
      if (
        input.appBuild !== undefined &&
        latestExisting.appBuild !== parsedBuild.raw
      ) {
        return { ok: false, code: 'invalid_input' }
      }
      return { ok: false, code: 'rollout_state_changed' }
    }

    const existing = await findAttemptByIdempotencyKey(
      db,
      input.accountId,
      input.idempotencyKey
    )
    if (existing) {
      const [eligibleRows] = await db.batch([selectGuardedAttempt()])
      const eligibleExisting = eligibleRows[0]
      if (eligibleExisting) {
        return formatSuccess(eligibleExisting, true)
      }
      return classifyExistingRefusal()
    }

    const platform = input.platform ?? eligibility.platform
    const attemptId = newAttemptId()
    const challenge = newChallengeToken()
    const probeObjectToken = newProbeObjectToken()
    const deadlineAt = now + timeoutMs

    const expireGuardSql = sql`(${extraWhere} AND EXISTS (
      SELECT 1 FROM continuity_assignments AS a_exp
      WHERE a_exp.id = ${eligibility.assignmentId}
        AND a_exp.account_id = ${input.accountId}
        AND a_exp.migration_version = ${CONTINUITY_MIGRATION_VERSION}
        AND (
          a_exp.outcome NOT IN ('verified', 'pre_existing_issue')
          OR (
            a_exp.outcome = 'verified'
            AND a_exp.is_canary = 1
            AND a_exp.prior_data = 1
            AND COALESCE(a_exp.verified_device_mode, '') != 'clean_device_restore'
            AND ${input.deviceMode} = 'clean_device_restore'
          )
        )
    ) AND NOT EXISTS (
      SELECT 1 FROM continuity_attempts AS dup
      WHERE dup.account_id = ${input.accountId}
        AND dup.migration_version = ${CONTINUITY_MIGRATION_VERSION}
        AND dup.idempotency_key = ${input.idempotencyKey}
    ) AND NOT EXISTS (
      SELECT 1 FROM continuity_attempts AS live
      WHERE live.assignment_id = ${eligibility.assignmentId}
        AND live.status IN ('started', 'verifying')
        AND live.deadline_at > ${now}
    ))`

    const [bumpExpiredCount, markExpired] = expireOverdueForAssignment(
      db,
      eligibility.assignmentId,
      now,
      expireGuardSql
    )

    const [, , , , eligibleRows] = await db.batch([
      bumpExpiredCount,
      markExpired,
      attemptInsertSelect(db, {
        attemptId,
        assignmentId: eligibility.assignmentId,
        accountId: input.accountId,
        deviceMode: input.deviceMode,
        targetKeyEpoch: input.targetKeyEpoch,
        platform,
        appBuild: parsedBuild.raw,
        appBuildSortKey: parsedBuild.sortKey,
        idempotencyKey: input.idempotencyKey,
        challenge,
        probeObjectToken,
        isRecovery: false,
        now,
        deadlineAt,
        allowReturningCanaryCleanRecheck: true,
        extraWhere,
      }),
      db
        .update(continuityAssignments)
        .set({
          outcome: sql`CASE WHEN ${continuityAssignments.outcome} = 'verified' THEN 'verified' ELSE 'in_progress' END`,
          currentAppBuild: parsedBuild.raw,
          currentAttemptId: attemptId,
          attemptCount: sql`${continuityAssignments.attemptCount} + 1`,
          firstStartedAt: sql`COALESCE(${continuityAssignments.firstStartedAt}, ${now})`,
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, eligibility.assignmentId),
            sql`EXISTS (SELECT 1 FROM ${continuityAttempts} WHERE id = ${attemptId})`
          )
        ),
      selectGuardedAttempt(),
    ])

    const persisted = eligibleRows[0]
    if (persisted) {
      return formatSuccess(persisted, persisted.id !== attemptId)
    }

    const existingAfterBatch = await findAttemptByIdempotencyKey(
      db,
      input.accountId,
      input.idempotencyKey
    )
    if (existingAfterBatch) {
      return classifyExistingRefusal()
    }

    const recheck = await canStartMigration(env, input.accountId, {
      appBuild: input.appBuild,
      deviceMode: input.deviceMode,
    })
    if (!recheck.allowed) return { ok: false, code: recheck.reason }

    if (options?.additionalEligibilitySql) {
      const liveAttempt = await db
        .select({ id: continuityAttempts.id })
        .from(continuityAttempts)
        .where(
          and(
            eq(continuityAttempts.assignmentId, eligibility.assignmentId),
            inArray(continuityAttempts.status, ['started', 'verifying']),
            sql`${continuityAttempts.deadlineAt} > ${now}`
          )
        )
        .get()
      return {
        ok: false,
        code: liveAttempt ? 'attempt_in_progress' : 'rollout_state_changed',
      }
    }

    return { ok: false, code: 'attempt_in_progress' }
  } catch (error) {
    captureFailure(error, 'continuity/stageMigrationStart')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Opens a recovery / re-verification attempt ONLY for an assigned account in an
 * ENROLLED (`active` or `completed`) cohort that meets any durable
 * `minAppBuild` floor and satisfies one of:
 * 1. Already started migration v2 earlier (`firstStartedAt IS NOT NULL`), OR
 * 2. Is an explicitly designated `isCanary && priorData` account running a
 *    post-remediation `clean_device_restore` canary rerun during a remediated
 *    incident pause, OR
 * 3. Is an account directly referenced by (or in an affected `(cohort, platform)`
 *    group of) an active remediated incident pause requiring post-remediation
 *    reverification.
 *
 * Strictly refuses unstarted accounts in frozen/draft future cohorts and
 * rejects terminal/expired/mismatched attempts on `idempotencyKey` reuse.
 */
export const beginRecoveryVerificationAttempt = async (
  env: ContinuityEnv,
  input: BeginRecoveryAttemptInput
): Promise<BeginRecoveryAttemptResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (
    !isDedupKey(input.idempotencyKey) ||
    !isDeviceMode(input.deviceMode) ||
    !isKeyEpoch(input.targetKeyEpoch)
  ) {
    return { ok: false, code: 'invalid_input' }
  }
  if (input.platform !== undefined && !isContinuityPlatform(input.platform))
    return { ok: false, code: 'invalid_input' }
  if (input.appBuild !== undefined && !parseAppBuild(input.appBuild))
    return { ok: false, code: 'invalid_input' }
  const timeoutMs =
    input.attemptTimeoutMs ?? CONTINUITY_DEFAULTS.attemptTimeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 86_400_000)
    return { ok: false, code: 'invalid_input' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const { rollout, assignment } = await lookupRolloutAndAssignment(
      db,
      input.accountId
    )
    const rolloutStatus: ContinuityRolloutStatus = rollout?.status ?? 'disabled'

    if (!assignment) return { ok: false, code: 'not_assigned' }
    if (
      assignment.cohortStatus !== 'active' &&
      assignment.cohortStatus !== 'completed'
    ) {
      return { ok: false, code: 'cohort_not_enrolled' }
    }
    if (assignment.outcome === 'pre_existing_issue')
      return { ok: false, code: 'pre_existing_issue' }

    const effectiveBuild = input.appBuild ?? assignment.appBuild
    const parsedBuild = parseAppBuild(effectiveBuild)
    if (!parsedBuild) return { ok: false, code: 'invalid_input' }

    // Enforce minAppBuild floor unconditionally on ALL recovery/reverification attempts.
    if (
      rollout?.minAppBuildSortKey &&
      parsedBuild.sortKey < rollout.minAppBuildSortKey
    ) {
      return { ok: false, code: 'build_below_minimum' }
    }

    const existing = await findAttemptByIdempotencyKey(
      db,
      input.accountId,
      input.idempotencyKey
    )
    if (existing) {
      if (
        !existing.isRecovery ||
        existing.deviceMode !== input.deviceMode ||
        existing.targetKeyEpoch !== input.targetKeyEpoch ||
        existing.cohortId !== assignment.cohortId
      ) {
        return { ok: false, code: 'invalid_input' }
      }
      if (
        (existing.status !== 'started' && existing.status !== 'verifying') ||
        existing.deadlineAt.getTime() <= now ||
        assignment.currentAttemptId !== existing.id
      ) {
        return { ok: false, code: 'attempt_terminal' }
      }
      if (
        rollout?.minAppBuildSortKey &&
        existing.appBuildSortKey < rollout.minAppBuildSortKey
      ) {
        return { ok: false, code: 'build_below_minimum' }
      }
      return {
        ok: true,
        deduplicated: true,
        attemptId: existing.id,
        challenge: existing.challenge,
        probeObjectToken: existing.probeObjectToken,
        attemptNumber: existing.attemptNumber,
        cohortId: existing.cohortId,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        deviceMode: existing.deviceMode,
        targetKeyEpoch: existing.targetKeyEpoch,
        priorData: existing.hadPriorData,
        platform: existing.platform,
        appBuild: existing.appBuild,
        assignmentAppBuild: assignment.appBuild,
        deadlineAt: existing.deadlineAt.getTime(),
        rolloutStatus,
        verificationAndRecoveryOpen: true,
      }
    }

    const isIncidentPause =
      rolloutStatus === 'paused' && rollout?.pauseIncidentId != null
    const pauseFirstIncidentId = isIncidentPause
      ? (rollout!.pauseFirstIncidentId ?? 1)
      : null

    let allPauseIncidentsRemediated = false
    let isAffectedByPauseIncident = false
    if (isIncidentPause && pauseFirstIncidentId != null) {
      const [unremediated, affectedMatch] = await Promise.all([
        db
          .select({ id: continuityIncidents.id })
          .from(continuityIncidents)
          .where(
            and(
              eq(
                continuityIncidents.migrationVersion,
                CONTINUITY_MIGRATION_VERSION
              ),
              sql`${continuityIncidents.id} >= ${pauseFirstIncidentId}`,
              sql`NOT EXISTS (
                SELECT 1 FROM ${continuityRemediations} r
                WHERE r.incident_id = ${continuityIncidents.id}
              )`
            )
          )
          .get(),
        db
          .select({ id: continuityIncidents.id })
          .from(continuityIncidents)
          .where(
            and(
              eq(
                continuityIncidents.migrationVersion,
                CONTINUITY_MIGRATION_VERSION
              ),
              sql`${continuityIncidents.id} >= ${pauseFirstIncidentId}`,
              sql`(${continuityIncidents.assignmentId} = ${assignment.assignmentId} OR (${continuityIncidents.cohortId} = ${assignment.cohortId} AND ${continuityIncidents.platform} = ${assignment.platform}))`
            )
          )
          .get(),
      ])
      allPauseIncidentsRemediated = unremediated == null
      isAffectedByPauseIncident = affectedMatch != null
    }

    // Already-started unverified accounts keep recovery/verification open during
    // pause (even for clean_device_restore on Stage 1 canaries) without being
    // treated as post-remediation canary reruns or admitting fresh migrations.
    const isInFlightUnverifiedRecovery =
      assignment.firstStartedAt != null && assignment.outcome !== 'verified'

    const isPostRemediationCanaryRerun =
      isIncidentPause &&
      !isInFlightUnverifiedRecovery &&
      assignment.isCanary &&
      assignment.priorData &&
      input.deviceMode === 'clean_device_restore'

    const isPostRemediationAffectedRecheck =
      isIncidentPause &&
      !isInFlightUnverifiedRecovery &&
      allPauseIncidentsRemediated &&
      isAffectedByPauseIncident

    const isReturningCanaryCleanRecheck =
      assignment.outcome === 'verified' &&
      assignment.isCanary &&
      assignment.priorData &&
      assignment.verifiedDeviceMode !== 'clean_device_restore' &&
      input.deviceMode === 'clean_device_restore'

    if (isPostRemediationCanaryRerun) {
      if (!allPauseIncidentsRemediated) {
        return { ok: false, code: 'not_remediated_canary' }
      }
    } else if (!isPostRemediationAffectedRecheck) {
      if (assignment.firstStartedAt == null)
        return { ok: false, code: 'not_previously_started' }
      if (
        assignment.outcome === 'verified' &&
        !isReturningCanaryCleanRecheck
      ) {
        return { ok: false, code: 'already_verified' }
      }
    }

    const platform = input.platform ?? assignment.platform
    const attemptId = newAttemptId()
    const challenge = newChallengeToken()
    const probeObjectToken = newProbeObjectToken()
    const deadlineAt = now + timeoutMs

    const [bumpExpiredCount, markExpired] = expireOverdueForAssignment(
      db,
      assignment.assignmentId,
      now
    )

    const enrolledCohortSql = sql`EXISTS (
      SELECT 1 FROM ${continuityCohorts} c
      WHERE c.cohort_id = a.cohort_id
        AND c.status IN ('active', 'completed')
        AND c.frozen_at IS NOT NULL
    )`

    const minBuildGuardSql = sql`NOT EXISTS (
      SELECT 1 FROM ${continuityRolloutState} s_floor
      WHERE s_floor.id = ${CONTINUITY_ROLLOUT_STATE_ID}
        AND s_floor.min_app_build_sort_key IS NOT NULL
        AND ${parsedBuild.sortKey} < s_floor.min_app_build_sort_key
    )`

    const pauseRemediatedSql = sql`EXISTS (
      SELECT 1 FROM ${continuityRolloutState} s
      WHERE s.id = ${CONTINUITY_ROLLOUT_STATE_ID}
        AND s.status = 'paused'
        AND s.pause_incident_id IS NOT NULL
        AND (s.min_app_build_sort_key IS NULL OR ${parsedBuild.sortKey} >= s.min_app_build_sort_key)
        AND EXISTS (
          SELECT 1 FROM ${continuityRemediations} r
          WHERE r.incident_id = s.pause_incident_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM ${continuityIncidents} i
          WHERE i.migration_version = ${CONTINUITY_MIGRATION_VERSION}
            AND i.id >= COALESCE(s.pause_first_incident_id, 1)
            AND NOT EXISTS (
              SELECT 1 FROM ${continuityRemediations} r2
              WHERE r2.incident_id = i.id
            )
        )
    )`

    const extraWhere = isPostRemediationCanaryRerun
      ? sql`(${enrolledCohortSql} AND ${minBuildGuardSql} AND a.is_canary = 1 AND a.prior_data = 1 AND ${pauseRemediatedSql})`
      : isPostRemediationAffectedRecheck
        ? sql`(
            ${enrolledCohortSql}
            AND ${minBuildGuardSql}
            AND ${pauseRemediatedSql}
            AND EXISTS (
              SELECT 1 FROM ${continuityRolloutState} s_aff
              INNER JOIN ${continuityIncidents} i_aff
                ON i_aff.migration_version = ${CONTINUITY_MIGRATION_VERSION}
                AND i_aff.id >= COALESCE(s_aff.pause_first_incident_id, 1)
              WHERE s_aff.id = ${CONTINUITY_ROLLOUT_STATE_ID}
                AND s_aff.pause_incident_id IS NOT NULL
                AND (
                  i_aff.assignment_id = a.id
                  OR (i_aff.cohort_id = a.cohort_id AND i_aff.platform = a.platform)
                )
            )
          )`
        : isReturningCanaryCleanRecheck
          ? sql`(
              ${enrolledCohortSql}
              AND ${minBuildGuardSql}
              AND a.first_started_at IS NOT NULL
              AND (
                NOT EXISTS (
                  SELECT 1 FROM ${continuityRolloutState} s_inc
                  WHERE s_inc.id = ${CONTINUITY_ROLLOUT_STATE_ID}
                    AND s_inc.status = 'paused'
                    AND s_inc.pause_incident_id IS NOT NULL
                )
                OR ${pauseRemediatedSql}
              )
            )`
          : sql`(${enrolledCohortSql} AND ${minBuildGuardSql} AND a.first_started_at IS NOT NULL)`

    const preserveVerifiedOutcome =
      isPostRemediationCanaryRerun ||
      isPostRemediationAffectedRecheck ||
      isReturningCanaryCleanRecheck

    await db.batch([
      bumpExpiredCount,
      markExpired,
      attemptInsertSelect(db, {
        attemptId,
        assignmentId: assignment.assignmentId,
        accountId: input.accountId,
        deviceMode: input.deviceMode,
        targetKeyEpoch: input.targetKeyEpoch,
        platform,
        appBuild: parsedBuild.raw,
        appBuildSortKey: parsedBuild.sortKey,
        idempotencyKey: input.idempotencyKey,
        challenge,
        probeObjectToken,
        isRecovery: true,
        now,
        deadlineAt,
        allowVerifiedCanaryRerun:
          isPostRemediationCanaryRerun || isPostRemediationAffectedRecheck,
        allowReturningCanaryCleanRecheck: isReturningCanaryCleanRecheck,
        extraWhere,
      }),
      db
        .update(continuityAssignments)
        .set({
          outcome: preserveVerifiedOutcome
            ? sql`CASE WHEN ${continuityAssignments.outcome} = 'verified' THEN 'verified' ELSE 'in_progress' END`
            : 'in_progress',
          currentAppBuild: parsedBuild.raw,
          currentAttemptId: attemptId,
          attemptCount: sql`${continuityAssignments.attemptCount} + 1`,
          firstStartedAt: sql`COALESCE(${continuityAssignments.firstStartedAt}, ${now})`,
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, assignment.assignmentId),
            sql`EXISTS (SELECT 1 FROM ${continuityAttempts} WHERE id = ${attemptId})`
          )
        ),
    ])

    const persisted = await findAttemptByIdempotencyKey(
      db,
      input.accountId,
      input.idempotencyKey
    )
    if (!persisted) {
      const latest = await lookupRolloutAndAssignment(db, input.accountId)
      if (
        latest.rollout?.minAppBuildSortKey &&
        parsedBuild.sortKey < latest.rollout.minAppBuildSortKey
      ) {
        return { ok: false, code: 'build_below_minimum' }
      }
      if (latest.assignment?.outcome === 'pre_existing_issue') {
        return { ok: false, code: 'pre_existing_issue' }
      }
      if (
        !preserveVerifiedOutcome &&
        latest.assignment?.outcome === 'verified'
      ) {
        return { ok: false, code: 'already_verified' }
      }
      if (
        (isPostRemediationCanaryRerun ||
          isPostRemediationAffectedRecheck ||
          isReturningCanaryCleanRecheck) &&
        latest.rollout?.status === 'paused' &&
        latest.rollout.pauseIncidentId != null
      ) {
        const latestPauseFirst = latest.rollout.pauseFirstIncidentId ?? 1
        const latestUnremediated = await db
          .select({ id: continuityIncidents.id })
          .from(continuityIncidents)
          .where(
            and(
              eq(
                continuityIncidents.migrationVersion,
                CONTINUITY_MIGRATION_VERSION
              ),
              sql`${continuityIncidents.id} >= ${latestPauseFirst}`,
              sql`NOT EXISTS (
                SELECT 1 FROM ${continuityRemediations} r
                WHERE r.incident_id = ${continuityIncidents.id}
              )`
            )
          )
          .get()
        if (latestUnremediated != null) {
          return {
            ok: false,
            code:
              isPostRemediationCanaryRerun || isReturningCanaryCleanRecheck
                ? 'not_remediated_canary'
                : latest.assignment?.firstStartedAt == null
                  ? 'not_previously_started'
                  : 'already_verified',
          }
        }
      }
      if (
        (isPostRemediationCanaryRerun || isPostRemediationAffectedRecheck) &&
        (latest.rollout?.status !== 'paused' ||
          latest.rollout.pauseIncidentId == null)
      ) {
        if (latest.assignment?.firstStartedAt == null) {
          return { ok: false, code: 'not_previously_started' }
        }
        if (
          latest.assignment.outcome === 'verified' &&
          !isReturningCanaryCleanRecheck
        ) {
          return { ok: false, code: 'already_verified' }
        }
      }
      return { ok: false, code: 'attempt_in_progress' }
    }

    if (persisted.id !== attemptId) {
      if (
        !persisted.isRecovery ||
        persisted.deviceMode !== input.deviceMode ||
        persisted.targetKeyEpoch !== input.targetKeyEpoch ||
        persisted.cohortId !== assignment.cohortId
      ) {
        return { ok: false, code: 'invalid_input' }
      }
      if (
        (persisted.status !== 'started' && persisted.status !== 'verifying') ||
        persisted.deadlineAt.getTime() <= now
      ) {
        return { ok: false, code: 'attempt_terminal' }
      }
      if (
        rollout?.minAppBuildSortKey &&
        persisted.appBuildSortKey < rollout.minAppBuildSortKey
      ) {
        return { ok: false, code: 'build_below_minimum' }
      }
    }

    return {
      ok: true,
      deduplicated: persisted.id !== attemptId,
      attemptId: persisted.id,
      challenge: persisted.challenge,
      probeObjectToken: persisted.probeObjectToken,
      attemptNumber: persisted.attemptNumber,
      cohortId: persisted.cohortId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      deviceMode: persisted.deviceMode,
      targetKeyEpoch: persisted.targetKeyEpoch,
      priorData: persisted.hadPriorData,
      platform: persisted.platform,
      appBuild: persisted.appBuild,
      assignmentAppBuild: assignment.appBuild,
      deadlineAt: persisted.deadlineAt.getTime(),
      rolloutStatus,
      verificationAndRecoveryOpen: true,
    }
  } catch (error) {
    captureFailure(error, 'continuity/beginRecoveryVerificationAttempt')
    return { ok: false, code: 'guard_error' }
  }
}

/**
 * Durably records a failed start for an assigned account so failed starts stay
 * visible in the frozen cohort denominator and failure counts. Deduplicates
 * retries atomically via `dedupKey`.
 */
export const recordMigrationStartFailure = async (
  env: ContinuityEnv,
  input: RecordStartFailureInput
): Promise<RecordStartFailureResult> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  if (!isMigrationVersionV2(input.migrationVersion))
    return { ok: false, code: 'unsupported_migration_version' }
  if (!isValidAccountId(input.accountId))
    return { ok: false, code: 'invalid_account' }
  if (!isDedupKey(input.dedupKey) || !isReasonCode(input.failureCode))
    return { ok: false, code: 'invalid_input' }

  const now = input.now ?? Date.now()
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const assignment = await db
      .select({
        id: continuityAssignments.id,
        outcome: continuityAssignments.outcome,
        failedStartCount: continuityAssignments.failedStartCount,
      })
      .from(continuityAssignments)
      .where(
        and(
          eq(continuityAssignments.accountId, input.accountId),
          eq(
            continuityAssignments.migrationVersion,
            CONTINUITY_MIGRATION_VERSION
          )
        )
      )
      .get()

    if (!assignment) return { ok: false, code: 'not_assigned' }
    if (assignment.outcome === 'verified')
      return { ok: false, code: 'already_verified' }

    const scopeKey = `start_fail:${assignment.id}`
    const notSeen = sql`NOT EXISTS (
      SELECT 1 FROM ${continuityObservations}
      WHERE scope_key = ${scopeKey}
        AND observation_kind = 'start_failure'
        AND dedup_key = ${input.dedupKey}
    )`

    const results = await db.batch([
      db
        .update(continuityAssignments)
        .set({
          failedStartCount: sql`${continuityAssignments.failedStartCount} + 1`,
          outcome: sql`CASE WHEN ${continuityAssignments.outcome} = 'not_started' THEN 'start_failed' ELSE ${continuityAssignments.outcome} END`,
          lastActivityAt: new Date(now),
          updatedAt: new Date(now),
        })
        .where(
          and(
            eq(continuityAssignments.id, assignment.id),
            sql`${continuityAssignments.outcome} != 'verified'`,
            notSeen
          )
        ),
      db
        .insert(continuityObservations)
        .values({
          scopeKey,
          observationKind: 'start_failure',
          dedupKey: input.dedupKey,
          outcome: 'failed',
          createdAt: new Date(now),
        })
        .onConflictDoNothing({
          target: [
            continuityObservations.scopeKey,
            continuityObservations.observationKind,
            continuityObservations.dedupKey,
          ],
        }),
    ])

    const deduplicated = batchChanges(results[1]) === 0
    const updated = await db
      .select({ failedStartCount: continuityAssignments.failedStartCount })
      .from(continuityAssignments)
      .where(eq(continuityAssignments.id, assignment.id))
      .get()

    return {
      ok: true,
      deduplicated,
      failedStartCount:
        updated?.failedStartCount ?? assignment.failedStartCount,
    }
  } catch (error) {
    captureFailure(error, 'continuity/recordMigrationStartFailure')
    return { ok: false, code: 'guard_error' }
  }
}
