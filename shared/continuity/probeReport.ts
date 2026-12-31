import {
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_ROUTE_PREFIX,
  isContinuityProbeAttemptId,
  isContinuityProbeChallenge,
  isContinuityProbeGeneration,
  isContinuityProbeMigrationVersion,
  isContinuityProbeObjectToken,
  type ContinuityProbeWireBinding,
} from './probe'

export const CONTINUITY_PROBE_REPORT_PATH =
  `${CONTINUITY_PROBE_ROUTE_PREFIX}/report` as const

export const CONTINUITY_PROBE_REPORT_LIMITS = Object.freeze({
  maxRequestJsonBytes: 1024,
  maxResponseJsonBytes: 1024,
})

export const CONTINUITY_PROBE_REPORT_LOCAL_COMPARISONS = [
  'matched',
  'mismatch',
  'incomplete',
] as const

export type ContinuityProbeReportLocalComparison =
  (typeof CONTINUITY_PROBE_REPORT_LOCAL_COMPARISONS)[number]

export const CONTINUITY_PROBE_REPORT_OUTCOMES = [
  'passed',
  'incident_recorded',
] as const

export type ContinuityProbeReportOutcome =
  (typeof CONTINUITY_PROBE_REPORT_OUTCOMES)[number]

export type ContinuityProbeReportMatchedWireRequest =
  ContinuityProbeWireBinding & {
    localComparison: 'matched'
    objectGeneration: number
  }

export type ContinuityProbeReportMismatchWireRequest =
  ContinuityProbeWireBinding & {
    localComparison: 'mismatch'
    objectGeneration: number
  }

export type ContinuityProbeReportIncompleteWireRequest =
  ContinuityProbeWireBinding & {
    localComparison: 'incomplete'
    objectGeneration?: number
  }

export type ContinuityProbeReportWireRequest =
  | ContinuityProbeReportMatchedWireRequest
  | ContinuityProbeReportMismatchWireRequest
  | ContinuityProbeReportIncompleteWireRequest

export type ContinuityProbeReportInput = ContinuityProbeReportWireRequest

export type ContinuityProbeReportWireResponse = {
  ok: true
  objectGeneration: number
  outcome: ContinuityProbeReportOutcome
  deduplicated: boolean
}

export type ContinuityProbeReportCodecFailureReason =
  | 'invalid_shape'
  | 'unexpected_fields'
  | 'unsupported_migration_version'
  | 'invalid_attempt_id'
  | 'invalid_challenge'
  | 'invalid_probe_object_token'
  | 'invalid_local_comparison'
  | 'invalid_object_generation'
  | 'invalid_ok_flag'
  | 'invalid_outcome'
  | 'invalid_deduplicated_flag'
  | 'payload_too_large'
  | 'invalid_json'

export type ContinuityProbeReportEncodeRequestResult =
  | { ok: true; request: ContinuityProbeReportWireRequest }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason }

export type ContinuityProbeReportEncodeRequestJsonResult =
  | { ok: true; request: ContinuityProbeReportWireRequest; json: string }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason }

export type ContinuityProbeReportParseRequestResult =
  | { ok: true; request: ContinuityProbeReportWireRequest }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason }

export type ContinuityProbeReportEncodeResponseResult =
  | { ok: true; response: ContinuityProbeReportWireResponse }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason }

export type ContinuityProbeReportEncodeResponseJsonResult =
  | { ok: true; response: ContinuityProbeReportWireResponse; json: string }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason }

export type ContinuityProbeReportParseResponseResult =
  | { ok: true; response: ContinuityProbeReportWireResponse }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason }

const BASE_REQUEST_KEYS = [
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'localComparison',
] as const

const GENERATION_REQUEST_KEYS = [
  ...BASE_REQUEST_KEYS,
  'objectGeneration',
] as const

const REPORT_RESPONSE_KEYS = [
  'ok',
  'objectGeneration',
  'outcome',
  'deduplicated',
] as const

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

function utf8ByteLength(text: string): number {
  let length = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      length += 1
    } else if (code < 0x800) {
      length += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        length += 4
        i += 1
      } else {
        length += 3
      }
    } else {
      length += 3
    }
  }
  return length
}

export function continuityProbeReportPath(): typeof CONTINUITY_PROBE_REPORT_PATH {
  return CONTINUITY_PROBE_REPORT_PATH
}

export function isContinuityProbeReportLocalComparison(
  value: unknown
): value is ContinuityProbeReportLocalComparison {
  return value === 'matched' || value === 'mismatch' || value === 'incomplete'
}

export function isContinuityProbeReportOutcome(
  value: unknown
): value is ContinuityProbeReportOutcome {
  return value === 'passed' || value === 'incident_recorded'
}

function validateWireBinding(
  obj: Record<string, unknown>
):
  | { ok: true; binding: ContinuityProbeWireBinding }
  | { ok: false; reason: ContinuityProbeReportCodecFailureReason } {
  if (!isContinuityProbeMigrationVersion(obj.migrationVersion)) {
    return { ok: false, reason: 'unsupported_migration_version' }
  }
  if (!isContinuityProbeAttemptId(obj.attemptId)) {
    return { ok: false, reason: 'invalid_attempt_id' }
  }
  if (!isContinuityProbeChallenge(obj.challenge)) {
    return { ok: false, reason: 'invalid_challenge' }
  }
  if (!isContinuityProbeObjectToken(obj.probeObjectToken)) {
    return { ok: false, reason: 'invalid_probe_object_token' }
  }
  return {
    ok: true,
    binding: {
      migrationVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
      attemptId: obj.attemptId,
      challenge: obj.challenge,
      probeObjectToken: obj.probeObjectToken,
    },
  }
}

function validateReportRequest(
  raw: unknown,
  allowUndefinedOptionalGeneration: boolean
): ContinuityProbeReportParseRequestResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  const hasGenerationKey = hasOwn(raw, 'objectGeneration')
  const expectedKeys = hasGenerationKey
    ? GENERATION_REQUEST_KEYS
    : BASE_REQUEST_KEYS
  if (!hasExactKeys(raw, expectedKeys)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  const binding = validateWireBinding(raw)
  if (!binding.ok) return binding
  if (!isContinuityProbeReportLocalComparison(raw.localComparison)) {
    return { ok: false, reason: 'invalid_local_comparison' }
  }

  if (raw.localComparison === 'incomplete') {
    if (
      !hasGenerationKey ||
      (allowUndefinedOptionalGeneration && raw.objectGeneration === undefined)
    ) {
      return {
        ok: true,
        request: {
          ...binding.binding,
          localComparison: 'incomplete',
        },
      }
    }
    if (!isContinuityProbeGeneration(raw.objectGeneration)) {
      return { ok: false, reason: 'invalid_object_generation' }
    }
    return {
      ok: true,
      request: {
        ...binding.binding,
        localComparison: 'incomplete',
        objectGeneration: raw.objectGeneration,
      },
    }
  }

  if (!hasGenerationKey || !isContinuityProbeGeneration(raw.objectGeneration)) {
    return { ok: false, reason: 'invalid_object_generation' }
  }
  return {
    ok: true,
    request: {
      ...binding.binding,
      localComparison: raw.localComparison,
      objectGeneration: raw.objectGeneration,
    },
  }
}

export function encodeContinuityProbeReportRequest(
  input: ContinuityProbeReportInput
): ContinuityProbeReportEncodeRequestResult {
  return validateReportRequest(input, true)
}

export function encodeContinuityProbeReportRequestJson(
  input: ContinuityProbeReportInput
): ContinuityProbeReportEncodeRequestJsonResult {
  const encoded = encodeContinuityProbeReportRequest(input)
  if (!encoded.ok) return encoded
  const json = JSON.stringify(encoded.request)
  if (
    utf8ByteLength(json) > CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes
  ) {
    return { ok: false, reason: 'payload_too_large' }
  }
  return { ok: true, request: encoded.request, json }
}

export function parseContinuityProbeReportRequest(
  raw: unknown
): ContinuityProbeReportParseRequestResult {
  return validateReportRequest(raw, false)
}

export function parseContinuityProbeReportRequestJson(
  rawText: unknown
): ContinuityProbeReportParseRequestResult {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return { ok: false, reason: 'invalid_json' }
  }
  if (
    utf8ByteLength(rawText) > CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes
  ) {
    return { ok: false, reason: 'payload_too_large' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
  return parseContinuityProbeReportRequest(parsed)
}

function validateReportResponse(
  raw: unknown
): ContinuityProbeReportParseResponseResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (!hasExactKeys(raw, REPORT_RESPONSE_KEYS)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  if (raw.ok !== true) {
    return { ok: false, reason: 'invalid_ok_flag' }
  }
  if (!isContinuityProbeGeneration(raw.objectGeneration)) {
    return { ok: false, reason: 'invalid_object_generation' }
  }
  if (!isContinuityProbeReportOutcome(raw.outcome)) {
    return { ok: false, reason: 'invalid_outcome' }
  }
  if (typeof raw.deduplicated !== 'boolean') {
    return { ok: false, reason: 'invalid_deduplicated_flag' }
  }
  return {
    ok: true,
    response: {
      ok: true,
      objectGeneration: raw.objectGeneration,
      outcome: raw.outcome,
      deduplicated: raw.deduplicated,
    },
  }
}

export function encodeContinuityProbeReportResponse(
  input: ContinuityProbeReportWireResponse
): ContinuityProbeReportEncodeResponseResult {
  return validateReportResponse(input)
}

export function encodeContinuityProbeReportResponseJson(
  input: ContinuityProbeReportWireResponse
): ContinuityProbeReportEncodeResponseJsonResult {
  const encoded = encodeContinuityProbeReportResponse(input)
  if (!encoded.ok) return encoded
  const json = JSON.stringify(encoded.response)
  if (
    utf8ByteLength(json) > CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes
  ) {
    return { ok: false, reason: 'payload_too_large' }
  }
  return { ok: true, response: encoded.response, json }
}

export function parseContinuityProbeReportResponse(
  raw: unknown
): ContinuityProbeReportParseResponseResult {
  return validateReportResponse(raw)
}

export function parseContinuityProbeReportResponseJson(
  rawText: unknown
): ContinuityProbeReportParseResponseResult {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return { ok: false, reason: 'invalid_json' }
  }
  if (
    utf8ByteLength(rawText) >
    CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes
  ) {
    return { ok: false, reason: 'payload_too_large' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
  return parseContinuityProbeReportResponse(parsed)
}
