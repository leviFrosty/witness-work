import type { AppContext, Environment } from '../types'
import { buddiesCallerKey } from '../buddies/limits'
import { counterName, refuseOverRateCounter } from './rateCounter'
import type { CounterLimit } from './rateCounterDO'

// All clients without device attestation share the same quotas. Keep the
// historical web counter names so a rollout never resets the windows.
const HOUR_MS = 60 * 60 * 1_000
const DAY_MS = 24 * HOUR_MS

export const WEB_LIMITS = {
  signupsPerIpDay: 3,
  signupsPerAsnHour: 30,
  recoveriesPerIpDay: 10,
} as const

const positiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

// --- Caps ------------------------------------------------------------------------

/** The caller's ASN as Cloudflare gives it, or null (locally, sometimes). */
export const callerAsn = (c: AppContext): string | null => {
  const asn = (c.req.raw as { cf?: { asn?: unknown } }).cf?.asn
  return typeof asn === 'number' && asn > 0 ? String(asn) : null
}

/**
 * The counter object for a network's caps: an HMAC of the ASN (`none` when
 * unknown), never the ASN.
 */
export const capsShardName = async (
  env: Environment,
  asn: string | null
): Promise<string> => `web-caps:${await counterName(env, 'web-caps-shard', asn ?? 'none')}`

/** One limit on `value`, named under today's key and also counting yesterday's. */
const capLimit = async (
  env: Environment,
  kind: string,
  value: string,
  limit: number,
  windowMs: number,
  now: number
): Promise<CounterLimit> => {
  const day = Math.floor(now / DAY_MS)
  const name = async (d: number) =>
    `${kind}:${await counterName(env, kind, value, `web-caps/${d}`)}`
  const [today, yesterday] = await Promise.all([name(day), name(day - 1)])
  return { key: today, limit, windowMs, alsoCount: [yesterday] }
}

const callerIp = (c: AppContext) => buddiesCallerKey(c.req.header('CF-Connecting-IP'))

/** Sign-up's limits for this caller: per IP a day, and per ASN an hour when known. */
export const signupLimits = async (c: AppContext, now: number): Promise<CounterLimit[]> => {
  const asn = callerAsn(c)
  const limits = [
    await capLimit(
      c.env,
      'signup-ip',
      callerIp(c),
      positiveInt(c.env.WEB_SIGNUP_PER_IP_DAY, WEB_LIMITS.signupsPerIpDay),
      DAY_MS,
      now
    ),
  ]
  if (asn)
    limits.push(
      await capLimit(
        c.env,
        'signup-asn',
        asn,
        positiveInt(c.env.WEB_SIGNUP_PER_ASN_HOUR, WEB_LIMITS.signupsPerAsnHour),
        HOUR_MS,
        now
      )
    )
  return limits
}

/** Recovery's limit for this caller: per IP a day. */
export const recoveryLimits = async (c: AppContext, now: number): Promise<CounterLimit[]> => [
  await capLimit(
    c.env,
    'recovery-ip',
    callerIp(c),
    positiveInt(c.env.WEB_RECOVERY_PER_IP_DAY, WEB_LIMITS.recoveriesPerIpDay),
    DAY_MS,
    now
  ),
]

/** Checks (or takes) the caller's caps in its network's counter. */
export const refuseOverCaps = async (
  c: AppContext,
  op: string,
  limits: CounterLimit[],
  use: { now: number; count?: boolean; onOutage?: 'allow' | 'refuse' }
): Promise<Response | null> =>
  refuseOverRateCounter(c, await capsShardName(c.env, callerAsn(c)), limits, op, {
    limitName: 'webCaps',
    ...use,
  })
