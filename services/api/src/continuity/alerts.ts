import { and, asc, eq, inArray, isNull, lte, or } from 'drizzle-orm'
import { captureFailure } from '../sentry'
import {
  CONTINUITY_DEFAULTS,
  CONTINUITY_MIGRATION_VERSION,
  isAppBuild,
  isCohortId,
  isContinuityPlatform,
  isIncidentClass,
  isReasonCode,
  type ContinuityEnv,
  type ContinuityIncidentClass,
  type ContinuityPlatform,
  type OwnerAlertSink,
  type SanitizedOwnerAlert,
  type SanitizedOwnerAlertRecord,
} from './contracts'
import { batchChanges, continuityDb, type ContinuityDb } from './guard'
import { continuityOwnerAlerts } from './schema'

/**
 * Sanitized owner alert construction, structured logging, and durable
 * delivery/retry state management.
 *
 * Every field is strictly allowlisted and validated so no account id, attempt
 * id, session id, challenge nonce, probe token, content, or fingerprint can
 * ever cross into owner alerts or Worker logs. Without a configured or injected
 * `OwnerAlertSink`, alerts stay durably queued as `pending` with
 * `lastErrorCode: 'transport_not_configured'` and zero real external alerts
 * are sent.
 */

const incidentFields = (alert: SanitizedOwnerAlert) => ({
  event: alert.event,
  severity: alert.severity,
  migrationVersion: alert.migrationVersion,
  incidentNumber: alert.incidentNumber,
  incidentClass: alert.incidentClass,
  rolloutStatus: alert.rolloutStatus,
  stickyIncidentTotal: alert.stickyIncidentTotal,
  occurredAt: alert.occurredAt,
})

const uninstrumentedFetch = globalThis.fetch.bind(globalThis)

export function configuredOwnerAlertSink(
  env: ContinuityEnv,
  send: typeof fetch = uninstrumentedFetch
): OwnerAlertSink | undefined {
  const token = env.CONTINUITY_ALERT_TOKEN
  const url = env.CONTINUITY_ALERT_URL
  if (!url || !token || /\s/.test(token)) return undefined
  let endpoint: URL
  try {
    endpoint = new URL(url)
  } catch {
    return undefined
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) return undefined
  return async (alert) => {
    const response = await send(endpoint.href, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
        'idempotency-key': 'continuity-' + alert.migrationVersion + '-' + alert.incidentNumber,
      },
      body: JSON.stringify(incidentFields(alert)),
    })
    await response.body?.cancel()
    if (!response.ok) throw new Error('Continuity alert was not accepted')
  }
}

export interface BuildOwnerAlertInput {
  incidentNumber: number
  incidentClass: ContinuityIncidentClass
  summaryCode: string
  cohortId: string
  platform: ContinuityPlatform
  appBuild: string
  hadPriorData: boolean
  stickyIncidentTotal: number
  occurredAtMs: number
}

export const buildSanitizedOwnerAlert = (
  input: BuildOwnerAlertInput
): SanitizedOwnerAlert => {
  if (!isIncidentClass(input.incidentClass))
    throw new Error('continuity: invalid incidentClass for owner alert')
  const summaryCode = isReasonCode(input.summaryCode)
    ? input.summaryCode
    : 'confirmed_incident'
  const cohortId = isCohortId(input.cohortId) ? input.cohortId : 'unscoped'
  const platform: ContinuityPlatform = isContinuityPlatform(input.platform)
    ? input.platform
    : 'dev'
  const appBuild = isAppBuild(input.appBuild) ? input.appBuild : '0.0.0'

  return {
    event: 'continuity_rollout_auto_paused',
    severity: 'critical',
    migrationVersion: CONTINUITY_MIGRATION_VERSION,
    incidentNumber: Math.max(1, Math.trunc(input.incidentNumber)),
    incidentClass: input.incidentClass,
    summaryCode,
    cohortId,
    platform,
    appBuild,
    hadPriorData: Boolean(input.hadPriorData),
    rolloutStatus: 'paused',
    stickyIncidentTotal: Math.max(1, Math.trunc(input.stickyIncidentTotal)),
    verificationAndRecoveryOpen: true,
    occurredAt: new Date(input.occurredAtMs).toISOString(),
  }
}

const alertRetryBackoffMs = (attemptCount: number): number =>
  Math.min(
    CONTINUITY_DEFAULTS.alertRetryMaxMs,
    CONTINUITY_DEFAULTS.alertRetryBaseMs * 2 ** Math.max(0, attemptCount - 1)
  )

const toRecord = (
  row: typeof continuityOwnerAlerts.$inferSelect
): SanitizedOwnerAlertRecord => ({
  ...buildSanitizedOwnerAlert({
    incidentNumber: row.incidentId,
    incidentClass: row.incidentClass,
    summaryCode: row.summaryCode,
    cohortId: row.cohortId,
    platform: row.platform,
    appBuild: row.appBuild,
    hadPriorData: row.hadPriorData,
    stickyIncidentTotal: row.stickyIncidentTotal,
    occurredAtMs: row.dispatchedAt.getTime(),
  }),
  deliveryStatus: row.deliveryStatus,
  attemptCount: row.attemptCount,
  maxAttempts: row.maxAttempts,
  nextRetryAt: row.nextRetryAt?.getTime() ?? null,
  lastAttemptAt: row.lastAttemptAt?.getTime() ?? null,
  deliveredAt: row.deliveredAt?.getTime() ?? null,
  lastErrorCode: row.lastErrorCode ?? null,
})

/**
 * Attempts delivery of a single persisted owner alert row, using an optimistic
 * D1 claim (`attempt_count` + `delivery_status` guard) so concurrent workers
 * never double-deliver the same alert. Never throws on sink failure so alerting
 * cannot roll back or mask an atomic incident pause.
 */
export const deliverOwnerAlertRow = async (
  db: ContinuityDb,
  row: typeof continuityOwnerAlerts.$inferSelect,
  options: { alertSink?: OwnerAlertSink; now: number; logEvent?: boolean }
): Promise<SanitizedOwnerAlertRecord> => {
  const result = await deliverOwnerAlertRowWithClaim(db, row, options)
  return result.record
}

const deliverOwnerAlertRowWithClaim = async (
  db: ContinuityDb,
  row: typeof continuityOwnerAlerts.$inferSelect,
  options: { alertSink?: OwnerAlertSink; now: number; logEvent?: boolean }
): Promise<{ record: SanitizedOwnerAlertRecord; claimed: boolean }> => {
  const payload = buildSanitizedOwnerAlert({
    incidentNumber: row.incidentId,
    incidentClass: row.incidentClass,
    summaryCode: row.summaryCode,
    cohortId: row.cohortId,
    platform: row.platform,
    appBuild: row.appBuild,
    hadPriorData: row.hadPriorData,
    stickyIncidentTotal: row.stickyIncidentTotal,
    occurredAtMs: row.dispatchedAt.getTime(),
  })

  if (options.logEvent !== false) {
    console.error(JSON.stringify(incidentFields(payload)))
  }

  if (!options.alertSink) {
    await db
      .update(continuityOwnerAlerts)
      .set({
        deliveryStatus: 'pending',
        nextRetryAt: new Date(options.now),
        lastErrorCode: 'transport_not_configured',
      })
      .where(
        and(
          eq(continuityOwnerAlerts.id, row.id),
          eq(continuityOwnerAlerts.deliveryStatus, 'pending')
        )
      )
    const refreshed = await db
      .select()
      .from(continuityOwnerAlerts)
      .where(eq(continuityOwnerAlerts.id, row.id))
      .get()
    return { record: toRecord(refreshed ?? row), claimed: true }
  }

  // Optimistic lease claim prevents concurrent retry workers from double-delivering.
  const nextAttempt = row.attemptCount + 1
  const leaseNextRetry = new Date(
    options.now + alertRetryBackoffMs(nextAttempt)
  )
  const claimResult = await db
    .update(continuityOwnerAlerts)
    .set({
      attemptCount: nextAttempt,
      lastAttemptAt: new Date(options.now),
      nextRetryAt: leaseNextRetry,
    })
    .where(
      and(
        eq(continuityOwnerAlerts.id, row.id),
        inArray(continuityOwnerAlerts.deliveryStatus, [
          'pending',
          'retry_scheduled',
        ]),
        eq(continuityOwnerAlerts.attemptCount, row.attemptCount)
      )
    )

  if (batchChanges(claimResult) === 0) {
    const refreshed = await db
      .select()
      .from(continuityOwnerAlerts)
      .where(eq(continuityOwnerAlerts.id, row.id))
      .get()
    return { record: toRecord(refreshed ?? row), claimed: false }
  }

  try {
    await options.alertSink(payload)
    await db
      .update(continuityOwnerAlerts)
      .set({
        deliveryStatus: 'delivered',
        deliveredAt: new Date(options.now),
        nextRetryAt: null,
        lastErrorCode: null,
      })
      .where(
        and(
          eq(continuityOwnerAlerts.id, row.id),
          eq(continuityOwnerAlerts.attemptCount, nextAttempt)
        )
      )
  } catch {
    const exhausted = nextAttempt >= row.maxAttempts
    const nextRetry = exhausted
      ? null
      : new Date(options.now + alertRetryBackoffMs(nextAttempt))
    console.error(
      JSON.stringify({
        event: 'continuity_owner_alert_delivery_failed',
        incidentNumber: payload.incidentNumber,
        incidentClass: payload.incidentClass,
        attemptCount: nextAttempt,
        deliveryStatus: exhausted ? 'failed' : 'retry_scheduled',
      })
    )
    await db
      .update(continuityOwnerAlerts)
      .set({
        deliveryStatus: exhausted ? 'failed' : 'retry_scheduled',
        nextRetryAt: nextRetry,
        lastErrorCode: 'sink_delivery_failed',
      })
      .where(
        and(
          eq(continuityOwnerAlerts.id, row.id),
          eq(continuityOwnerAlerts.attemptCount, nextAttempt)
        )
      )
  }

  const refreshed = await db
    .select()
    .from(continuityOwnerAlerts)
    .where(eq(continuityOwnerAlerts.id, row.id))
    .get()
  return { record: toRecord(refreshed ?? row), claimed: true }
}

/**
 * Retries all due `pending` or `retry_scheduled` owner alerts using the
 * supplied `alertSink`. Returns aggregate delivery counts only.
 */
export const retryPendingOwnerAlerts = async (
  env: ContinuityEnv,
  options: { alertSink?: OwnerAlertSink; now?: number; limit?: number } = {}
): Promise<
  | {
      ok: true
      processed: number
      delivered: number
      retryScheduled: number
      failed: number
      pending: number
    }
  | { ok: false; code: 'db_unavailable' | 'guard_error' }
> => {
  if (!env.ACCOUNTS_DB) return { ok: false, code: 'db_unavailable' }
  const now = options.now ?? Date.now()
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 25)))
  const db = continuityDb(env.ACCOUNTS_DB)

  try {
    const due = await db
      .select()
      .from(continuityOwnerAlerts)
      .where(
        and(
          inArray(continuityOwnerAlerts.deliveryStatus, [
            'pending',
            'retry_scheduled',
          ]),
          or(
            isNull(continuityOwnerAlerts.nextRetryAt),
            lte(continuityOwnerAlerts.nextRetryAt, new Date(now))
          )
        )
      )
      .orderBy(asc(continuityOwnerAlerts.id))
      .limit(limit)
      .all()

    let processed = 0
    let delivered = 0
    let retryScheduled = 0
    let failed = 0
    let pending = 0

    for (const row of due) {
      const { record: updated, claimed } = await deliverOwnerAlertRowWithClaim(
        db,
        row,
        {
          alertSink: options.alertSink,
          now,
          logEvent: false,
        }
      )
      if (!claimed) continue
      processed++
      if (updated.deliveryStatus === 'delivered') delivered++
      else if (updated.deliveryStatus === 'retry_scheduled') retryScheduled++
      else if (updated.deliveryStatus === 'failed') failed++
      else pending++
    }

    return {
      ok: true,
      processed,
      delivered,
      retryScheduled,
      failed,
      pending,
    }
  } catch (error) {
    captureFailure(error, 'continuity/retryPendingOwnerAlerts')
    return { ok: false, code: 'guard_error' }
  }
}
