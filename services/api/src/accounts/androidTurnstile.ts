import type { AppContext, Environment } from '../types'
import { isPlainObject } from '../buddies/contracts'
import { buddiesErrorResponse } from '../buddies/errorResponse'
import { bytesToBase64Url, randomToken, timingSafeEqual } from '../crypto'
import { androidTurnstileConfigured } from './androidTurnstileConfig'
import { readPlainJson } from './auth'
import { isTurnstileToken, publicKey } from './contracts'
import { readKvSwitch } from './legacySwitch'
import { claimNonce } from './passkeyStore'
import { guarded, refuseAtEdge } from './signed'
import { findAccountByPub, type AccountsDb } from './store'
import { derivedHmacKey } from './tokens'
import { turnstileSiteKey, verifyTurnstile } from './turnstile'
import { recoveryLimits, refuseOverCaps, signupLimits } from './turnstileCaps'

const lifetimeMs = 5 * 60_000
const encoder = new TextEncoder()

// The env flag opts a worker in. KV can pause new sessions without deploying.
const enabled = async (env: Environment) =>
  androidTurnstileConfigured(env) &&
  readKvSwitch(env.NOTES_KV, 'accounts:android-turnstile', 'on', {
    env,
    name: 'Android Turnstile',
    onReadFailure: false,
  })

// Only the random id, expiry and MAC enter the widget's cData. No account
// identifier is shared with the WebView or Cloudflare's challenge script.
const challengeFor = async (
  env: Environment,
  accountPub: string,
  id: string,
  expiresAt: number
) => {
  const key = await derivedHmacKey(
    'ww-account/v1/android-turnstile',
    env.PASSKEY_CHALLENGE_SECRET!.trim()
  )
  const mac = await crypto.subtle.sign(
    'HMAC', key, encoder.encode([accountPub, id, expiresAt].join('\n'))
  )
  return [id, expiresAt, bytesToBase64Url(new Uint8Array(mac))].join('_')
}

export const handleAndroidChallenge = guarded('android/challenge', async (c) => {
  if (!await enabled(c.env)) return buddiesErrorResponse('disabled')
  const limited = await refuseAtEdge(c, 'inbox/register')
  if (limited) return limited
  const body = await readPlainJson(c)
  const accountPub = isPlainObject(body) && publicKey(body.accountPub)
  if (!accountPub) return buddiesErrorResponse('bad_request')
  const challenge = await challengeFor(c.env, accountPub, randomToken(16), Date.now() + lifetimeMs)
  return c.json({ ok: true, challenge, siteKey: turnstileSiteKey(c.env) })
})

const rejected = (reason: string) =>
  buddiesErrorResponse('turnstile_failed', { extras: { reason } })

/**
 * Only after the outer session/open signature has proved the account key.
 * This is bot mitigation, never a replacement for a device integrity verdict.
 * The separate session platform denies phone approval and step-up exemptions.
 */
export const verifyAndroidTurnstile = async (
  c: AppContext,
  db: AccountsDb,
  accountPub: string,
  proof: Record<string, unknown>
): Promise<Response | null> => {
  if (!await enabled(c.env)) return buddiesErrorResponse('disabled')
  const { challenge, token } = proof
  if (typeof challenge !== 'string' || !isTurnstileToken(token))
    return buddiesErrorResponse('bad_request')
  const parsed = /^([A-Za-z0-9_-]{22})_(\d{13})_[A-Za-z0-9_-]{43}$/.exec(challenge)
  if (!parsed) return rejected('challenge-mismatch')
  const [, id, expiry] = parsed
  const expiresAt = Number(expiry)
  if (expiresAt <= Date.now()) return rejected('timeout-or-duplicate')
  const expected = await challengeFor(c.env, accountPub, id, expiresAt)
  if (!timingSafeEqual(expected, challenge)) return rejected('challenge-mismatch')

  const outcome = await verifyTurnstile(c.env, { token, action: 'android-session', challenge })
  if (!outcome.ok)
    return 'unavailable' in outcome
      ? buddiesErrorResponse('unavailable', { retryAfterSeconds: 30 })
      : rejected(outcome.reason)

  // Siteverify spends the solve. Also spend the challenge, since two solves
  // for one challenge can both pass Siteverify.
  const now = Date.now()
  if (expiresAt <= now || !await claimNonce(db, { id: 'android:' + id, expiresAt }))
    return rejected('timeout-or-duplicate')
  const existing = await findAccountByPub(db, accountPub)
  const limits = await (existing ? recoveryLimits : signupLimits)(c, now)
  return refuseOverCaps(c, 'session/open', limits, {
    now,
    count: true,
    onOutage: 'refuse',
  })
}
