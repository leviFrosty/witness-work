import type { AppContext } from './types'
import {
  ANALYTICS_OPT_OUT_HEADER,
  analyticsEnabled,
  analyticsOptedOut,
  captureAnalyticsEvent,
  type AnalyticsEvent,
} from './analytics'

/** Send a usage event after the response, without delaying it. */
export const trackAnalyticsEvent = (
  ctx: AppContext,
  event: AnalyticsEvent
): void => {
  if (!analyticsEnabled(ctx.env)) return
  if (analyticsOptedOut(ctx.req.header(ANALYTICS_OPT_OUT_HEADER))) return
  const delivery = captureAnalyticsEvent(ctx.env, event)
  try {
    ctx.executionCtx.waitUntil(delivery)
  } catch {
    // No ExecutionContext (unit tests): the capture still runs unawaited.
  }
}
