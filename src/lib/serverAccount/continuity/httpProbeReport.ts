import {
  CONTINUITY_PROBE_MIGRATION_VERSION,
  isContinuityProbeAttemptId,
  isContinuityProbeCanonicalId16,
  isContinuityProbeChallenge,
  isContinuityProbeGeneration,
  isContinuityProbeObjectToken,
} from '@shared/continuity/probe'
import {
  CONTINUITY_PROBE_REPORT_LIMITS,
  continuityProbeReportPath,
  encodeContinuityProbeReportRequestJson,
  parseContinuityProbeReportResponseJson,
  type ContinuityProbeReportCodecFailureReason,
  type ContinuityProbeReportInput,
  type ContinuityProbeReportOutcome,
  type ContinuityProbeReportWireRequest,
} from '@shared/continuity/probeReport'
import { concatBytes, fromUtf8, utf8 } from '@/lib/bytes'
import { HttpError, request, retryAfterMs } from '@/lib/http/request'
import { ACCOUNT_TIMEOUT_MS } from '@/lib/serverAccount/client'
import type {
  ActiveProbeIdentity,
  ResolvedProbeBearerSession,
} from '@/lib/serverAccount/continuity/httpProbePort'
import type { ContinuityProbeOutcome } from '@/lib/serverAccount/continuity/types'
import {
  AccountSessionError,
  toAccountSessionError,
} from '@/lib/serverAccount/session'

const BEARER_HEADER_PATTERN = /^Bearer [!-~]{1,4096}$/
const CONTENT_LENGTH_PATTERN = /^\d{1,12}$/
const MAX_ALLOWED_RETRIES = 2
const DEFAULT_IDEMPOTENT_RETRIES = 1

const ALLOWED_REPORT_INPUT_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'localComparison',
  'objectGeneration',
  'sessionId',
  'signal',
])

const ALLOWED_EVIDENCE_INPUT_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'outcome',
])

const ALLOWED_FROM_OUTCOME_INPUT_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'outcome',
  'sessionId',
  'signal',
])

const ALLOWED_OUTCOME_KEYS = new Set([
  'status',
  'cleanup',
  'objectGeneration',
  'checksumMatched',
  'cleanupConfirmed',
  'reason',
])

const ALLOWED_CURRENT_ATTEMPT_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
])

const NON_COMPARISON_FAIL_REASONS = new Set<ContinuityProbeOutcome['reason']>([
  'read_reload_failed',
  'read_reload_rejected',
  'get_failed',
  'not_found',
  'generation_mismatch',
  'decrypt_failed',
])

const SAFE_PROBE_REPORT_ERRORS = new Set([
  'unauthorized',
  'disabled',
  'upgrade_required',
  'rate_limited',
  'suspended',
  'not_found',
  'forbidden',
  'conflict',
  'gone',
  'too_large',
  'bad_request',
  'unavailable',
  'internal',
  'stale_attempt',
  'attempt_timed_out',
  'attempt_terminal',
  'incomplete_evidence',
  'probe_cleanup_incomplete',
])

export type ContinuityProbeReportErrorCode =
  | 'invalid_config'
  | 'invalid_request'
  | 'invalid_evidence'
  | 'invalid_session'
  | 'session_unavailable'
  | 'session_mismatch'
  | 'identity_mismatch'
  | 'protocol_mismatch'
  | 'epoch_mismatch'
  | 'attempt_mismatch'
  | 'binding_mismatch'
  | 'client_disposed'
  | 'redirect_rejected'
  | 'unexpected_status'
  | 'unexpected_content_type'
  | 'response_too_large'
  | 'malformed_response'
  | 'invalid_response'
  | 'generation_mismatch'
  | 'outcome_mismatch'

const ERROR_MESSAGES: Record<ContinuityProbeReportErrorCode, string> = {
  invalid_config: 'Invalid continuity probe report HTTP client configuration',
  invalid_request: 'Invalid continuity probe report wire request',
  invalid_evidence: 'Invalid or unusable continuity probe local evidence',
  invalid_session: 'Invalid continuity probe report session identifier',
  session_unavailable: 'Continuity probe report session bearer is unavailable',
  session_mismatch: 'Resolved bearer session does not match requested session',
  identity_mismatch:
    'Active account identity does not match expected probe report identity',
  protocol_mismatch:
    'Continuity probe report requires active protocol version 2',
  epoch_mismatch:
    'Active key epoch does not match expected probe report key epoch',
  attempt_mismatch:
    'Continuity probe report does not match current active attempt',
  binding_mismatch:
    'Continuity probe report binding does not match current active attempt',
  client_disposed: 'Continuity probe report client has been disposed',
  redirect_rejected: 'Continuity probe report refused HTTP redirect',
  unexpected_status: 'Continuity probe report requires HTTP 200 JSON response',
  unexpected_content_type:
    'Continuity probe report requires application/json response',
  response_too_large:
    'Continuity probe report response exceeded transport size limit',
  malformed_response:
    'Continuity probe report returned malformed JSON response',
  invalid_response: 'Continuity probe report response violated wire contract',
  generation_mismatch:
    'Continuity probe report response generation did not match request',
  outcome_mismatch:
    'Continuity probe report response outcome was inconsistent with request',
}

export class ContinuityProbeReportError extends Error {
  constructor(
    readonly code: ContinuityProbeReportErrorCode,
    readonly status: number | null = null,
    readonly reason?: ContinuityProbeReportCodecFailureReason
  ) {
    super(ERROR_MESSAGES[code])
    this.name = 'ContinuityProbeReportError'
  }
}

class ReportTransportFailure extends HttpError {
  constructor(
    readonly clientCode: ContinuityProbeReportErrorCode,
    status: number | null
  ) {
    super('client', status, clientCode, null, ERROR_MESSAGES[clientCode])
    this.name = 'ReportTransportFailure'
  }
}

class NonRetryableDisabledError extends HttpError {
  constructor(retryAfter: number | null) {
    super('client', 503, 'disabled', retryAfter)
    this.name = 'NonRetryableDisabledError'
  }
}

class LocalUpgradePause extends AccountSessionError {}

export type ActiveProbeReportAttempt = {
  migrationVersion: typeof CONTINUITY_PROBE_MIGRATION_VERSION
  attemptId: string
  challenge: string
  probeObjectToken: string
}

export type ResolveProbeReportSessionBearer = (input: {
  sessionId: string
  operation: 'report'
}) => Promise<ResolvedProbeBearerSession | null>

export type CreateHttpProbeReportClientOptions = {
  baseUrl: string
  expectedAccountId: string
  expectedKeyEpoch: number
  expectedKeyGeneration: number
  expectedProtocolVersion?: typeof CONTINUITY_PROBE_MIGRATION_VERSION
  resolveSessionBearer: ResolveProbeReportSessionBearer
  getActiveIdentity: () => ActiveProbeIdentity | null
  getCurrentAttempt: () => ActiveProbeReportAttempt | null
  isDisposed?: () => boolean
  onUpgradeRequired?: () => void
  paused?: () => boolean
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
  maxRetries?: number
  retryBaseDelayMs?: number
  retryMaxDelayMs?: number
}

export type ContinuityProbeReportEvidenceInput = {
  migrationVersion?: typeof CONTINUITY_PROBE_MIGRATION_VERSION
  attemptId: string
  challenge: string
  probeObjectToken: string
  outcome: ContinuityProbeOutcome
}

export type ContinuityProbeReportRequestInput = ContinuityProbeReportInput & {
  sessionId: string
  signal?: AbortSignal
}

export type ContinuityProbeReportFromOutcomeInput =
  ContinuityProbeReportEvidenceInput & {
    sessionId: string
    signal?: AbortSignal
  }

export type ContinuityProbeReportResult = Readonly<{
  objectGeneration: number
  outcome: ContinuityProbeReportOutcome
  deduplicated: boolean
}>

export type ContinuityProbeReportClient = {
  report: (
    input: ContinuityProbeReportRequestInput
  ) => Promise<ContinuityProbeReportResult>
  reportFromOutcome: (
    input: ContinuityProbeReportFromOutcomeInput
  ) => Promise<ContinuityProbeReportResult>
  dispose: () => void
  readonly isDisposed: boolean
}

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

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AbortSignal).aborted === 'boolean' &&
    typeof (value as AbortSignal).addEventListener === 'function' &&
    typeof (value as AbortSignal).removeEventListener === 'function'
  )
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.trim() !== raw) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (
    (parsed.protocol !== 'https:' &&
      !(
        parsed.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
      )) ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${cleanPath}`
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase()
  return mediaType === 'application/json'
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400
}

function isRedirectError(error: unknown): boolean {
  if (error instanceof HttpError) return false
  for (let depth = 0; depth < 3 && error instanceof Error; depth++) {
    if (/redirect/i.test(error.message)) return true
    error = error.cause
  }
  return false
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel?.()
  } catch {}
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
  rejectOnOverflow: boolean
): Promise<Uint8Array> {
  const rawLength = response.headers.get('content-length')
  if (rawLength !== null) {
    const trimmed = rawLength.trim()
    if (!CONTENT_LENGTH_PATTERN.test(trimmed)) {
      await cancelBody(response)
      if (rejectOnOverflow) {
        throw new ReportTransportFailure('response_too_large', response.status)
      }
      return new Uint8Array(0)
    }
    const declared = Number(trimmed)
    if (!Number.isSafeInteger(declared) || declared > maxBytes) {
      await cancelBody(response)
      if (rejectOnOverflow) {
        throw new ReportTransportFailure('response_too_large', response.status)
      }
      return new Uint8Array(0)
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) break
        const chunk =
          next.value instanceof Uint8Array
            ? next.value
            : new Uint8Array(next.value)
        total += chunk.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          if (rejectOnOverflow) {
            throw new ReportTransportFailure(
              'response_too_large',
              response.status
            )
          }
          return new Uint8Array(0)
        }
        chunks.push(chunk)
      }
    } finally {
      reader.releaseLock()
    }
    return chunks.length === 1 ? chunks[0] : concatBytes(...chunks)
  }

  if (typeof response.arrayBuffer === 'function') {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) {
      if (rejectOnOverflow) {
        throw new ReportTransportFailure('response_too_large', response.status)
      }
      return new Uint8Array(0)
    }
    return buffer
  }

  const text = await response.text()
  const bytes = utf8(text)
  if (bytes.byteLength > maxBytes) {
    if (rejectOnOverflow) {
      throw new ReportTransportFailure('response_too_large', response.status)
    }
    return new Uint8Array(0)
  }
  return bytes
}

function isDisabledErrorBody(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) return false
  try {
    const parsed = JSON.parse(fromUtf8(bytes)) as {
      code?: unknown
      error?: unknown
    } | null
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed.code === 'disabled' || parsed.error === 'disabled')
    )
  } catch {
    return false
  }
}

function validateProbeOutcome(
  raw: unknown
):
  | { localComparison: 'matched'; objectGeneration: number }
  | { localComparison: 'mismatch'; objectGeneration: number }
  | { localComparison: 'incomplete'; objectGeneration?: number } {
  if (!isPlainObject(raw)) {
    throw new ContinuityProbeReportError('invalid_evidence')
  }
  const keys = Object.keys(raw)
  if (
    keys.length !== ALLOWED_OUTCOME_KEYS.size ||
    keys.some((key) => !ALLOWED_OUTCOME_KEYS.has(key))
  ) {
    throw new ContinuityProbeReportError('invalid_evidence')
  }

  const status = raw.status
  const cleanup = raw.cleanup
  const objectGeneration = raw.objectGeneration
  const checksumMatched = raw.checksumMatched
  const cleanupConfirmed = raw.cleanupConfirmed
  const reason = raw.reason

  if (
    (status !== 'pass' && status !== 'fail' && status !== 'incomplete') ||
    (cleanup !== 'cleaned' &&
      cleanup !== 'cleanup_failed' &&
      cleanup !== 'not_created') ||
    typeof checksumMatched !== 'boolean' ||
    typeof cleanupConfirmed !== 'boolean' ||
    typeof reason !== 'string'
  ) {
    throw new ContinuityProbeReportError('invalid_evidence')
  }

  if (
    objectGeneration !== null &&
    !isContinuityProbeGeneration(objectGeneration)
  ) {
    throw new ContinuityProbeReportError('invalid_evidence')
  }

  if (cleanupConfirmed !== (cleanup === 'cleaned')) {
    throw new ContinuityProbeReportError('invalid_evidence')
  }

  if (status === 'pass' || reason === 'ok') {
    if (
      status !== 'pass' ||
      reason !== 'ok' ||
      checksumMatched !== true ||
      cleanup !== 'cleaned' ||
      cleanupConfirmed !== true ||
      !isContinuityProbeGeneration(objectGeneration)
    ) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return {
      localComparison: 'matched',
      objectGeneration,
    }
  }

  if (reason === 'mismatch') {
    if (
      status !== 'fail' ||
      checksumMatched !== false ||
      cleanup === 'not_created' ||
      !isContinuityProbeGeneration(objectGeneration)
    ) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return {
      localComparison: 'mismatch',
      objectGeneration,
    }
  }

  if (reason === 'skipped') {
    if (
      status !== 'incomplete' ||
      cleanup !== 'not_created' ||
      objectGeneration !== null ||
      checksumMatched !== false ||
      cleanupConfirmed !== false
    ) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return { localComparison: 'incomplete' }
  }

  if (reason === 'recovery_attempt_required') {
    if (
      status !== 'incomplete' ||
      cleanup !== 'cleaned' ||
      cleanupConfirmed !== true ||
      (checksumMatched === true && objectGeneration === null)
    ) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return objectGeneration !== null
      ? { localComparison: 'incomplete', objectGeneration }
      : { localComparison: 'incomplete' }
  }

  if (status === 'incomplete') {
    throw new ContinuityProbeReportError('invalid_evidence')
  }

  if (reason === 'put_failed') {
    if (checksumMatched !== false || objectGeneration !== null) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return { localComparison: 'incomplete' }
  }

  if (reason === 'cleanup_failed') {
    if (
      cleanup !== 'cleanup_failed' ||
      cleanupConfirmed !== false ||
      (checksumMatched === true && objectGeneration === null)
    ) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return objectGeneration !== null
      ? { localComparison: 'incomplete', objectGeneration }
      : { localComparison: 'incomplete' }
  }

  if (
    NON_COMPARISON_FAIL_REASONS.has(reason as ContinuityProbeOutcome['reason'])
  ) {
    if (
      checksumMatched !== false ||
      cleanup === 'not_created' ||
      !isContinuityProbeGeneration(objectGeneration)
    ) {
      throw new ContinuityProbeReportError('invalid_evidence')
    }
    return { localComparison: 'incomplete', objectGeneration }
  }

  throw new ContinuityProbeReportError('invalid_evidence')
}

export function buildContinuityProbeReportEvidence(
  input: ContinuityProbeReportEvidenceInput
): Readonly<ContinuityProbeReportWireRequest> {
  if (!isPlainObject(input)) {
    throw new ContinuityProbeReportError(
      'invalid_request',
      null,
      'invalid_shape'
    )
  }
  if (Object.keys(input).some((key) => !ALLOWED_EVIDENCE_INPUT_KEYS.has(key))) {
    throw new ContinuityProbeReportError(
      'invalid_request',
      null,
      'unexpected_fields'
    )
  }
  const migrationVersion =
    input.migrationVersion === undefined
      ? CONTINUITY_PROBE_MIGRATION_VERSION
      : input.migrationVersion

  const classification = validateProbeOutcome(input.outcome)
  const candidate =
    classification.localComparison === 'incomplete'
      ? {
          migrationVersion,
          attemptId: input.attemptId,
          challenge: input.challenge,
          probeObjectToken: input.probeObjectToken,
          localComparison: 'incomplete' as const,
          ...(classification.objectGeneration !== undefined
            ? { objectGeneration: classification.objectGeneration }
            : {}),
        }
      : {
          migrationVersion,
          attemptId: input.attemptId,
          challenge: input.challenge,
          probeObjectToken: input.probeObjectToken,
          localComparison: classification.localComparison,
          objectGeneration: classification.objectGeneration,
        }

  const encoded = encodeContinuityProbeReportRequestJson(
    candidate as ContinuityProbeReportInput
  )
  if (!encoded.ok) {
    throw new ContinuityProbeReportError(
      'invalid_request',
      null,
      encoded.reason
    )
  }
  return Object.freeze({ ...encoded.request })
}

export function createHttpContinuityProbeReportClient(
  config: CreateHttpProbeReportClientOptions
): ContinuityProbeReportClient {
  if (!isPlainObject(config)) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  const options = { ...config }
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  if (!isContinuityProbeCanonicalId16(options.expectedAccountId)) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (!isNonNegativeSafeInt(options.expectedKeyEpoch)) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (!isPositiveSafeInt(options.expectedKeyGeneration)) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  const expectedProtocolVersion =
    options.expectedProtocolVersion ?? CONTINUITY_PROBE_MIGRATION_VERSION
  if (expectedProtocolVersion !== CONTINUITY_PROBE_MIGRATION_VERSION) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (typeof options.resolveSessionBearer !== 'function') {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (typeof options.getActiveIdentity !== 'function') {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (typeof options.getCurrentAttempt !== 'function') {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (
    options.isDisposed !== undefined &&
    typeof options.isDisposed !== 'function'
  ) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (
    options.onUpgradeRequired !== undefined &&
    typeof options.onUpgradeRequired !== 'function'
  ) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (options.paused !== undefined && typeof options.paused !== 'function') {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (
    options.fetchImpl !== undefined &&
    typeof options.fetchImpl !== 'function'
  ) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (options.signal !== undefined && !isAbortSignal(options.signal)) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  const timeoutMs = options.timeoutMs ?? ACCOUNT_TIMEOUT_MS
  if (!isPositiveSafeInt(timeoutMs) || timeoutMs > ACCOUNT_TIMEOUT_MS) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  const maxRetries = options.maxRetries ?? DEFAULT_IDEMPOTENT_RETRIES
  if (!isNonNegativeSafeInt(maxRetries) || maxRetries > MAX_ALLOWED_RETRIES) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (
    options.retryBaseDelayMs !== undefined &&
    (!isNonNegativeSafeInt(options.retryBaseDelayMs) ||
      options.retryBaseDelayMs > ACCOUNT_TIMEOUT_MS)
  ) {
    throw new ContinuityProbeReportError('invalid_config')
  }
  if (
    options.retryMaxDelayMs !== undefined &&
    (!isNonNegativeSafeInt(options.retryMaxDelayMs) ||
      options.retryMaxDelayMs > ACCOUNT_TIMEOUT_MS)
  ) {
    throw new ContinuityProbeReportError('invalid_config')
  }

  const baseFetch: typeof fetch = options.fetchImpl ?? fetch
  const disposeController = new AbortController()
  let disposed = false

  function isClientDisposed(): boolean {
    return disposed || options.isDisposed?.() === true
  }

  function assertNotDisposed(): void {
    if (isClientDisposed()) {
      throw new ContinuityProbeReportError('client_disposed')
    }
  }

  function refuseIfPaused(): void {
    if (options.paused?.()) {
      throw new LocalUpgradePause('upgrade', {
        status: 426,
        serverCode: 'upgrade_required',
      })
    }
  }

  function assertIdentityMatches(identity: ActiveProbeIdentity): void {
    if (!isPlainObject(identity)) {
      throw new ContinuityProbeReportError('identity_mismatch')
    }
    if (
      !isContinuityProbeCanonicalId16(identity.accountId) ||
      identity.accountId !== options.expectedAccountId
    ) {
      throw new ContinuityProbeReportError('identity_mismatch')
    }
    if (identity.protocolVersion !== expectedProtocolVersion) {
      throw new ContinuityProbeReportError('protocol_mismatch')
    }
    if (
      !isNonNegativeSafeInt(identity.keyEpoch) ||
      identity.keyEpoch !== options.expectedKeyEpoch
    ) {
      throw new ContinuityProbeReportError('epoch_mismatch')
    }
    if (
      !isPositiveSafeInt(identity.keyGeneration) ||
      identity.keyGeneration !== options.expectedKeyGeneration
    ) {
      throw new ContinuityProbeReportError('identity_mismatch')
    }
    if (
      identity.sessionAccepted !== undefined &&
      identity.sessionAccepted !== true
    ) {
      throw new ContinuityProbeReportError('session_mismatch')
    }
  }

  function verifyActiveIdentity(): void {
    assertNotDisposed()
    refuseIfPaused()
    const active = options.getActiveIdentity()
    if (!active) {
      throw new ContinuityProbeReportError('identity_mismatch')
    }
    assertIdentityMatches(active)
  }

  function assertCurrentAttemptMatches(
    bound: Readonly<ContinuityProbeReportWireRequest>
  ): void {
    const current = options.getCurrentAttempt()
    if (!isPlainObject(current)) {
      throw new ContinuityProbeReportError('attempt_mismatch')
    }
    const keys = Object.keys(current)
    if (
      keys.length !== ALLOWED_CURRENT_ATTEMPT_KEYS.size ||
      keys.some((key) => !ALLOWED_CURRENT_ATTEMPT_KEYS.has(key))
    ) {
      throw new ContinuityProbeReportError('binding_mismatch')
    }
    if (current.migrationVersion !== CONTINUITY_PROBE_MIGRATION_VERSION) {
      throw new ContinuityProbeReportError('binding_mismatch')
    }
    if (
      !isContinuityProbeAttemptId(current.attemptId) ||
      current.attemptId !== bound.attemptId
    ) {
      throw new ContinuityProbeReportError('attempt_mismatch')
    }
    if (
      !isContinuityProbeChallenge(current.challenge) ||
      current.challenge !== bound.challenge
    ) {
      throw new ContinuityProbeReportError('binding_mismatch')
    }
    if (
      !isContinuityProbeObjectToken(current.probeObjectToken) ||
      current.probeObjectToken !== bound.probeObjectToken
    ) {
      throw new ContinuityProbeReportError('binding_mismatch')
    }
  }

  async function resolveAndVerifyBearer(
    requestedSessionId: string,
    bound: Readonly<ContinuityProbeReportWireRequest>
  ): Promise<string> {
    assertNotDisposed()
    assertCurrentAttemptMatches(bound)
    verifyActiveIdentity()
    const resolved = await options.resolveSessionBearer({
      sessionId: requestedSessionId,
      operation: 'report',
    })
    assertNotDisposed()
    assertCurrentAttemptMatches(bound)
    if (!resolved || !isPlainObject(resolved)) {
      throw new ContinuityProbeReportError('session_unavailable')
    }
    if (
      !isContinuityProbeCanonicalId16(resolved.sessionId) ||
      resolved.sessionId !== requestedSessionId ||
      resolved.sessionAccepted !== true
    ) {
      throw new ContinuityProbeReportError('session_mismatch')
    }
    assertIdentityMatches(resolved)
    if (
      typeof resolved.authorization !== 'string' ||
      !BEARER_HEADER_PATTERN.test(resolved.authorization)
    ) {
      throw new ContinuityProbeReportError('session_unavailable')
    }
    verifyActiveIdentity()
    return resolved.authorization
  }

  async function sendReport(
    bound: Readonly<ContinuityProbeReportWireRequest>,
    bodyText: string,
    requestedSessionId: string,
    callSignal?: AbortSignal
  ): Promise<ContinuityProbeReportResult> {
    assertNotDisposed()
    assertCurrentAttemptMatches(bound)
    verifyActiveIdentity()

    if (
      utf8(bodyText).byteLength >
      CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes
    ) {
      throw new ContinuityProbeReportError(
        'invalid_request',
        null,
        'payload_too_large'
      )
    }

    const url = `${baseUrl}${continuityProbeReportPath()}`
    const combinedController = new AbortController()
    const forwardAbort = () => combinedController.abort()
    const attachedSignals: AbortSignal[] = [disposeController.signal]
    if (options.signal) attachedSignals.push(options.signal)
    if (callSignal) attachedSignals.push(callSignal)
    for (const sig of attachedSignals) {
      if (sig.aborted) {
        combinedController.abort()
      } else {
        sig.addEventListener('abort', forwardAbort, { once: true })
      }
    }

    const hardenedFetch: typeof fetch = async (input, init) => {
      let currentAuthorization: string
      try {
        currentAuthorization = await resolveAndVerifyBearer(
          requestedSessionId,
          bound
        )
        assertNotDisposed()
        assertCurrentAttemptMatches(bound)
        verifyActiveIdentity()
      } catch (error) {
        if (isClientDisposed()) {
          throw new ReportTransportFailure('client_disposed', null)
        }
        if (error instanceof ContinuityProbeReportError) {
          throw new ReportTransportFailure(error.code, error.status)
        }
        if (error instanceof HttpError) throw error
        const failure = toAccountSessionError(error)
        if (failure.failure === 'upgrade') throw failure
        throw new ReportTransportFailure('session_unavailable', null)
      }
      if (isClientDisposed()) {
        throw new ReportTransportFailure('client_disposed', null)
      }
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }

      let response: Response
      try {
        response = await baseFetch(input, {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string> | undefined),
            authorization: currentAuthorization,
          },
          redirect: 'error',
          cache: 'no-store',
          credentials: 'omit',
        })
      } catch (error) {
        if (isClientDisposed()) {
          throw new ReportTransportFailure('client_disposed', null)
        }
        if (isRedirectError(error)) {
          throw new ReportTransportFailure('redirect_rejected', null)
        }
        throw error
      }

      if (isClientDisposed()) {
        await cancelBody(response)
        throw new ReportTransportFailure('client_disposed', null)
      }
      if (
        response.redirected ||
        (response.url && response.url !== url) ||
        response.type === 'opaqueredirect' ||
        isRedirectStatus(response.status)
      ) {
        await cancelBody(response)
        throw new ReportTransportFailure(
          'redirect_rejected',
          response.status || null
        )
      }
      if (
        response.type === 'opaque' ||
        response.type === 'error' ||
        !Number.isInteger(response.status) ||
        (response.status !== 200 &&
          (response.status < 400 || response.status > 599))
      ) {
        await cancelBody(response)
        throw new ReportTransportFailure('unexpected_status', response.status)
      }
      if (
        response.status === 200 &&
        !isJsonContentType(response.headers.get('content-type'))
      ) {
        await cancelBody(response)
        throw new ReportTransportFailure('unexpected_content_type', 200)
      }

      const bytes = await readBoundedBytes(
        response,
        CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes,
        response.status === 200
      )

      if (isClientDisposed()) {
        throw new ReportTransportFailure('client_disposed', null)
      }

      if (response.status === 503 && isDisabledErrorBody(bytes)) {
        throw new NonRetryableDisabledError(
          retryAfterMs(response.headers.get('retry-after'))
        )
      }

      const headers = new Headers()
      const contentType = response.headers.get('content-type')
      if (contentType) headers.set('content-type', contentType)
      const retryAfter = response.headers.get('retry-after')
      if (retryAfter) headers.set('retry-after', retryAfter)
      return new Response(fromUtf8(bytes), {
        status: response.status,
        headers,
      })
    }

    let responseText: string
    try {
      const response = await request<string>({
        url,
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: bodyText,
        responseType: 'text',
        timeoutMs,
        signal: combinedController.signal,
        idempotent: true,
        retry:
          maxRetries > 0
            ? {
                retries: maxRetries,
                ...(options.retryBaseDelayMs !== undefined && {
                  baseDelayMs: options.retryBaseDelayMs,
                }),
                ...(options.retryMaxDelayMs !== undefined && {
                  maxDelayMs: options.retryMaxDelayMs,
                }),
                retryTimeouts: true,
              }
            : undefined,
        fetchImpl: hardenedFetch,
      })
      if (response.status !== 200) {
        throw new ContinuityProbeReportError(
          'unexpected_status',
          response.status
        )
      }
      responseText = response.data
    } catch (error) {
      if (error instanceof ReportTransportFailure) {
        throw new ContinuityProbeReportError(error.clientCode, error.status)
      }
      if (isClientDisposed()) {
        throw new ContinuityProbeReportError('client_disposed')
      }
      if (error instanceof NonRetryableDisabledError) {
        throw new HttpError('server', 503, 'disabled', error.retryAfterMs)
      }
      if (error instanceof LocalUpgradePause) throw error
      if (error instanceof ContinuityProbeReportError) throw error
      if (error instanceof HttpError) {
        if (
          error.status === 426 ||
          error.serverCode === 'upgrade_required' ||
          (error instanceof AccountSessionError && error.failure === 'upgrade')
        ) {
          options.onUpgradeRequired?.()
          throw new AccountSessionError('upgrade', {
            status: 426,
            serverCode: 'upgrade_required',
          })
        }
        const code = error.serverCode
        throw new HttpError(
          error.kind,
          error.status,
          code && SAFE_PROBE_REPORT_ERRORS.has(code) ? code : null,
          error.retryAfterMs
        )
      }
      throw new ContinuityProbeReportError('invalid_response')
    } finally {
      for (const sig of attachedSignals) {
        sig.removeEventListener('abort', forwardAbort)
      }
    }

    assertNotDisposed()
    assertCurrentAttemptMatches(bound)
    verifyActiveIdentity()

    if (typeof responseText !== 'string' || responseText.length === 0) {
      throw new ContinuityProbeReportError('malformed_response', 200)
    }

    const parsed = parseContinuityProbeReportResponseJson(responseText)
    if (!parsed.ok) {
      if (parsed.reason === 'payload_too_large') {
        throw new ContinuityProbeReportError(
          'response_too_large',
          200,
          parsed.reason
        )
      }
      if (parsed.reason === 'invalid_json') {
        throw new ContinuityProbeReportError(
          'malformed_response',
          200,
          parsed.reason
        )
      }
      throw new ContinuityProbeReportError(
        'invalid_response',
        200,
        parsed.reason
      )
    }

    if (bound.localComparison === 'incomplete') {
      throw new ContinuityProbeReportError('outcome_mismatch', 200)
    }

    if (parsed.response.objectGeneration !== bound.objectGeneration) {
      throw new ContinuityProbeReportError('generation_mismatch', 200)
    }

    const expectedOutcome: ContinuityProbeReportOutcome =
      bound.localComparison === 'matched' ? 'passed' : 'incident_recorded'
    if (parsed.response.outcome !== expectedOutcome) {
      throw new ContinuityProbeReportError('outcome_mismatch', 200)
    }

    return Object.freeze({
      objectGeneration: parsed.response.objectGeneration,
      outcome: parsed.response.outcome,
      deduplicated: parsed.response.deduplicated,
    })
  }

  return {
    report: async (
      input: ContinuityProbeReportRequestInput
    ): Promise<ContinuityProbeReportResult> => {
      assertNotDisposed()
      if (!isPlainObject(input)) {
        throw new ContinuityProbeReportError(
          'invalid_request',
          null,
          'invalid_shape'
        )
      }
      if (
        Object.keys(input).some((key) => !ALLOWED_REPORT_INPUT_KEYS.has(key))
      ) {
        throw new ContinuityProbeReportError(
          'invalid_request',
          null,
          'unexpected_fields'
        )
      }
      if (!isContinuityProbeCanonicalId16(input.sessionId)) {
        throw new ContinuityProbeReportError('invalid_session')
      }
      if (input.signal !== undefined && !isAbortSignal(input.signal)) {
        throw new ContinuityProbeReportError('invalid_request')
      }
      const wireCandidate: Record<string, unknown> = {
        migrationVersion: input.migrationVersion,
        attemptId: input.attemptId,
        challenge: input.challenge,
        probeObjectToken: input.probeObjectToken,
        localComparison: input.localComparison,
        ...(hasOwn(input, 'objectGeneration') &&
        input.objectGeneration !== undefined
          ? { objectGeneration: input.objectGeneration }
          : {}),
      }
      const encoded = encodeContinuityProbeReportRequestJson(
        wireCandidate as ContinuityProbeReportInput
      )
      if (!encoded.ok) {
        throw new ContinuityProbeReportError(
          'invalid_request',
          null,
          encoded.reason
        )
      }
      const bound = Object.freeze({ ...encoded.request })
      const requestedSessionId = input.sessionId
      const callSignal = input.signal
      return sendReport(bound, encoded.json, requestedSessionId, callSignal)
    },

    reportFromOutcome: async (
      input: ContinuityProbeReportFromOutcomeInput
    ): Promise<ContinuityProbeReportResult> => {
      assertNotDisposed()
      if (!isPlainObject(input)) {
        throw new ContinuityProbeReportError(
          'invalid_request',
          null,
          'invalid_shape'
        )
      }
      if (
        Object.keys(input).some(
          (key) => !ALLOWED_FROM_OUTCOME_INPUT_KEYS.has(key)
        )
      ) {
        throw new ContinuityProbeReportError(
          'invalid_request',
          null,
          'unexpected_fields'
        )
      }
      if (!isContinuityProbeCanonicalId16(input.sessionId)) {
        throw new ContinuityProbeReportError('invalid_session')
      }
      if (input.signal !== undefined && !isAbortSignal(input.signal)) {
        throw new ContinuityProbeReportError('invalid_request')
      }
      const evidence = buildContinuityProbeReportEvidence({
        migrationVersion: input.migrationVersion,
        attemptId: input.attemptId,
        challenge: input.challenge,
        probeObjectToken: input.probeObjectToken,
        outcome: input.outcome,
      })
      const encoded = encodeContinuityProbeReportRequestJson(evidence)
      if (!encoded.ok) {
        throw new ContinuityProbeReportError(
          'invalid_request',
          null,
          encoded.reason
        )
      }
      return sendReport(evidence, encoded.json, input.sessionId, input.signal)
    },

    dispose: (): void => {
      if (disposed) return
      disposed = true
      disposeController.abort()
    },

    get isDisposed(): boolean {
      return isClientDisposed()
    },
  }
}
