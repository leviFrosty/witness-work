import { decodeStrictBase64Url } from '../pq/proofs'
import {
  CONTINUITY_PROBE_LIMITS,
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_PRODUCTION_ID_BYTES,
  isContinuityProbeCanonicalId16,
  isContinuityProbeGeneration,
  isContinuityProbeMigrationVersion,
} from './probe'

export const CONTINUITY_RECOVERY_MIGRATION_VERSION =
  CONTINUITY_PROBE_MIGRATION_VERSION

export const CONTINUITY_RECOVERY_ROUTE_PREFIX =
  '/accounts/v1/continuity/recovery' as const

export const CONTINUITY_RECOVERY_HANDOFF_PATH =
  `${CONTINUITY_RECOVERY_ROUTE_PREFIX}/handoff` as const

export const CONTINUITY_RECOVERY_START_VERIFICATION_PATH =
  `${CONTINUITY_RECOVERY_ROUTE_PREFIX}/start-verification` as const

export const CONTINUITY_RECOVERY_HANDOFF_OPERATIONS = [
  'handoff',
  'start_verification',
] as const

export type ContinuityRecoveryHandoffOperation =
  (typeof CONTINUITY_RECOVERY_HANDOFF_OPERATIONS)[number]

export const CONTINUITY_RECOVERY_HANDOFF_PATHS: Readonly<
  Record<ContinuityRecoveryHandoffOperation, string>
> = Object.freeze({
  handoff: CONTINUITY_RECOVERY_HANDOFF_PATH,
  start_verification: CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
})

export const CONTINUITY_RECOVERY_HANDOFF_DEVICE_MODE =
  'returning_device' as const

export type ContinuityRecoveryHandoffDeviceMode =
  typeof CONTINUITY_RECOVERY_HANDOFF_DEVICE_MODE

export type ContinuityRecoveryRequestDeviceModeInput =
  | ContinuityRecoveryHandoffDeviceMode
  | 'clean_device_restore'

export const CONTINUITY_RECOVERY_AUTHORIZED_ATTEMPT_STATUSES = [
  'started',
  'verifying',
] as const

export type ContinuityRecoveryAuthorizedAttemptStatus =
  (typeof CONTINUITY_RECOVERY_AUTHORIZED_ATTEMPT_STATUSES)[number]

export const CONTINUITY_RECOVERY_AUTHORIZED_ROLLOUT_STATUSES = [
  'active',
  'paused',
] as const

export type ContinuityRecoveryAuthorizedRolloutStatus =
  (typeof CONTINUITY_RECOVERY_AUTHORIZED_ROLLOUT_STATUSES)[number]

export const CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES = [
  'not_authorized',
  'not_recovery_attempt',
  'stale_attempt',
  'attempt_terminal',
  'attempt_expired',
  'binding_mismatch',
  'sticky_incident_blocked',
  'clean_device_disallowed',
  'build_below_minimum',
  'pre_existing_issue',
  'session_invalid',
  'authority_error',
] as const

export type ContinuityRecoveryHandoffDenialCode =
  (typeof CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES)[number]

export const CONTINUITY_RECOVERY_HANDOFF_LIMITS = Object.freeze({
  accountIdBytes: CONTINUITY_PROBE_PRODUCTION_ID_BYTES.accountId,
  accountIdB64uChars: CONTINUITY_PROBE_LIMITS.attemptIdProductionB64uChars,
  sessionIdBytes: CONTINUITY_PROBE_PRODUCTION_ID_BYTES.sessionId,
  sessionIdB64uChars: CONTINUITY_PROBE_LIMITS.attemptIdProductionB64uChars,
  attemptIdBytes: CONTINUITY_PROBE_PRODUCTION_ID_BYTES.attemptId,
  attemptIdB64uChars: CONTINUITY_PROBE_LIMITS.attemptIdProductionB64uChars,
  challengeBytes: CONTINUITY_PROBE_PRODUCTION_ID_BYTES.challenge,
  challengeB64uChars: CONTINUITY_PROBE_LIMITS.challengeProductionB64uChars,
  probeObjectTokenBytes: CONTINUITY_PROBE_PRODUCTION_ID_BYTES.probeObjectToken,
  probeObjectTokenB64uChars:
    CONTINUITY_PROBE_LIMITS.probeObjectTokenProductionB64uChars,
  maxSkippedAttemptIds: 8,
  maxKeyEpoch: Number.MAX_SAFE_INTEGER,
  maxKeyGeneration: CONTINUITY_PROBE_LIMITS.maxObjectGeneration,
  maxStickyIncidentCount: Number.MAX_SAFE_INTEGER,
  maxDeadlineAtMs: 8_640_000_000_000_000,
  maxJsonDepth: 4,
  maxRequestJsonBytes: 1024,
  maxResponseJsonBytes: 2048,
})

export type ContinuityRecoveryAttemptBinding = {
  attemptId: string
  challenge: string
  probeObjectToken: string
}

export type ContinuityRecoveryHandoffWireRequest = {
  accountId: string
  migrationVersion: typeof CONTINUITY_RECOVERY_MIGRATION_VERSION
  sessionId: string
  source: ContinuityRecoveryAttemptBinding
  destination: ContinuityRecoveryAttemptBinding
  deviceMode: ContinuityRecoveryHandoffDeviceMode
  targetKeyEpoch: number
  targetKeyGeneration: number
}

export type ContinuityRecoveryStartVerificationWireRequest =
  ContinuityRecoveryHandoffWireRequest

export type ContinuityRecoveryHandoffRequestInput = Omit<
  ContinuityRecoveryHandoffWireRequest,
  'deviceMode'
> & {
  deviceMode: ContinuityRecoveryRequestDeviceModeInput
}

export type ContinuityRecoveryStartVerificationRequestInput =
  ContinuityRecoveryHandoffRequestInput

export type ContinuityRecoveryHandoffAuthorizedWireResponse = {
  authorized: true
  accountId: string
  migrationVersion: typeof CONTINUITY_RECOVERY_MIGRATION_VERSION
  sessionId: string
  source: ContinuityRecoveryAttemptBinding
  destination: ContinuityRecoveryAttemptBinding
  deviceMode: ContinuityRecoveryHandoffDeviceMode
  targetKeyEpoch: number
  targetKeyGeneration: number
  isRecovery: true
  isCurrentAttempt: true
  attemptStatus: ContinuityRecoveryAuthorizedAttemptStatus
  deadlineAt: number
  rolloutStatus: ContinuityRecoveryAuthorizedRolloutStatus
  verificationAndRecoveryOpen: true
  stickyIncidentPresent: boolean
  stickyIncidentCount: number
  unremediatedIncidentBlocking: false
  skippedAttemptIds: string[]
  verificationStarted: boolean
}

export type ContinuityRecoveryStartVerificationAuthorizedWireResponse = Omit<
  ContinuityRecoveryHandoffAuthorizedWireResponse,
  'verificationStarted'
> & {
  verificationStarted: true
}

export type ContinuityRecoveryHandoffDeniedWireResponse = {
  authorized: false
  code: ContinuityRecoveryHandoffDenialCode
}

export type ContinuityRecoveryHandoffWireResponse =
  | ContinuityRecoveryHandoffAuthorizedWireResponse
  | ContinuityRecoveryHandoffDeniedWireResponse

export type ContinuityRecoveryStartVerificationWireResponse =
  | ContinuityRecoveryStartVerificationAuthorizedWireResponse
  | ContinuityRecoveryHandoffDeniedWireResponse

export type ContinuityRecoveryHandoffResponseValidationOptions = {
  now?: number
}

export type ContinuityRecoveryCrosscheckIdentity = {
  accountId: string
  sessionId: string
}

export type ContinuityRecoveryHandoffCodecFailureReason =
  | 'invalid_shape'
  | 'unexpected_fields'
  | 'unsupported_migration_version'
  | 'invalid_account_id'
  | 'invalid_session_id'
  | 'invalid_source_binding'
  | 'invalid_destination_binding'
  | 'duplicate_binding_values'
  | 'clean_device_disallowed'
  | 'invalid_device_mode'
  | 'invalid_target_key_epoch'
  | 'invalid_target_key_generation'
  | 'invalid_authorized_flag'
  | 'invalid_denial_code'
  | 'invalid_recovery_flag'
  | 'invalid_current_attempt_flag'
  | 'invalid_attempt_status'
  | 'invalid_deadline'
  | 'attempt_expired'
  | 'invalid_rollout_status'
  | 'invalid_verification_open_flag'
  | 'invalid_sticky_incident'
  | 'invalid_unremediated_incident_flag'
  | 'invalid_skipped_attempt_ids'
  | 'invalid_verification_started'
  | 'binding_mismatch'
  | 'invalid_expected_request'
  | 'invalid_options'
  | 'payload_too_large'
  | 'invalid_json'
  | 'duplicate_json_key'
  | 'noncanonical_encoding'

export type ContinuityRecoveryHandoffEncodeRequestResult =
  | { ok: true; request: ContinuityRecoveryHandoffWireRequest }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryHandoffEncodeRequestJsonResult =
  | { ok: true; request: ContinuityRecoveryHandoffWireRequest; json: string }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryHandoffParseRequestResult =
  | { ok: true; request: ContinuityRecoveryHandoffWireRequest }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryHandoffEncodeResponseResult =
  | { ok: true; response: ContinuityRecoveryHandoffWireResponse }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryHandoffEncodeResponseJsonResult =
  | {
      ok: true
      response: ContinuityRecoveryHandoffWireResponse
      json: string
    }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryHandoffParseResponseResult =
  | { ok: true; response: ContinuityRecoveryHandoffWireResponse }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryStartVerificationEncodeResponseResult =
  | { ok: true; response: ContinuityRecoveryStartVerificationWireResponse }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryStartVerificationEncodeResponseJsonResult =
  | {
      ok: true
      response: ContinuityRecoveryStartVerificationWireResponse
      json: string
    }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

export type ContinuityRecoveryStartVerificationParseResponseResult =
  | { ok: true; response: ContinuityRecoveryStartVerificationWireResponse }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason }

const REQUEST_KEYS = [
  'accountId',
  'migrationVersion',
  'sessionId',
  'source',
  'destination',
  'deviceMode',
  'targetKeyEpoch',
  'targetKeyGeneration',
] as const

const BINDING_KEYS = ['attemptId', 'challenge', 'probeObjectToken'] as const

const DENIED_RESPONSE_KEYS = ['authorized', 'code'] as const

const AUTHORIZED_RESPONSE_KEYS = [
  'authorized',
  'accountId',
  'migrationVersion',
  'sessionId',
  'source',
  'destination',
  'deviceMode',
  'targetKeyEpoch',
  'targetKeyGeneration',
  'isRecovery',
  'isCurrentAttempt',
  'attemptStatus',
  'deadlineAt',
  'rolloutStatus',
  'verificationAndRecoveryOpen',
  'stickyIncidentPresent',
  'stickyIncidentCount',
  'unremediatedIncidentBlocking',
  'skippedAttemptIds',
  'verificationStarted',
] as const

const DENIAL_CODE_SET: ReadonlySet<string> = new Set(
  CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES
)

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function hasExactKeys(
  obj: Record<string, unknown>,
  expectedKeys: readonly string[]
): boolean {
  const keys = Object.keys(obj)
  if (keys.length !== expectedKeys.length) return false
  for (const key of expectedKeys) {
    if (!hasOwn(obj, key)) return false
  }
  return true
}

function measureStrictUtf8Bytes(
  text: string,
  maxBytes: number
):
  | { ok: true; bytes: number }
  | { ok: false; reason: 'payload_too_large' | 'invalid_json' } {
  if (text.length > maxBytes) {
    return { ok: false, reason: 'payload_too_large' }
  }
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) {
        return { ok: false, reason: 'invalid_json' }
      }
      const next = text.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) {
        return { ok: false, reason: 'invalid_json' }
      }
      bytes += 4
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return { ok: false, reason: 'invalid_json' }
    } else {
      bytes += 3
    }
    if (bytes > maxBytes) {
      return { ok: false, reason: 'payload_too_large' }
    }
  }
  return { ok: true, bytes }
}

type StrictJsonParseResult =
  | { ok: true; value: unknown }
  | {
      ok: false
      reason:
        | 'invalid_json'
        | 'duplicate_json_key'
        | 'noncanonical_encoding'
        | 'invalid_shape'
    }

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  )
}

function isJsonWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function parseStrictCanonicalJson(
  text: string,
  maxDepth: number
): StrictJsonParseResult {
  const len = text.length
  let pos = 0

  function skipWs(): void {
    while (pos < len && isJsonWhitespace(text.charCodeAt(pos))) {
      pos += 1
    }
  }

  function parseString():
    | { ok: true; value: string }
    | { ok: false; reason: 'invalid_json' | 'noncanonical_encoding' } {
    if (pos >= len || text.charCodeAt(pos) !== 0x22) {
      return { ok: false, reason: 'invalid_json' }
    }
    pos += 1
    const start = pos
    let hasEscape = false
    while (pos < len) {
      const code = text.charCodeAt(pos)
      if (code === 0x22) {
        const raw = text.slice(start, pos)
        pos += 1
        if (hasEscape) {
          return { ok: false, reason: 'noncanonical_encoding' }
        }
        return { ok: true, value: raw }
      }
      if (code < 0x20) {
        return { ok: false, reason: 'invalid_json' }
      }
      if (code === 0x5c) {
        hasEscape = true
        pos += 1
        if (pos >= len) {
          return { ok: false, reason: 'invalid_json' }
        }
        const esc = text.charCodeAt(pos)
        if (
          esc === 0x22 ||
          esc === 0x5c ||
          esc === 0x2f ||
          esc === 0x62 ||
          esc === 0x66 ||
          esc === 0x6e ||
          esc === 0x72 ||
          esc === 0x74
        ) {
          pos += 1
          continue
        }
        if (esc === 0x75) {
          if (pos + 4 >= len) {
            return { ok: false, reason: 'invalid_json' }
          }
          for (let j = 1; j <= 4; j++) {
            if (!isHexDigit(text.charCodeAt(pos + j))) {
              return { ok: false, reason: 'invalid_json' }
            }
          }
          pos += 5
          continue
        }
        return { ok: false, reason: 'invalid_json' }
      }
      pos += 1
    }
    return { ok: false, reason: 'invalid_json' }
  }

  function parseNumber():
    | { ok: true; value: number }
    | { ok: false; reason: 'invalid_json' | 'noncanonical_encoding' } {
    const start = pos
    let negative = false
    if (pos < len && text.charCodeAt(pos) === 0x2d) {
      negative = true
      pos += 1
    }
    if (pos >= len) {
      return { ok: false, reason: 'invalid_json' }
    }
    const firstDigit = text.charCodeAt(pos)
    if (firstDigit === 0x30) {
      pos += 1
      if (pos < len) {
        const afterZero = text.charCodeAt(pos)
        if (afterZero >= 0x30 && afterZero <= 0x39) {
          return { ok: false, reason: 'invalid_json' }
        }
      }
    } else if (firstDigit >= 0x31 && firstDigit <= 0x39) {
      pos += 1
      while (pos < len) {
        const d = text.charCodeAt(pos)
        if (d >= 0x30 && d <= 0x39) {
          pos += 1
        } else {
          break
        }
      }
    } else {
      return { ok: false, reason: 'invalid_json' }
    }

    let hasFraction = false
    if (pos < len && text.charCodeAt(pos) === 0x2e) {
      hasFraction = true
      pos += 1
      if (
        pos >= len ||
        text.charCodeAt(pos) < 0x30 ||
        text.charCodeAt(pos) > 0x39
      ) {
        return { ok: false, reason: 'invalid_json' }
      }
      while (
        pos < len &&
        text.charCodeAt(pos) >= 0x30 &&
        text.charCodeAt(pos) <= 0x39
      ) {
        pos += 1
      }
    }

    let hasExponent = false
    if (
      pos < len &&
      (text.charCodeAt(pos) === 0x65 || text.charCodeAt(pos) === 0x45)
    ) {
      hasExponent = true
      pos += 1
      if (
        pos < len &&
        (text.charCodeAt(pos) === 0x2b || text.charCodeAt(pos) === 0x2d)
      ) {
        pos += 1
      }
      if (
        pos >= len ||
        text.charCodeAt(pos) < 0x30 ||
        text.charCodeAt(pos) > 0x39
      ) {
        return { ok: false, reason: 'invalid_json' }
      }
      while (
        pos < len &&
        text.charCodeAt(pos) >= 0x30 &&
        text.charCodeAt(pos) <= 0x39
      ) {
        pos += 1
      }
    }

    const raw = text.slice(start, pos)
    if (hasExponent) {
      return { ok: false, reason: 'noncanonical_encoding' }
    }
    const parsed = Number(raw)
    if (Object.is(parsed, -0) || (negative && parsed === 0)) {
      return { ok: false, reason: 'noncanonical_encoding' }
    }
    if (hasFraction) {
      if (Number.isInteger(parsed)) {
        return { ok: false, reason: 'noncanonical_encoding' }
      }
      return { ok: true, value: parsed }
    }
    if (Number.isSafeInteger(parsed) && String(parsed) !== raw) {
      return { ok: false, reason: 'noncanonical_encoding' }
    }
    return { ok: true, value: parsed }
  }

  function parseObject(depth: number): StrictJsonParseResult {
    if (depth > maxDepth) {
      return { ok: false, reason: 'invalid_shape' }
    }
    pos += 1
    skipWs()
    const obj: Record<string, unknown> = Object.create(null)
    if (pos < len && text.charCodeAt(pos) === 0x7d) {
      pos += 1
      return { ok: true, value: obj }
    }
    const seen = new Set<string>()
    while (pos < len) {
      skipWs()
      const keyResult = parseString()
      if (!keyResult.ok) return keyResult
      const key = keyResult.value
      if (seen.has(key)) {
        return { ok: false, reason: 'duplicate_json_key' }
      }
      seen.add(key)
      skipWs()
      if (pos >= len || text.charCodeAt(pos) !== 0x3a) {
        return { ok: false, reason: 'invalid_json' }
      }
      pos += 1
      skipWs()
      const valueResult = parseValue(depth + 1)
      if (!valueResult.ok) return valueResult
      Object.defineProperty(obj, key, {
        value: valueResult.value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      skipWs()
      if (pos >= len) {
        return { ok: false, reason: 'invalid_json' }
      }
      const sep = text.charCodeAt(pos)
      if (sep === 0x7d) {
        pos += 1
        return { ok: true, value: obj }
      }
      if (sep === 0x2c) {
        pos += 1
        continue
      }
      return { ok: false, reason: 'invalid_json' }
    }
    return { ok: false, reason: 'invalid_json' }
  }

  function parseArray(depth: number): StrictJsonParseResult {
    if (depth > maxDepth) {
      return { ok: false, reason: 'invalid_shape' }
    }
    pos += 1
    skipWs()
    const arr: unknown[] = []
    if (pos < len && text.charCodeAt(pos) === 0x5d) {
      pos += 1
      return { ok: true, value: arr }
    }
    while (pos < len) {
      skipWs()
      const itemResult = parseValue(depth + 1)
      if (!itemResult.ok) return itemResult
      arr.push(itemResult.value)
      skipWs()
      if (pos >= len) {
        return { ok: false, reason: 'invalid_json' }
      }
      const sep = text.charCodeAt(pos)
      if (sep === 0x5d) {
        pos += 1
        return { ok: true, value: arr }
      }
      if (sep === 0x2c) {
        pos += 1
        continue
      }
      return { ok: false, reason: 'invalid_json' }
    }
    return { ok: false, reason: 'invalid_json' }
  }

  function parseValue(depth: number): StrictJsonParseResult {
    if (pos >= len) {
      return { ok: false, reason: 'invalid_json' }
    }
    const code = text.charCodeAt(pos)
    if (code === 0x7b) return parseObject(depth)
    if (code === 0x5b) return parseArray(depth)
    if (code === 0x22) return parseString()
    if (code === 0x2d || (code >= 0x30 && code <= 0x39)) {
      return parseNumber()
    }
    if (code === 0x74 && text.startsWith('true', pos)) {
      pos += 4
      return { ok: true, value: true }
    }
    if (code === 0x66 && text.startsWith('false', pos)) {
      pos += 5
      return { ok: true, value: false }
    }
    if (code === 0x6e && text.startsWith('null', pos)) {
      pos += 4
      return { ok: true, value: null }
    }
    return { ok: false, reason: 'invalid_json' }
  }

  skipWs()
  const root = parseValue(0)
  if (!root.ok) return root
  skipWs()
  if (pos !== len) {
    return { ok: false, reason: 'invalid_json' }
  }
  return root
}

export function continuityRecoveryHandoffPath(
  operation: ContinuityRecoveryHandoffOperation = 'handoff'
): string {
  return CONTINUITY_RECOVERY_HANDOFF_PATHS[operation]
}

export function continuityRecoveryStartVerificationPath(): typeof CONTINUITY_RECOVERY_START_VERIFICATION_PATH {
  return CONTINUITY_RECOVERY_START_VERIFICATION_PATH
}

export function isContinuityRecoveryAccountId(value: unknown): value is string {
  return isContinuityProbeCanonicalId16(value)
}

export function isContinuityRecoverySessionId(value: unknown): value is string {
  return isContinuityProbeCanonicalId16(value)
}

export function isContinuityRecoveryAttemptId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    decodeStrictBase64Url(
      value,
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.attemptIdBytes
    ) !== null
  )
}

export function isContinuityRecoveryChallenge(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    decodeStrictBase64Url(
      value,
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.challengeBytes
    ) !== null
  )
}

export function isContinuityRecoveryProbeObjectToken(
  value: unknown
): value is string {
  return (
    typeof value === 'string' &&
    decodeStrictBase64Url(
      value,
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.probeObjectTokenBytes
    ) !== null
  )
}

export function isContinuityRecoveryDeviceMode(
  value: unknown
): value is ContinuityRecoveryHandoffDeviceMode {
  return value === CONTINUITY_RECOVERY_HANDOFF_DEVICE_MODE
}

export function isContinuityRecoveryKeyEpoch(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    !Object.is(value, -0) &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxKeyEpoch
  )
}

export function isContinuityRecoveryKeyGeneration(
  value: unknown
): value is number {
  return (
    !Object.is(value, -0) &&
    isContinuityProbeGeneration(value) &&
    value <= CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxKeyGeneration
  )
}

export function isContinuityRecoveryDeadlineAt(
  value: unknown
): value is number {
  return (
    typeof value === 'number' &&
    !Object.is(value, -0) &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxDeadlineAtMs
  )
}

export function isContinuityRecoveryAttemptStatus(
  value: unknown
): value is ContinuityRecoveryAuthorizedAttemptStatus {
  return value === 'started' || value === 'verifying'
}

export function isContinuityRecoveryRolloutStatus(
  value: unknown
): value is ContinuityRecoveryAuthorizedRolloutStatus {
  return value === 'active' || value === 'paused'
}

export function isContinuityRecoveryDenialCode(
  value: unknown
): value is ContinuityRecoveryHandoffDenialCode {
  return typeof value === 'string' && DENIAL_CODE_SET.has(value)
}

export function matchesContinuityRecoveryCrosscheck(
  request: ContinuityRecoveryHandoffWireRequest,
  trusted: ContinuityRecoveryCrosscheckIdentity
): boolean {
  try {
    if (!isPlainObject(request) || !isPlainObject(trusted)) {
      return false
    }
    const reqAccountId = request.accountId
    const reqSessionId = request.sessionId
    const trustedAccountId = trusted.accountId
    const trustedSessionId = trusted.sessionId
    if (
      !isContinuityRecoveryAccountId(reqAccountId) ||
      !isContinuityRecoverySessionId(reqSessionId) ||
      !isContinuityRecoveryAccountId(trustedAccountId) ||
      !isContinuityRecoverySessionId(trustedSessionId)
    ) {
      return false
    }
    return (
      reqAccountId === trustedAccountId && reqSessionId === trustedSessionId
    )
  } catch {
    return false
  }
}

function validateAttemptBinding(
  raw: unknown
): ContinuityRecoveryAttemptBinding | null {
  try {
    if (!isPlainObject(raw) || !hasExactKeys(raw, BINDING_KEYS)) {
      return null
    }
    const attemptId = raw.attemptId
    const challenge = raw.challenge
    const probeObjectToken = raw.probeObjectToken
    if (
      !isContinuityRecoveryAttemptId(attemptId) ||
      !isContinuityRecoveryChallenge(challenge) ||
      !isContinuityRecoveryProbeObjectToken(probeObjectToken)
    ) {
      return null
    }
    return {
      attemptId,
      challenge,
      probeObjectToken,
    }
  } catch {
    return null
  }
}

function areDistinctAttemptBindings(
  source: ContinuityRecoveryAttemptBinding,
  destination: ContinuityRecoveryAttemptBinding
): boolean {
  return (
    source.attemptId !== destination.attemptId &&
    source.challenge !== destination.challenge &&
    source.probeObjectToken !== destination.probeObjectToken
  )
}

function validateResponseOptions(
  options: unknown
):
  | { ok: true; now: number | undefined }
  | { ok: false; reason: 'invalid_options' } {
  if (options === undefined) {
    return { ok: true, now: undefined }
  }
  try {
    if (!isPlainObject(options)) {
      return { ok: false, reason: 'invalid_options' }
    }
    const keys = Object.keys(options)
    if (keys.length === 0) {
      return { ok: true, now: undefined }
    }
    if (keys.length !== 1 || !hasOwn(options, 'now')) {
      return { ok: false, reason: 'invalid_options' }
    }
    const now = options.now
    if (now === undefined) {
      return { ok: true, now: undefined }
    }
    if (!isContinuityRecoveryDeadlineAt(now)) {
      return { ok: false, reason: 'invalid_options' }
    }
    return { ok: true, now }
  } catch {
    return { ok: false, reason: 'invalid_options' }
  }
}

function validateCoreRequestFields(
  raw: Record<string, unknown>
): ContinuityRecoveryHandoffParseRequestResult {
  const accountId = raw.accountId
  const migrationVersion = raw.migrationVersion
  const sessionId = raw.sessionId
  const rawSource = raw.source
  const rawDestination = raw.destination
  const deviceMode = raw.deviceMode
  const targetKeyEpoch = raw.targetKeyEpoch
  const targetKeyGeneration = raw.targetKeyGeneration

  if (!isContinuityProbeMigrationVersion(migrationVersion)) {
    return { ok: false, reason: 'unsupported_migration_version' }
  }
  if (!isContinuityRecoveryAccountId(accountId)) {
    return { ok: false, reason: 'invalid_account_id' }
  }
  if (!isContinuityRecoverySessionId(sessionId)) {
    return { ok: false, reason: 'invalid_session_id' }
  }
  const source = validateAttemptBinding(rawSource)
  if (!source) {
    return { ok: false, reason: 'invalid_source_binding' }
  }
  const destination = validateAttemptBinding(rawDestination)
  if (!destination) {
    return { ok: false, reason: 'invalid_destination_binding' }
  }
  if (!areDistinctAttemptBindings(source, destination)) {
    return { ok: false, reason: 'duplicate_binding_values' }
  }
  if (deviceMode === 'clean_device_restore') {
    return { ok: false, reason: 'clean_device_disallowed' }
  }
  if (!isContinuityRecoveryDeviceMode(deviceMode)) {
    return { ok: false, reason: 'invalid_device_mode' }
  }
  if (!isContinuityRecoveryKeyEpoch(targetKeyEpoch)) {
    return { ok: false, reason: 'invalid_target_key_epoch' }
  }
  if (!isContinuityRecoveryKeyGeneration(targetKeyGeneration)) {
    return { ok: false, reason: 'invalid_target_key_generation' }
  }

  return {
    ok: true,
    request: {
      accountId,
      migrationVersion: CONTINUITY_RECOVERY_MIGRATION_VERSION,
      sessionId,
      source,
      destination,
      deviceMode: CONTINUITY_RECOVERY_HANDOFF_DEVICE_MODE,
      targetKeyEpoch,
      targetKeyGeneration,
    },
  }
}

function validateRequest(
  raw: unknown
): ContinuityRecoveryHandoffParseRequestResult {
  try {
    if (!isPlainObject(raw)) {
      return { ok: false, reason: 'invalid_shape' }
    }
    if (!hasExactKeys(raw, REQUEST_KEYS)) {
      return { ok: false, reason: 'unexpected_fields' }
    }
    return validateCoreRequestFields(raw)
  } catch {
    return { ok: false, reason: 'invalid_shape' }
  }
}

function validateSkippedAttemptIds(
  raw: unknown,
  source: ContinuityRecoveryAttemptBinding,
  destination: ContinuityRecoveryAttemptBinding
): string[] | null {
  try {
    if (!Array.isArray(raw) || Object.getPrototypeOf(raw) !== Array.prototype) {
      return null
    }
    if (raw.length > CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxSkippedAttemptIds) {
      return null
    }
    if (Object.keys(raw).length !== raw.length) {
      return null
    }
    const seen = new Set<string>()
    const out: string[] = []
    for (let i = 0; i < raw.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(raw, i)) {
        return null
      }
      const id = raw[i]
      if (!isContinuityRecoveryAttemptId(id)) {
        return null
      }
      if (
        id === source.attemptId ||
        id === destination.attemptId ||
        id === source.probeObjectToken ||
        id === destination.probeObjectToken ||
        seen.has(id)
      ) {
        return null
      }
      seen.add(id)
      out.push(id)
    }
    return out
  } catch {
    return null
  }
}

function echoedBindingMatchesRequest(
  response: ContinuityRecoveryHandoffAuthorizedWireResponse,
  expected: ContinuityRecoveryHandoffWireRequest
): boolean {
  return (
    response.accountId === expected.accountId &&
    response.migrationVersion === expected.migrationVersion &&
    response.sessionId === expected.sessionId &&
    response.source.attemptId === expected.source.attemptId &&
    response.source.challenge === expected.source.challenge &&
    response.source.probeObjectToken === expected.source.probeObjectToken &&
    response.destination.attemptId === expected.destination.attemptId &&
    response.destination.challenge === expected.destination.challenge &&
    response.destination.probeObjectToken ===
      expected.destination.probeObjectToken &&
    response.deviceMode === expected.deviceMode &&
    response.targetKeyEpoch === expected.targetKeyEpoch &&
    response.targetKeyGeneration === expected.targetKeyGeneration
  )
}

function validateResponse(
  raw: unknown,
  requireVerificationStarted: boolean,
  expectedRequest: ContinuityRecoveryHandoffWireRequest | undefined,
  requireExpectedRequest: boolean,
  options: ContinuityRecoveryHandoffResponseValidationOptions | undefined
): ContinuityRecoveryHandoffParseResponseResult {
  const checkedOptions = validateResponseOptions(options)
  if (!checkedOptions.ok) return checkedOptions

  let validatedExpected: ContinuityRecoveryHandoffWireRequest | undefined
  if (requireExpectedRequest || expectedRequest !== undefined) {
    const checkedExpected = validateRequest(expectedRequest)
    if (!checkedExpected.ok) {
      return { ok: false, reason: 'invalid_expected_request' }
    }
    validatedExpected = checkedExpected.request
  }

  try {
    if (!isPlainObject(raw)) {
      return { ok: false, reason: 'invalid_shape' }
    }
    if (!hasOwn(raw, 'authorized')) {
      return { ok: false, reason: 'unexpected_fields' }
    }
    const authorized = raw.authorized
    if (authorized === false) {
      if (!hasExactKeys(raw, DENIED_RESPONSE_KEYS)) {
        return { ok: false, reason: 'unexpected_fields' }
      }
      const code = raw.code
      if (!isContinuityRecoveryDenialCode(code)) {
        return { ok: false, reason: 'invalid_denial_code' }
      }
      return {
        ok: true,
        response: {
          authorized: false,
          code,
        },
      }
    }
    if (authorized !== true) {
      return { ok: false, reason: 'invalid_authorized_flag' }
    }

    if (!hasExactKeys(raw, AUTHORIZED_RESPONSE_KEYS)) {
      return { ok: false, reason: 'unexpected_fields' }
    }

    const core = validateCoreRequestFields(raw)
    if (!core.ok) return core

    const isRecovery = raw.isRecovery
    const isCurrentAttempt = raw.isCurrentAttempt
    const attemptStatus = raw.attemptStatus
    const deadlineAt = raw.deadlineAt
    const rolloutStatus = raw.rolloutStatus
    const verificationAndRecoveryOpen = raw.verificationAndRecoveryOpen
    const stickyIncidentPresent = raw.stickyIncidentPresent
    const stickyIncidentCount = raw.stickyIncidentCount
    const unremediatedIncidentBlocking = raw.unremediatedIncidentBlocking
    const rawSkippedAttemptIds = raw.skippedAttemptIds
    const verificationStarted = raw.verificationStarted

    if (isRecovery !== true) {
      return { ok: false, reason: 'invalid_recovery_flag' }
    }
    if (isCurrentAttempt !== true) {
      return { ok: false, reason: 'invalid_current_attempt_flag' }
    }
    if (!isContinuityRecoveryAttemptStatus(attemptStatus)) {
      return { ok: false, reason: 'invalid_attempt_status' }
    }
    if (!isContinuityRecoveryDeadlineAt(deadlineAt)) {
      return { ok: false, reason: 'invalid_deadline' }
    }
    if (checkedOptions.now !== undefined && deadlineAt <= checkedOptions.now) {
      return { ok: false, reason: 'attempt_expired' }
    }
    if (!isContinuityRecoveryRolloutStatus(rolloutStatus)) {
      return { ok: false, reason: 'invalid_rollout_status' }
    }
    if (verificationAndRecoveryOpen !== true) {
      return { ok: false, reason: 'invalid_verification_open_flag' }
    }
    if (
      typeof stickyIncidentPresent !== 'boolean' ||
      typeof stickyIncidentCount !== 'number' ||
      Object.is(stickyIncidentCount, -0) ||
      !Number.isSafeInteger(stickyIncidentCount) ||
      stickyIncidentCount < 0 ||
      stickyIncidentCount >
        CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxStickyIncidentCount ||
      (stickyIncidentPresent
        ? stickyIncidentCount < 1
        : stickyIncidentCount !== 0)
    ) {
      return { ok: false, reason: 'invalid_sticky_incident' }
    }
    if (unremediatedIncidentBlocking !== false) {
      return { ok: false, reason: 'invalid_unremediated_incident_flag' }
    }
    const skippedAttemptIds = validateSkippedAttemptIds(
      rawSkippedAttemptIds,
      core.request.source,
      core.request.destination
    )
    if (!skippedAttemptIds) {
      return { ok: false, reason: 'invalid_skipped_attempt_ids' }
    }
    if (typeof verificationStarted !== 'boolean') {
      return { ok: false, reason: 'invalid_verification_started' }
    }
    if (requireVerificationStarted && verificationStarted !== true) {
      return { ok: false, reason: 'invalid_verification_started' }
    }

    const response: ContinuityRecoveryHandoffAuthorizedWireResponse = {
      authorized: true,
      ...core.request,
      isRecovery: true,
      isCurrentAttempt: true,
      attemptStatus,
      deadlineAt,
      rolloutStatus,
      verificationAndRecoveryOpen: true,
      stickyIncidentPresent,
      stickyIncidentCount,
      unremediatedIncidentBlocking: false,
      skippedAttemptIds,
      verificationStarted,
    }

    if (
      validatedExpected &&
      !echoedBindingMatchesRequest(response, validatedExpected)
    ) {
      return { ok: false, reason: 'binding_mismatch' }
    }

    return { ok: true, response }
  } catch {
    return { ok: false, reason: 'invalid_shape' }
  }
}

function parseBoundedStrictJson(
  rawText: unknown,
  maxBytes: number
):
  | { ok: true; value: unknown }
  | { ok: false; reason: ContinuityRecoveryHandoffCodecFailureReason } {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return { ok: false, reason: 'invalid_json' }
  }
  const size = measureStrictUtf8Bytes(rawText, maxBytes)
  if (!size.ok) return size
  return parseStrictCanonicalJson(
    rawText,
    CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxJsonDepth
  )
}

export function encodeContinuityRecoveryHandoffRequest(
  input: ContinuityRecoveryHandoffRequestInput
): ContinuityRecoveryHandoffEncodeRequestResult {
  return validateRequest(input)
}

export function encodeContinuityRecoveryHandoffRequestJson(
  input: ContinuityRecoveryHandoffRequestInput
): ContinuityRecoveryHandoffEncodeRequestJsonResult {
  const encoded = validateRequest(input)
  if (!encoded.ok) return encoded
  const json = JSON.stringify(encoded.request)
  const size = measureStrictUtf8Bytes(
    json,
    CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
  )
  if (!size.ok) return size
  return { ok: true, request: encoded.request, json }
}

export function parseContinuityRecoveryHandoffRequest(
  raw: unknown
): ContinuityRecoveryHandoffParseRequestResult {
  return validateRequest(raw)
}

export function parseContinuityRecoveryHandoffRequestJson(
  rawText: unknown
): ContinuityRecoveryHandoffParseRequestResult {
  const parsed = parseBoundedStrictJson(
    rawText,
    CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
  )
  if (!parsed.ok) return parsed
  return validateRequest(parsed.value)
}

export function encodeContinuityRecoveryStartVerificationRequest(
  input: ContinuityRecoveryStartVerificationRequestInput
): ContinuityRecoveryHandoffEncodeRequestResult {
  return validateRequest(input)
}

export function encodeContinuityRecoveryStartVerificationRequestJson(
  input: ContinuityRecoveryStartVerificationRequestInput
): ContinuityRecoveryHandoffEncodeRequestJsonResult {
  return encodeContinuityRecoveryHandoffRequestJson(input)
}

export function parseContinuityRecoveryStartVerificationRequest(
  raw: unknown
): ContinuityRecoveryHandoffParseRequestResult {
  return validateRequest(raw)
}

export function parseContinuityRecoveryStartVerificationRequestJson(
  rawText: unknown
): ContinuityRecoveryHandoffParseRequestResult {
  return parseContinuityRecoveryHandoffRequestJson(rawText)
}

function encodeResponseJson(
  input: unknown,
  requireVerificationStarted: boolean,
  expectedRequest: ContinuityRecoveryHandoffWireRequest | undefined,
  options: ContinuityRecoveryHandoffResponseValidationOptions | undefined
): ContinuityRecoveryHandoffEncodeResponseJsonResult {
  const encoded = validateResponse(
    input,
    requireVerificationStarted,
    expectedRequest,
    false,
    options
  )
  if (!encoded.ok) return encoded
  const json = JSON.stringify(encoded.response)
  const size = measureStrictUtf8Bytes(
    json,
    CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes
  )
  if (!size.ok) return size
  return { ok: true, response: encoded.response, json }
}

function parseResponseJson(
  rawText: unknown,
  requireVerificationStarted: boolean,
  expectedRequest: ContinuityRecoveryHandoffWireRequest,
  options: ContinuityRecoveryHandoffResponseValidationOptions | undefined
): ContinuityRecoveryHandoffParseResponseResult {
  const checkedOptions = validateResponseOptions(options)
  if (!checkedOptions.ok) return checkedOptions
  const checkedExpected = validateRequest(expectedRequest)
  if (!checkedExpected.ok) {
    return { ok: false, reason: 'invalid_expected_request' }
  }
  const parsed = parseBoundedStrictJson(
    rawText,
    CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes
  )
  if (!parsed.ok) return parsed
  return validateResponse(
    parsed.value,
    requireVerificationStarted,
    checkedExpected.request,
    true,
    options
  )
}

export function encodeContinuityRecoveryHandoffResponse(
  input: ContinuityRecoveryHandoffWireResponse,
  expectedRequest?: ContinuityRecoveryHandoffWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryHandoffEncodeResponseResult {
  return validateResponse(input, false, expectedRequest, false, options)
}

export function encodeContinuityRecoveryHandoffResponseJson(
  input: ContinuityRecoveryHandoffWireResponse,
  expectedRequest?: ContinuityRecoveryHandoffWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryHandoffEncodeResponseJsonResult {
  return encodeResponseJson(input, false, expectedRequest, options)
}

export function parseContinuityRecoveryHandoffResponse(
  raw: unknown,
  expectedRequest: ContinuityRecoveryHandoffWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryHandoffParseResponseResult {
  return validateResponse(raw, false, expectedRequest, true, options)
}

export function parseContinuityRecoveryHandoffResponseJson(
  rawText: unknown,
  expectedRequest: ContinuityRecoveryHandoffWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryHandoffParseResponseResult {
  return parseResponseJson(rawText, false, expectedRequest, options)
}

export function encodeContinuityRecoveryStartVerificationResponse(
  input: ContinuityRecoveryStartVerificationWireResponse,
  expectedRequest?: ContinuityRecoveryStartVerificationWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryStartVerificationEncodeResponseResult {
  return validateResponse(
    input,
    true,
    expectedRequest,
    false,
    options
  ) as ContinuityRecoveryStartVerificationEncodeResponseResult
}

export function encodeContinuityRecoveryStartVerificationResponseJson(
  input: ContinuityRecoveryStartVerificationWireResponse,
  expectedRequest?: ContinuityRecoveryStartVerificationWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryStartVerificationEncodeResponseJsonResult {
  return encodeResponseJson(
    input,
    true,
    expectedRequest,
    options
  ) as ContinuityRecoveryStartVerificationEncodeResponseJsonResult
}

export function parseContinuityRecoveryStartVerificationResponse(
  raw: unknown,
  expectedRequest: ContinuityRecoveryStartVerificationWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryStartVerificationParseResponseResult {
  return validateResponse(
    raw,
    true,
    expectedRequest,
    true,
    options
  ) as ContinuityRecoveryStartVerificationParseResponseResult
}

export function parseContinuityRecoveryStartVerificationResponseJson(
  rawText: unknown,
  expectedRequest: ContinuityRecoveryStartVerificationWireRequest,
  options?: ContinuityRecoveryHandoffResponseValidationOptions
): ContinuityRecoveryStartVerificationParseResponseResult {
  return parseResponseJson(
    rawText,
    true,
    expectedRequest,
    options
  ) as ContinuityRecoveryStartVerificationParseResponseResult
}
