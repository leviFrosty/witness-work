import { configuredOwnerAlertSink, retryPendingOwnerAlerts } from './alerts'
import type { ContinuityEnv, OwnerAlertSink } from './contracts'
import { sweepTimedOutAttempts } from './observations'
import {
  CONTINUITY_PROBE_STORE_DEFAULTS,
  cleanupExpiredContinuityProbes,
} from './probeStore'

/**
 * Hourly continuity maintenance. Also runs while paused; neither attempt
 * timeouts, alert retries, nor bounded orphan probe cleanup may start a
 * migration or count probe expiry as success.
 */
export async function maintainContinuity(
  env: ContinuityEnv,
  now = Date.now(),
  alertSink: OwnerAlertSink | undefined = configuredOwnerAlertSink(env)
) {
  if (!env.ACCOUNTS_DB) return
  const [{ sweep, probes }, delivery] = await Promise.all([
    (async () => {
      const sweep = await sweepTimedOutAttempts(env, { now })
      const probes = await cleanupExpiredContinuityProbes(env, {
        now,
        limit: CONTINUITY_PROBE_STORE_DEFAULTS.defaultCleanupLimit,
      })
      return { sweep, probes }
    })(),
    alertSink
      ? retryPendingOwnerAlerts(env, { alertSink, now, limit: 10 })
      : null,
  ])
  return { sweep, delivery, probes }
}
