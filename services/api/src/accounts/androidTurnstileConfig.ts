import type { Environment } from '../types'
import { MIN_TOKEN_SECRET_CHARS } from './tokens'
import { turnstileConfigured } from './turnstile'

/** Separate opt-in from the web widget. Never infer trust from the installer. */
export const androidTurnstileConfigured = (env: Environment) =>
  env.ANDROID_TURNSTILE === 'on' &&
  !!env.ACCOUNTS_DB &&
  [env.ACCOUNT_TOKEN_SECRET, env.PASSKEY_CHALLENGE_SECRET, env.ACCOUNT_TICKET_SECRET]
    .every(secret => (secret?.trim().length ?? 0) >= MIN_TOKEN_SECRET_CHARS) &&
  turnstileConfigured(env)
