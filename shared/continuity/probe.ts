import { decodeStrictBase64Url, encodeBase64Url } from '../pq/proofs'

export const CONTINUITY_PROBE_MIGRATION_VERSION = 2 as const

export const CONTINUITY_PROBE_OPERATIONS = ['put', 'get', 'delete'] as const

export type ContinuityProbeOperation =
  (typeof CONTINUITY_PROBE_OPERATIONS)[number]

export const CONTINUITY_PROBE_ROUTE_PREFIX =
  '/accounts/v1/continuity/probe' as const

export const CONTINUITY_PROBE_PATHS: Readonly<
  Record<ContinuityProbeOperation, string>
> = Object.freeze({
  put: `${CONTINUITY_PROBE_ROUTE_PREFIX}/put`,
  get: `${CONTINUITY_PROBE_ROUTE_PREFIX}/get`,
  delete: `${CONTINUITY_PROBE_ROUTE_PREFIX}/delete`,
})

export const CONTINUITY_PROBE_PRODUCTION_ID_BYTES = Object.freeze({
  attemptId: 16,
  challenge: 24,
  probeObjectToken: 16,
  accountId: 16,
  sessionId: 16,
})

export const CONTINUITY_PROBE_LIMITS = Object.freeze({
  attemptIdMinChars: 16,
  attemptIdMaxChars: 64,
  attemptIdProductionB64uChars: 22,
  challengeMinChars: 24,
  challengeMaxChars: 96,
  challengeProductionB64uChars: 32,
  probeObjectTokenMinChars: 16,
  probeObjectTokenMaxChars: 64,
  probeObjectTokenProductionB64uChars: 22,
  minBlobBytes: 1,
  maxBlobBytes: 4096,
  maxBlobB64uChars: 5462,
  maxObjectGeneration: Number.MAX_SAFE_INTEGER,
  maxRequestJsonBytes: 8 * 1024,
  maxResponseJsonBytes: 8 * 1024,
})

export type ContinuityProbeWireBinding = {
  migrationVersion: typeof CONTINUITY_PROBE_MIGRATION_VERSION
  attemptId: string
  challenge: string
  probeObjectToken: string
}

export type ContinuityProbePutWireRequest = ContinuityProbeWireBinding & {
  blob: string
}

export type ContinuityProbeGetWireRequest = ContinuityProbeWireBinding & {
  objectGeneration?: number
}

export type ContinuityProbeDeleteWireRequest = ContinuityProbeWireBinding & {
  objectGeneration?: number
}

export type ContinuityProbePutInput = ContinuityProbeWireBinding & {
  blob: Uint8Array
}

export type ContinuityProbeGetInput = ContinuityProbeWireBinding & {
  objectGeneration?: number
}

export type ContinuityProbeDeleteInput = ContinuityProbeWireBinding & {
  objectGeneration?: number
}

export type ContinuityProbePutWireResponse = {
  ok: true
  objectGeneration: number
}

export type ContinuityProbeGetPresentWireResponse = {
  ok: true
  objectGeneration: number
  blob: string
}

export type ContinuityProbeGetAbsentWireResponse = {
  ok: true
  absent: true
}

export type ContinuityProbeGetWireResponse =
  | ContinuityProbeGetPresentWireResponse
  | ContinuityProbeGetAbsentWireResponse

export type ContinuityProbeDeleteWireResponse = {
  ok: true
  absent: true
}

export type ContinuityProbeCodecFailureReason =
  | 'invalid_shape'
  | 'unexpected_fields'
  | 'unsupported_migration_version'
  | 'invalid_attempt_id'
  | 'invalid_challenge'
  | 'invalid_probe_object_token'
  | 'invalid_object_generation'
  | 'invalid_blob'
  | 'blob_too_large'
  | 'invalid_ok_flag'
  | 'invalid_absent_flag'

export type ContinuityProbeEncodeResult<T> =
  | { ok: true; request: T }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

export type ContinuityProbeParsePutRequestResult =
  | {
      ok: true
      request: ContinuityProbePutWireRequest
      blobBytes: Uint8Array<ArrayBuffer>
    }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

export type ContinuityProbeParseGetRequestResult =
  | { ok: true; request: ContinuityProbeGetWireRequest }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

export type ContinuityProbeParseDeleteRequestResult =
  | { ok: true; request: ContinuityProbeDeleteWireRequest }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

export type ContinuityProbeParsePutResponseResult =
  | { ok: true; response: ContinuityProbePutWireResponse }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

export type ContinuityProbeParseGetResponseResult =
  | {
      ok: true
      present: true
      response: ContinuityProbeGetPresentWireResponse
      blobBytes: Uint8Array<ArrayBuffer>
    }
  | {
      ok: true
      present: false
      response: ContinuityProbeGetAbsentWireResponse
    }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

export type ContinuityProbeParseDeleteResponseResult =
  | { ok: true; response: ContinuityProbeDeleteWireResponse }
  | { ok: false; reason: ContinuityProbeCodecFailureReason }

const COMMON_REQUEST_KEYS = [
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
] as const

const PUT_REQUEST_KEYS = [...COMMON_REQUEST_KEYS, 'blob'] as const
const GENERATION_REQUEST_KEYS = [
  ...COMMON_REQUEST_KEYS,
  'objectGeneration',
] as const
const PUT_RESPONSE_KEYS = ['ok', 'objectGeneration'] as const
const GET_PRESENT_RESPONSE_KEYS = ['ok', 'objectGeneration', 'blob'] as const
const ABSENT_RESPONSE_KEYS = ['ok', 'absent'] as const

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

function isCanonicalBase64UrlToken(
  value: unknown,
  minChars: number,
  maxChars: number
): value is string {
  if (typeof value !== 'string') return false
  if (value.length < minChars || value.length > maxChars) return false
  return decodeStrictBase64Url(value) !== null
}

export function continuityProbePath(
  operation: ContinuityProbeOperation
): string {
  return CONTINUITY_PROBE_PATHS[operation]
}

export function isContinuityProbeMigrationVersion(
  value: unknown
): value is typeof CONTINUITY_PROBE_MIGRATION_VERSION {
  return value === CONTINUITY_PROBE_MIGRATION_VERSION
}

export function isContinuityProbeAttemptId(value: unknown): value is string {
  return isCanonicalBase64UrlToken(
    value,
    CONTINUITY_PROBE_LIMITS.attemptIdMinChars,
    CONTINUITY_PROBE_LIMITS.attemptIdMaxChars
  )
}

export function isContinuityProbeChallenge(value: unknown): value is string {
  return isCanonicalBase64UrlToken(
    value,
    CONTINUITY_PROBE_LIMITS.challengeMinChars,
    CONTINUITY_PROBE_LIMITS.challengeMaxChars
  )
}

export function isContinuityProbeObjectToken(value: unknown): value is string {
  return isCanonicalBase64UrlToken(
    value,
    CONTINUITY_PROBE_LIMITS.probeObjectTokenMinChars,
    CONTINUITY_PROBE_LIMITS.probeObjectTokenMaxChars
  )
}

export function isContinuityProbeCanonicalId16(
  value: unknown
): value is string {
  return (
    typeof value === 'string' &&
    decodeStrictBase64Url(
      value,
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.accountId
    ) !== null
  )
}

export function isContinuityProbeGeneration(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= CONTINUITY_PROBE_LIMITS.maxObjectGeneration
  )
}

export function decodeContinuityProbeBlob(
  value: unknown
):
  | { ok: true; blob: string; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: 'invalid_blob' | 'blob_too_large' } {
  if (typeof value !== 'string' || value.length === 0) {
    return { ok: false, reason: 'invalid_blob' }
  }
  if (value.length > CONTINUITY_PROBE_LIMITS.maxBlobB64uChars) {
    return { ok: false, reason: 'blob_too_large' }
  }
  const bytes = decodeStrictBase64Url(value)
  if (
    bytes === null ||
    bytes.byteLength < CONTINUITY_PROBE_LIMITS.minBlobBytes
  ) {
    return { ok: false, reason: 'invalid_blob' }
  }
  if (bytes.byteLength > CONTINUITY_PROBE_LIMITS.maxBlobBytes) {
    return { ok: false, reason: 'blob_too_large' }
  }
  return { ok: true, blob: value, bytes }
}

export function encodeContinuityProbeBlob(
  bytes: unknown
):
  | { ok: true; blob: string }
  | { ok: false; reason: 'invalid_blob' | 'blob_too_large' } {
  if (!(bytes instanceof Uint8Array)) {
    return { ok: false, reason: 'invalid_blob' }
  }
  if (bytes.byteLength < CONTINUITY_PROBE_LIMITS.minBlobBytes) {
    return { ok: false, reason: 'invalid_blob' }
  }
  if (bytes.byteLength > CONTINUITY_PROBE_LIMITS.maxBlobBytes) {
    return { ok: false, reason: 'blob_too_large' }
  }
  return { ok: true, blob: encodeBase64Url(bytes) }
}

function validateWireBinding(
  obj: Record<string, unknown>
):
  | { ok: true; binding: ContinuityProbeWireBinding }
  | { ok: false; reason: ContinuityProbeCodecFailureReason } {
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

export function encodeContinuityProbePutRequest(
  input: ContinuityProbePutInput
): ContinuityProbeEncodeResult<ContinuityProbePutWireRequest> {
  if (!isPlainObject(input)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (!hasExactKeys(input, PUT_REQUEST_KEYS)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  const binding = validateWireBinding(input)
  if (!binding.ok) return binding
  const encodedBlob = encodeContinuityProbeBlob(input.blob)
  if (!encodedBlob.ok) return encodedBlob
  return {
    ok: true,
    request: {
      ...binding.binding,
      blob: encodedBlob.blob,
    },
  }
}

function encodeOptionalGenerationRequest<
  T extends ContinuityProbeGetWireRequest | ContinuityProbeDeleteWireRequest,
>(input: unknown): ContinuityProbeEncodeResult<T> {
  if (!isPlainObject(input)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  const hasGenerationKey = hasOwn(input, 'objectGeneration')
  const allowedKeys = hasGenerationKey
    ? GENERATION_REQUEST_KEYS
    : COMMON_REQUEST_KEYS
  if (!hasExactKeys(input, allowedKeys)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  const binding = validateWireBinding(input)
  if (!binding.ok) return binding
  if (!hasGenerationKey || input.objectGeneration === undefined) {
    return { ok: true, request: { ...binding.binding } as T }
  }
  if (!isContinuityProbeGeneration(input.objectGeneration)) {
    return { ok: false, reason: 'invalid_object_generation' }
  }
  return {
    ok: true,
    request: {
      ...binding.binding,
      objectGeneration: input.objectGeneration,
    } as T,
  }
}

export function encodeContinuityProbeGetRequest(
  input: ContinuityProbeGetInput
): ContinuityProbeEncodeResult<ContinuityProbeGetWireRequest> {
  return encodeOptionalGenerationRequest<ContinuityProbeGetWireRequest>(input)
}

export function encodeContinuityProbeDeleteRequest(
  input: ContinuityProbeDeleteInput
): ContinuityProbeEncodeResult<ContinuityProbeDeleteWireRequest> {
  return encodeOptionalGenerationRequest<ContinuityProbeDeleteWireRequest>(
    input
  )
}

export function parseContinuityProbePutRequest(
  raw: unknown
): ContinuityProbeParsePutRequestResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (!hasExactKeys(raw, PUT_REQUEST_KEYS)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  const binding = validateWireBinding(raw)
  if (!binding.ok) return binding
  const decoded = decodeContinuityProbeBlob(raw.blob)
  if (!decoded.ok) return decoded
  return {
    ok: true,
    request: {
      ...binding.binding,
      blob: decoded.blob,
    },
    blobBytes: decoded.bytes,
  }
}

function parseOptionalGenerationRequest<
  T extends ContinuityProbeGetWireRequest | ContinuityProbeDeleteWireRequest,
>(
  raw: unknown
):
  | { ok: true; request: T }
  | { ok: false; reason: ContinuityProbeCodecFailureReason } {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  const hasGenerationKey = hasOwn(raw, 'objectGeneration')
  const expectedKeys = hasGenerationKey
    ? GENERATION_REQUEST_KEYS
    : COMMON_REQUEST_KEYS
  if (!hasExactKeys(raw, expectedKeys)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  const binding = validateWireBinding(raw)
  if (!binding.ok) return binding
  if (!hasGenerationKey) {
    return { ok: true, request: { ...binding.binding } as T }
  }
  if (!isContinuityProbeGeneration(raw.objectGeneration)) {
    return { ok: false, reason: 'invalid_object_generation' }
  }
  return {
    ok: true,
    request: {
      ...binding.binding,
      objectGeneration: raw.objectGeneration,
    } as T,
  }
}

export function parseContinuityProbeGetRequest(
  raw: unknown
): ContinuityProbeParseGetRequestResult {
  return parseOptionalGenerationRequest<ContinuityProbeGetWireRequest>(raw)
}

export function parseContinuityProbeDeleteRequest(
  raw: unknown
): ContinuityProbeParseDeleteRequestResult {
  return parseOptionalGenerationRequest<ContinuityProbeDeleteWireRequest>(raw)
}

export function parseContinuityProbePutResponse(
  raw: unknown
): ContinuityProbeParsePutResponseResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (!hasExactKeys(raw, PUT_RESPONSE_KEYS)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  if (raw.ok !== true) {
    return { ok: false, reason: 'invalid_ok_flag' }
  }
  if (!isContinuityProbeGeneration(raw.objectGeneration)) {
    return { ok: false, reason: 'invalid_object_generation' }
  }
  return {
    ok: true,
    response: {
      ok: true,
      objectGeneration: raw.objectGeneration,
    },
  }
}

export function parseContinuityProbeGetResponse(
  raw: unknown
): ContinuityProbeParseGetResponseResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (hasExactKeys(raw, ABSENT_RESPONSE_KEYS)) {
    if (raw.ok !== true) {
      return { ok: false, reason: 'invalid_ok_flag' }
    }
    if (raw.absent !== true) {
      return { ok: false, reason: 'invalid_absent_flag' }
    }
    return {
      ok: true,
      present: false,
      response: {
        ok: true,
        absent: true,
      },
    }
  }
  if (hasExactKeys(raw, GET_PRESENT_RESPONSE_KEYS)) {
    if (raw.ok !== true) {
      return { ok: false, reason: 'invalid_ok_flag' }
    }
    if (!isContinuityProbeGeneration(raw.objectGeneration)) {
      return { ok: false, reason: 'invalid_object_generation' }
    }
    const decoded = decodeContinuityProbeBlob(raw.blob)
    if (!decoded.ok) return decoded
    return {
      ok: true,
      present: true,
      response: {
        ok: true,
        objectGeneration: raw.objectGeneration,
        blob: decoded.blob,
      },
      blobBytes: decoded.bytes,
    }
  }
  return { ok: false, reason: 'unexpected_fields' }
}

export function parseContinuityProbeDeleteResponse(
  raw: unknown
): ContinuityProbeParseDeleteResponseResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'invalid_shape' }
  }
  if (!hasExactKeys(raw, ABSENT_RESPONSE_KEYS)) {
    return { ok: false, reason: 'unexpected_fields' }
  }
  if (raw.ok !== true) {
    return { ok: false, reason: 'invalid_ok_flag' }
  }
  if (raw.absent !== true) {
    return { ok: false, reason: 'invalid_absent_flag' }
  }
  return {
    ok: true,
    response: {
      ok: true,
      absent: true,
    },
  }
}
