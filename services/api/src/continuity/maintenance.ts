import { configuredOwnerAlertSink, retryPendingOwnerAlerts } from './alerts'
import type { ContinuityEnv, OwnerAlertSink } from './contracts'
import { sweepTimedOutAttempts } from './observations'

/** Also runs while paused. Neither recovery nor alert retries may start a migration. */
export async function maintainContinuity(
  env: ContinuityEnv,
  now = Date.now(),
  alertSink: OwnerAlertSink | undefined = configuredOwnerAlertSink(env)
) {
  if (!env.ACCOUNTS_DB) return
  const [sweep, delivery] = await Promise.all([
    sweepTimedOutAttempts(env, { now }),
    alertSink ? retryPendingOwnerAlerts(env, { alertSink, now, limit: 10 }) : null,
  ])
  return { sweep, delivery }
}
