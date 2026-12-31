import {
  CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES,
  CONTINUITY_RECOVERY_HANDOFF_LIMITS,
  CONTINUITY_RECOVERY_MIGRATION_VERSION,
  continuityRecoveryHandoffPath,
  encodeContinuityRecoveryHandoffRequestJson,
  encodeContinuityRecoveryStartVerificationRequestJson,
  isContinuityRecoveryAccountId,
  isContinuityRecoveryAttemptId,
  isContinuityRecoveryChallenge,
  isContinuityRecoveryDeadlineAt,
  isContinuityRecoveryKeyEpoch,
  isContinuityRecoveryKeyGeneration,
  isContinuityRecoveryProbeObjectToken,
  isContinuityRecoverySessionId,
  matchesContinuityRecoveryCrosscheck,
  parseContinuityRecoveryHandoffResponseJson,
  parseContinuityRecoveryStartVerificationResponseJson,
  type ContinuityRecoveryAttemptBinding,
  type ContinuityRecoveryHandoffCodecFailureReason,
  type ContinuityRecoveryHandoffOperation,
  type ContinuityRecoveryHandoffRequestInput,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
  type ContinuityRecoveryStartVerificationRequestInput,
  type ContinuityRecoveryStartVerificationWireRequest,
  type ContinuityRecoveryStartVerificationWireResponse,
} from '@shared/continuity/recoveryHandoff'
import { fromUtf8, utf8 } from '@/lib/bytes'
import { HttpError, request, retryAfterMs } from '@/lib/http/request'
import { ACCOUNT_TIMEOUT_MS } from '@/lib/serverAccount/client'
import type {
  ActiveProbeIdentity,
  ResolvedProbeBearerSession,
} from '@/lib/serverAccount/continuity/httpProbePort'
import {
  awaitWithAbortSignal,
  createAbortError,
} from '@/lib/serverAccount/continuity/probeAbort'
import {
  awaitProbeResponse,
  cancelProbeBody,
  readProbeResponseBytes,
} from '@/lib/serverAccount/continuity/probeResponse'
import {
  AccountSessionError,
  toAccountSessionError,
} from '@/lib/serverAccount/session'

const BEARER_HEADER_PATTERN = /^Bearer [!-~]{1,4096}$/
const MAX_ALLOWED_RETRIES = 2
const DEFAULT_IDEMPOTENT_RETRIES = 1

const ALLOWED_HANDOFF_INPUT_KEYS = new Set([
  'accountId',
  'migrationVersion',
  'sessionId',
  'source',
  'destination',
  'deviceMode',
  'targetKeyEpoch',
  'targetKeyGeneration',
  'signal',
])

const ALLOWED_START_INPUT_KEYS = new Set([
  ...ALLOWED_HANDOFF_INPUT_KEYS,
  'durableCheckpointCommitted',
])

const ALLOWED_BINDING_KEYS = new Set([
  'attemptId',
  'challenge',
  'probeObjectToken',
])

const ALLOWED_CURRENT_ATTEMPT_KEYS = new Set([
  'migrationVersion',
  'source',
  'destination',
  'deadlineAt',
])

const SAFE_RECOVERY_HANDOFF_ERRORS = new Set<string>([
  ...CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES,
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
  'attempt_timed_out',
])

export type ContinuityRecoveryHandoffErrorCode =
  | 'invalid_config'
  | 'invalid_request'
  | 'checkpoint_not_committed'
  | 'invalid_session'
  | 'session_unavailable'
  | 'session_mismatch'
  | 'session_expired'
  | 'identity_mismatch'
  | 'protocol_mismatch'
  | 'epoch_mismatch'
  | 'attempt_mismatch'
  | 'attempt_expired'
  | 'binding_mismatch'
  | 'client_disposed'
  | 'redirect_rejected'
  | 'unexpected_status'
  | 'unexpected_content_type'
  | 'response_too_large'
  | 'malformed_response'
  | 'invalid_response'
  | 'unknown_commit'

export type ContinuityRecoveryHandoffErrorReason =
  | ContinuityRecoveryHandoffCodecFailureReason
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'server_error'

const ERROR_MESSAGES: Record<ContinuityRecoveryHandoffErrorCode, string> = {
  invalid_config:
    'Invalid continuity recovery handoff HTTP client configuration',
  invalid_request: 'Invalid continuity recovery handoff wire request',
  checkpoint_not_committed:
    'Continuity recovery start-verification requires a committed durable checkpoint',
  invalid_session: 'Invalid continuity recovery handoff session identifier',
  session_unavailable:
    'Continuity recovery handoff session bearer is unavailable',
  session_mismatch:
    'Live or resolved bearer session does not match recovery handoff session',
  session_expired: 'Continuity recovery handoff session has expired',
  identity_mismatch:
    'Active account identity does not match expected recovery handoff identity',
  protocol_mismatch:
    'Continuity recovery handoff requires active protocol version 2',
  epoch_mismatch:
    'Active key epoch does not match expected recovery handoff key epoch',
  attempt_mismatch:
    'Continuity recovery handoff does not match current active attempt',
  attempt_expired: 'Continuity recovery handoff attempt has expired',
  binding_mismatch:
    'Continuity recovery handoff binding does not match active attempt or request',
  client_disposed: 'Continuity recovery handoff client has been disposed',
  redirect_rejected: 'Continuity recovery handoff refused HTTP redirect',
  unexpected_status:
    'Continuity recovery handoff requires HTTP 200 JSON response',
  unexpected_content_type:
    'Continuity recovery handoff requires application/json response',
  response_too_large:
    'Continuity recovery handoff response exceeded transport size limit',
  malformed_response:
    'Continuity recovery handoff returned malformed JSON response',
  invalid_response:
    'Continuity recovery handoff response violated wire contract',
  unknown_commit:
    'Continuity recovery start-verification commit outcome is unknown after dispatch',
}

export class ContinuityRecoveryHandoffError extends Error {
  constructor(
    readonly code: ContinuityRecoveryHandoffErrorCode,
    readonly status: number | null = null,
    readonly reason?: ContinuityRecoveryHandoffErrorReason,
    readonly commitUnknown = false
  ) {
    super(ERROR_MESSAGES[code])
    this.name = 'ContinuityRecoveryHandoffError'
  }
}

class HandoffTransportFailure extends HttpError {
  constructor(
    readonly clientCode: ContinuityRecoveryHandoffErrorCode,
    status: number | null,
    readonly clientReason?: ContinuityRecoveryHandoffErrorReason
  ) {
    super('client', status, clientCode, null, ERROR_MESSAGES[clientCode])
    this.name = 'HandoffTransportFailure'
  }
}

class NonRetryableDisabledError extends HttpError {
  constructor(retryAfter: number | null) {
    super('client', 503, 'disabled', retryAfter)
    this.name = 'NonRetryableDisabledError'
  }
}

class LocalUpgradePause extends AccountSessionError {
  constructor(readonly commitUnknown: boolean) {
    super('upgrade', { status: 426, serverCode: 'upgrade_required' })
  }
}

export type ActiveRecoveryHandoffIdentity = ActiveProbeIdentity & {
  sessionId: string
  expiresAt?: number
}

export type ResolvedRecoveryHandoffBearerSession =
  ResolvedProbeBearerSession & {
    expiresAt?: number
  }

export type ActiveRecoveryHandoffAttempt = {
  migrationVersion: typeof CONTINUITY_RECOVERY_MIGRATION_VERSION
  source: ContinuityRecoveryAttemptBinding
  destination: ContinuityRecoveryAttemptBinding
  deadlineAt?: number
}

export type ResolveRecoveryHandoffSessionBearer = (input: {
  sessionId: string
  operation: ContinuityRecoveryHandoffOperation
}) => Promise<ResolvedRecoveryHandoffBearerSession | null>

export type CreateHttpRecoveryHandoffClientOptions = {
  baseUrl: string
  expectedAccountId: string
  expectedSessionId?: string
  expectedKeyEpoch: number
  expectedKeyGeneration: number
  expectedProtocolVersion?: typeof CONTINUITY_RECOVERY_MIGRATION_VERSION
  resolveSessionBearer: ResolveRecoveryHandoffSessionBearer
  getActiveIdentity: () => ActiveRecoveryHandoffIdentity | null
  getCurrentAttempt: () => ActiveRecoveryHandoffAttempt | null
  isDurableCheckpointCommitted?: (
    request: Readonly<ContinuityRecoveryStartVerificationWireRequest>
  ) => boolean
  now?: () => number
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

export type ContinuityRecoveryHandoffCallInput =
  ContinuityRecoveryHandoffRequestInput & {
    signal?: AbortSignal
  }

export type ContinuityRecoveryStartVerificationCallInput =
  ContinuityRecoveryStartVerificationRequestInput & {
    durableCheckpointCommitted: true
    signal?: AbortSignal
  }

export type ContinuityRecoveryHandoffClient = {
  authorizeRecoveryBaselineHandoff: (
    input: ContinuityRecoveryHandoffCallInput
  ) => Promise<ContinuityRecoveryHandoffWireResponse>
  startRecoveryVerification: (
    input: ContinuityRecoveryStartVerificationCallInput
  ) => Promise<ContinuityRecoveryStartVerificationWireResponse>
  dispose: () => void
  readonly isDisposed: boolean
}

function fail(
  code: ContinuityRecoveryHandoffErrorCode,
  commitUnknown = false,
  status: number | null = null,
  reason?: ContinuityRecoveryHandoffErrorReason
): never {
  throw new ContinuityRecoveryHandoffError(code, status, reason, commitUnknown)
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
    fail('invalid_config')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    fail('invalid_config')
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
    fail('invalid_config')
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

function isJsonContentType(header: string | null): boolean {
  return (
    typeof header === 'string' &&
    header.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
  )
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

function snapshotBinding(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObject(raw)) return null
  const keys = Object.keys(raw)
  if (
    keys.length !== ALLOWED_BINDING_KEYS.size ||
    keys.some((key) => !ALLOWED_BINDING_KEYS.has(key))
  ) {
    return null
  }
  return {
    attemptId: raw.attemptId,
    challenge: raw.challenge,
    probeObjectToken: raw.probeObjectToken,
  }
}

function freezeWireRequest(
  wire: ContinuityRecoveryHandoffWireRequest
): Readonly<ContinuityRecoveryHandoffWireRequest> {
  return Object.freeze({
    ...wire,
    source: Object.freeze({ ...wire.source }),
    destination: Object.freeze({ ...wire.destination }),
  })
}

function freezeWireResponse<T extends ContinuityRecoveryHandoffWireResponse>(
  response: T
): T {
  if (!response.authorized) {
    return Object.freeze({ authorized: false, code: response.code }) as T
  }
  const skippedAttemptIds = [...response.skippedAttemptIds]
  Object.freeze(skippedAttemptIds)
  return Object.freeze({
    ...response,
    source: Object.freeze({ ...response.source }),
    destination: Object.freeze({ ...response.destination }),
    skippedAttemptIds,
  }) as T
}

function mapCodecFailureToError(
  reason: ContinuityRecoveryHandoffCodecFailureReason,
  commitUnknown: boolean
): ContinuityRecoveryHandoffError {
  if (reason === 'payload_too_large') {
    return new ContinuityRecoveryHandoffError(
      'response_too_large',
      200,
      reason,
      commitUnknown
    )
  }
  if (
    reason === 'invalid_json' ||
    reason === 'duplicate_json_key' ||
    reason === 'noncanonical_encoding'
  ) {
    return new ContinuityRecoveryHandoffError(
      'malformed_response',
      200,
      reason,
      commitUnknown
    )
  }
  if (reason === 'attempt_expired' || reason === 'binding_mismatch') {
    return new ContinuityRecoveryHandoffError(
      reason,
      200,
      reason,
      commitUnknown
    )
  }
  return new ContinuityRecoveryHandoffError(
    'invalid_response',
    200,
    reason,
    commitUnknown
  )
}

function lostAckReasonForHttpError(
  error: HttpError
): ContinuityRecoveryHandoffErrorReason {
  if (error.kind === 'timeout') return 'timeout'
  if (error.kind === 'cancelled') return 'cancelled'
  if (error.kind === 'server') return 'server_error'
  return 'network'
}

export function createHttpContinuityRecoveryHandoffClient(
  config: CreateHttpRecoveryHandoffClientOptions
): ContinuityRecoveryHandoffClient {
  if (!isPlainObject(config)) fail('invalid_config')
  const options = { ...config }
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const expectedProtocolVersion =
    options.expectedProtocolVersion ?? CONTINUITY_RECOVERY_MIGRATION_VERSION
  const timeoutMs = options.timeoutMs ?? ACCOUNT_TIMEOUT_MS
  const maxRetries = options.maxRetries ?? DEFAULT_IDEMPOTENT_RETRIES

  if (
    !isContinuityRecoveryAccountId(options.expectedAccountId) ||
    (options.expectedSessionId !== undefined &&
      !isContinuityRecoverySessionId(options.expectedSessionId)) ||
    !isContinuityRecoveryKeyEpoch(options.expectedKeyEpoch) ||
    !isContinuityRecoveryKeyGeneration(options.expectedKeyGeneration) ||
    expectedProtocolVersion !== CONTINUITY_RECOVERY_MIGRATION_VERSION ||
    typeof options.resolveSessionBearer !== 'function' ||
    typeof options.getActiveIdentity !== 'function' ||
    typeof options.getCurrentAttempt !== 'function' ||
    (options.signal !== undefined && !isAbortSignal(options.signal)) ||
    !isPositiveSafeInt(timeoutMs) ||
    timeoutMs > ACCOUNT_TIMEOUT_MS ||
    !isNonNegativeSafeInt(maxRetries) ||
    maxRetries > MAX_ALLOWED_RETRIES ||
    (options.retryBaseDelayMs !== undefined &&
      (!isNonNegativeSafeInt(options.retryBaseDelayMs) ||
        options.retryBaseDelayMs > ACCOUNT_TIMEOUT_MS)) ||
    (options.retryMaxDelayMs !== undefined &&
      (!isNonNegativeSafeInt(options.retryMaxDelayMs) ||
        options.retryMaxDelayMs > ACCOUNT_TIMEOUT_MS))
  ) {
    fail('invalid_config')
  }

  for (const optionalFn of [
    options.isDurableCheckpointCommitted,
    options.now,
    options.isDisposed,
    options.onUpgradeRequired,
    options.paused,
    options.fetchImpl,
  ]) {
    if (optionalFn !== undefined && typeof optionalFn !== 'function') {
      fail('invalid_config')
    }
  }

  const baseFetch: typeof fetch = options.fetchImpl ?? fetch
  const readClock = options.now ?? Date.now
  const disposeController = new AbortController()
  let disposed = false

  function isClientDisposed(): boolean {
    if (disposed) return true
    if (!options.isDisposed) return false
    try {
      return options.isDisposed() === true
    } catch {
      return true
    }
  }

  function assertNotDisposed(commitUnknown = false): void {
    if (isClientDisposed()) fail('client_disposed', commitUnknown)
  }

  function readNow(commitUnknown = false): number {
    let value: unknown
    try {
      value = readClock()
    } catch {
      fail('invalid_config', commitUnknown)
    }
    if (!isContinuityRecoveryDeadlineAt(value)) {
      fail('invalid_config', commitUnknown)
    }
    return value
  }

  function refuseIfPaused(commitUnknown: boolean): void {
    let paused: boolean | undefined
    try {
      paused = options.paused?.()
    } catch {
      fail('invalid_config', commitUnknown)
    }
    if (paused) throw new LocalUpgradePause(commitUnknown)
  }

  function assertIdentityMatches(
    identity: unknown,
    bound: Readonly<ContinuityRecoveryHandoffWireRequest>,
    now: number,
    requireAccepted: boolean,
    commitUnknown = false
  ): { expiresAt: number | undefined } {
    if (!isPlainObject(identity)) fail('identity_mismatch', commitUnknown)
    let snap: {
      accountId: unknown
      sessionId: unknown
      protocolVersion: unknown
      keyEpoch: unknown
      keyGeneration: unknown
      sessionAccepted: unknown
      expiresAt: unknown
    }
    try {
      snap = {
        accountId: identity.accountId,
        sessionId: identity.sessionId,
        protocolVersion: identity.protocolVersion,
        keyEpoch: identity.keyEpoch,
        keyGeneration: identity.keyGeneration,
        sessionAccepted: identity.sessionAccepted,
        expiresAt: hasOwn(identity, 'expiresAt')
          ? identity.expiresAt
          : undefined,
      }
    } catch {
      fail('identity_mismatch', commitUnknown)
    }

    if (
      !isContinuityRecoveryAccountId(snap.accountId) ||
      snap.accountId !== options.expectedAccountId ||
      snap.accountId !== bound.accountId
    ) {
      fail('identity_mismatch', commitUnknown)
    }
    if (snap.protocolVersion !== expectedProtocolVersion) {
      fail('protocol_mismatch', commitUnknown)
    }
    if (
      !isContinuityRecoveryKeyEpoch(snap.keyEpoch) ||
      snap.keyEpoch !== options.expectedKeyEpoch ||
      snap.keyEpoch !== bound.targetKeyEpoch
    ) {
      fail('epoch_mismatch', commitUnknown)
    }
    if (
      !isContinuityRecoveryKeyGeneration(snap.keyGeneration) ||
      snap.keyGeneration !== options.expectedKeyGeneration ||
      snap.keyGeneration !== bound.targetKeyGeneration
    ) {
      fail('identity_mismatch', commitUnknown)
    }
    if (
      !isContinuityRecoverySessionId(snap.sessionId) ||
      snap.sessionId !== bound.sessionId ||
      (options.expectedSessionId !== undefined &&
        snap.sessionId !== options.expectedSessionId) ||
      !matchesContinuityRecoveryCrosscheck(bound, {
        accountId: snap.accountId,
        sessionId: snap.sessionId,
      })
    ) {
      fail('session_mismatch', commitUnknown)
    }
    if (
      requireAccepted
        ? snap.sessionAccepted !== true
        : snap.sessionAccepted !== undefined && snap.sessionAccepted !== true
    ) {
      fail('session_mismatch', commitUnknown)
    }
    if (snap.expiresAt !== undefined) {
      if (
        !isContinuityRecoveryDeadlineAt(snap.expiresAt) ||
        snap.expiresAt <= now
      ) {
        fail('session_expired', commitUnknown)
      }
    }
    return { expiresAt: snap.expiresAt }
  }

  function verifyActiveIdentity(
    bound: Readonly<ContinuityRecoveryHandoffWireRequest>,
    now: number,
    commitUnknown = false
  ): void {
    assertNotDisposed(commitUnknown)
    refuseIfPaused(commitUnknown)
    let active: unknown
    try {
      active = options.getActiveIdentity()
    } catch {
      fail('identity_mismatch', commitUnknown)
    }
    if (!active) fail('identity_mismatch', commitUnknown)
    assertIdentityMatches(active, bound, now, false, commitUnknown)
  }

  function assertCurrentAttemptMatches(
    bound: Readonly<ContinuityRecoveryHandoffWireRequest>,
    now: number,
    commitUnknown = false
  ): void {
    let current: unknown
    try {
      current = options.getCurrentAttempt()
    } catch {
      fail('attempt_mismatch', commitUnknown)
    }
    if (!isPlainObject(current)) fail('attempt_mismatch', commitUnknown)

    let keys: string[]
    let migrationVersion: unknown
    let source: Record<string, unknown> | null
    let destination: Record<string, unknown> | null
    let deadlineAt: unknown
    try {
      keys = Object.keys(current)
      migrationVersion = current.migrationVersion
      source = snapshotBinding(current.source)
      destination = snapshotBinding(current.destination)
      deadlineAt = hasOwn(current, 'deadlineAt')
        ? current.deadlineAt
        : undefined
    } catch {
      fail('binding_mismatch', commitUnknown)
    }

    if (
      keys.some((key) => !ALLOWED_CURRENT_ATTEMPT_KEYS.has(key)) ||
      !hasOwn(current, 'migrationVersion') ||
      !hasOwn(current, 'source') ||
      !hasOwn(current, 'destination') ||
      migrationVersion !== CONTINUITY_RECOVERY_MIGRATION_VERSION ||
      !source ||
      !destination
    ) {
      fail('binding_mismatch', commitUnknown)
    }
    if (
      !isContinuityRecoveryAttemptId(source.attemptId) ||
      source.attemptId !== bound.source.attemptId ||
      !isContinuityRecoveryAttemptId(destination.attemptId) ||
      destination.attemptId !== bound.destination.attemptId
    ) {
      fail('attempt_mismatch', commitUnknown)
    }
    if (
      !isContinuityRecoveryChallenge(source.challenge) ||
      source.challenge !== bound.source.challenge ||
      !isContinuityRecoveryProbeObjectToken(source.probeObjectToken) ||
      source.probeObjectToken !== bound.source.probeObjectToken ||
      !isContinuityRecoveryChallenge(destination.challenge) ||
      destination.challenge !== bound.destination.challenge ||
      !isContinuityRecoveryProbeObjectToken(destination.probeObjectToken) ||
      destination.probeObjectToken !== bound.destination.probeObjectToken ||
      source.attemptId === destination.attemptId ||
      source.challenge === destination.challenge ||
      source.probeObjectToken === destination.probeObjectToken
    ) {
      fail('binding_mismatch', commitUnknown)
    }
    if (
      deadlineAt !== undefined &&
      (!isContinuityRecoveryDeadlineAt(deadlineAt) || deadlineAt <= now)
    ) {
      fail('attempt_expired', commitUnknown)
    }
  }

  function assertDurableCheckpointCommitted(
    bound: Readonly<ContinuityRecoveryStartVerificationWireRequest>,
    explicitFlag: boolean,
    commitUnknown = false
  ): void {
    if (explicitFlag !== true) fail('checkpoint_not_committed', commitUnknown)
    if (options.isDurableCheckpointCommitted) {
      let committed = false
      try {
        committed = options.isDurableCheckpointCommitted(bound) === true
      } catch {
        committed = false
      }
      if (!committed) fail('checkpoint_not_committed', commitUnknown)
    }
  }

  function verifyDispatchState(
    bound: Readonly<ContinuityRecoveryHandoffWireRequest>,
    operation: ContinuityRecoveryHandoffOperation,
    durableCheckpointCommitted: boolean,
    attemptSignal?: AbortSignal
  ): number {
    assertNotDisposed()
    if (attemptSignal?.aborted) throw createAbortError()
    const now = readNow()
    if (operation === 'start_verification') {
      assertDurableCheckpointCommitted(bound, durableCheckpointCommitted)
    }
    assertCurrentAttemptMatches(bound, now)
    verifyActiveIdentity(bound, now)
    assertNotDisposed()
    if (attemptSignal?.aborted) throw createAbortError()
    return now
  }

  async function resolveAndVerifyBearer(
    bound: Readonly<ContinuityRecoveryHandoffWireRequest>,
    operation: ContinuityRecoveryHandoffOperation,
    durableCheckpointCommitted: boolean,
    attemptSignal?: AbortSignal
  ): Promise<{ authorization: string; expiresAt: number | undefined }> {
    verifyDispatchState(
      bound,
      operation,
      durableCheckpointCommitted,
      attemptSignal
    )
    const pending = Promise.resolve(
      options.resolveSessionBearer({ sessionId: bound.sessionId, operation })
    )
    const resolved = await awaitWithAbortSignal(pending, attemptSignal)
    assertNotDisposed()
    if (attemptSignal?.aborted) throw createAbortError()
    const now = readNow()
    if (operation === 'start_verification') {
      assertDurableCheckpointCommitted(bound, durableCheckpointCommitted)
    }
    assertCurrentAttemptMatches(bound, now)
    if (!resolved || !isPlainObject(resolved)) fail('session_unavailable')
    const { expiresAt } = assertIdentityMatches(resolved, bound, now, true)
    let authorization: unknown
    try {
      authorization = resolved.authorization
    } catch {
      fail('session_unavailable')
    }
    if (
      typeof authorization !== 'string' ||
      !BEARER_HEADER_PATTERN.test(authorization)
    ) {
      fail('session_unavailable')
    }
    verifyDispatchState(
      bound,
      operation,
      durableCheckpointCommitted,
      attemptSignal
    )
    return { authorization, expiresAt }
  }

  function snapshotAndEncodeCall(
    operation: ContinuityRecoveryHandoffOperation,
    rawInput: unknown
  ) {
    assertNotDisposed()
    if (!isPlainObject(rawInput)) {
      fail('invalid_request', false, null, 'invalid_shape')
    }
    const allowedKeys =
      operation === 'start_verification'
        ? ALLOWED_START_INPUT_KEYS
        : ALLOWED_HANDOFF_INPUT_KEYS
    let keys: string[]
    let wireCandidate: Record<string, unknown>
    let rawSignal: unknown
    let rawCommitted: unknown
    try {
      keys = Object.keys(rawInput)
      wireCandidate = {
        accountId: rawInput.accountId,
        migrationVersion: rawInput.migrationVersion,
        sessionId: rawInput.sessionId,
        source: snapshotBinding(rawInput.source),
        destination: snapshotBinding(rawInput.destination),
        deviceMode: rawInput.deviceMode,
        targetKeyEpoch: rawInput.targetKeyEpoch,
        targetKeyGeneration: rawInput.targetKeyGeneration,
      }
      rawSignal = hasOwn(rawInput, 'signal') ? rawInput.signal : undefined
      rawCommitted = hasOwn(rawInput, 'durableCheckpointCommitted')
        ? rawInput.durableCheckpointCommitted
        : undefined
    } catch {
      fail('invalid_request', false, null, 'invalid_shape')
    }
    if (keys.some((key) => !allowedKeys.has(key))) {
      fail('invalid_request', false, null, 'unexpected_fields')
    }
    if (rawSignal !== undefined && !isAbortSignal(rawSignal)) {
      fail('invalid_request')
    }
    const encoded =
      operation === 'start_verification'
        ? encodeContinuityRecoveryStartVerificationRequestJson(
            wireCandidate as ContinuityRecoveryStartVerificationRequestInput
          )
        : encodeContinuityRecoveryHandoffRequestJson(
            wireCandidate as ContinuityRecoveryHandoffRequestInput
          )
    if (!encoded.ok) {
      fail(
        encoded.reason === 'invalid_session_id'
          ? 'invalid_session'
          : 'invalid_request',
        false,
        null,
        encoded.reason
      )
    }
    if (
      utf8(encoded.json).byteLength >
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
    ) {
      fail('invalid_request', false, null, 'payload_too_large')
    }
    const durableCheckpointCommitted =
      operation === 'start_verification' ? rawCommitted === true : false
    const bound = freezeWireRequest(encoded.request)
    if (operation === 'start_verification') {
      assertDurableCheckpointCommitted(bound, durableCheckpointCommitted)
    }
    if (bound.accountId !== options.expectedAccountId) fail('identity_mismatch')
    if (
      options.expectedSessionId !== undefined &&
      bound.sessionId !== options.expectedSessionId
    ) {
      fail('session_mismatch')
    }
    if (bound.targetKeyEpoch !== options.expectedKeyEpoch)
      fail('epoch_mismatch')
    if (bound.targetKeyGeneration !== options.expectedKeyGeneration) {
      fail('identity_mismatch')
    }
    return {
      bound,
      bodyText: encoded.json,
      durableCheckpointCommitted,
      callSignal: rawSignal,
    }
  }

  async function sendOperation<
    TResponse extends ContinuityRecoveryHandoffWireResponse,
  >(
    operation: ContinuityRecoveryHandoffOperation,
    bound: Readonly<ContinuityRecoveryHandoffWireRequest>,
    bodyText: string,
    durableCheckpointCommitted: boolean,
    callSignal: AbortSignal | undefined
  ): Promise<TResponse> {
    const isStartVerification = operation === 'start_verification'
    const url = `${baseUrl}${continuityRecoveryHandoffPath(operation)}`
    const combinedController = new AbortController()
    const forwardAbort = () => combinedController.abort()
    const sourceSignals: AbortSignal[] = [disposeController.signal]
    if (options.signal) sourceSignals.push(options.signal)
    if (callSignal) sourceSignals.push(callSignal)
    const attachedSignals: AbortSignal[] = []
    if (sourceSignals.some((sig) => sig.aborted)) {
      combinedController.abort()
    } else {
      for (const sig of sourceSignals) {
        sig.addEventListener('abort', forwardAbort, { once: true })
        attachedSignals.push(sig)
      }
    }

    let dispatchStarted = false
    let resolvedBearerExpiresAt: number | undefined

    try {
      verifyDispatchState(
        bound,
        operation,
        durableCheckpointCommitted,
        combinedController.signal
      )
    } catch (error) {
      for (const sig of attachedSignals) {
        sig.removeEventListener('abort', forwardAbort)
      }
      if (isClientDisposed()) fail('client_disposed')
      if (combinedController.signal.aborted) throw new HttpError('cancelled')
      throw error
    }

    const hardenedFetch: typeof fetch = async (input, init) => {
      const attemptSignal = init?.signal ?? undefined
      let currentAuthorization: string
      try {
        const resolved = await resolveAndVerifyBearer(
          bound,
          operation,
          durableCheckpointCommitted,
          attemptSignal
        )
        currentAuthorization = resolved.authorization
        resolvedBearerExpiresAt = resolved.expiresAt
        verifyDispatchState(
          bound,
          operation,
          durableCheckpointCommitted,
          attemptSignal
        )
      } catch (error) {
        if (isClientDisposed()) {
          throw new HandoffTransportFailure('client_disposed', null)
        }
        if (attemptSignal?.aborted) throw createAbortError()
        if (error instanceof ContinuityRecoveryHandoffError) {
          throw new HandoffTransportFailure(
            error.code,
            error.status,
            error.reason
          )
        }
        if (error instanceof HttpError) throw error
        const failure = toAccountSessionError(error)
        if (failure.failure === 'upgrade') throw failure
        throw new HandoffTransportFailure('session_unavailable', null)
      }
      if (isClientDisposed()) {
        throw new HandoffTransportFailure('client_disposed', null)
      }
      if (attemptSignal?.aborted) throw createAbortError()

      dispatchStarted = true
      let response: Response
      try {
        response = await awaitProbeResponse(
          baseFetch(input, {
            ...init,
            headers: {
              ...(init?.headers as Record<string, string> | undefined),
              authorization: currentAuthorization,
            },
            redirect: 'error',
            cache: 'no-store',
            credentials: 'omit',
          }),
          attemptSignal
        )
      } catch (error) {
        if (isClientDisposed()) {
          throw new HandoffTransportFailure('client_disposed', null)
        }
        if (isRedirectError(error)) {
          throw new HandoffTransportFailure('redirect_rejected', null)
        }
        throw error
      }

      if (isClientDisposed()) {
        cancelProbeBody(response)
        throw new HandoffTransportFailure('client_disposed', null)
      }
      if (
        response.redirected ||
        (response.url && response.url !== url) ||
        response.type === 'opaqueredirect' ||
        isRedirectStatus(response.status)
      ) {
        cancelProbeBody(response)
        throw new HandoffTransportFailure(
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
        cancelProbeBody(response)
        throw new HandoffTransportFailure('unexpected_status', response.status)
      }
      if (
        response.status === 200 &&
        !isJsonContentType(response.headers.get('content-type'))
      ) {
        cancelProbeBody(response)
        throw new HandoffTransportFailure('unexpected_content_type', 200)
      }

      let body: Uint8Array | null
      try {
        body = await readProbeResponseBytes(
          response,
          CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes,
          attemptSignal,
          isClientDisposed
        )
      } catch (error) {
        if (isClientDisposed()) {
          throw new HandoffTransportFailure('client_disposed', null)
        }
        throw error
      }
      if (isClientDisposed()) {
        throw new HandoffTransportFailure('client_disposed', null)
      }
      if (attemptSignal?.aborted) throw createAbortError()
      if (body === null && response.status === 200) {
        throw new HandoffTransportFailure(
          'response_too_large',
          response.status,
          'payload_too_large'
        )
      }
      const bytes = body ?? new Uint8Array(0)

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

    const idempotent = !isStartVerification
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
        idempotent,
        retry:
          idempotent && maxRetries > 0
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
        fail(
          'unexpected_status',
          isStartVerification && dispatchStarted,
          response.status
        )
      }
      responseText = response.data
    } catch (error) {
      const commitUnknown = isStartVerification && dispatchStarted
      if (isClientDisposed()) fail('client_disposed', commitUnknown)
      if (error instanceof HandoffTransportFailure) {
        fail(error.clientCode, commitUnknown, error.status, error.clientReason)
      }
      if (error instanceof NonRetryableDisabledError) {
        throw new HttpError('server', 503, 'disabled', error.retryAfterMs)
      }
      if (error instanceof LocalUpgradePause) throw error
      if (error instanceof ContinuityRecoveryHandoffError) throw error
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
        if (
          commitUnknown &&
          (error.kind === 'offline' ||
            error.kind === 'timeout' ||
            error.kind === 'cancelled' ||
            error.kind === 'server')
        ) {
          fail(
            'unknown_commit',
            true,
            error.status,
            lostAckReasonForHttpError(error)
          )
        }
        const code = error.serverCode
        throw new HttpError(
          error.kind,
          error.status,
          code && SAFE_RECOVERY_HANDOFF_ERRORS.has(code) ? code : null,
          error.retryAfterMs
        )
      }
      if (commitUnknown) fail('unknown_commit', true, null, 'network')
      fail('invalid_response')
    } finally {
      for (const sig of attachedSignals) {
        sig.removeEventListener('abort', forwardAbort)
      }
    }

    const commitUnknown = isStartVerification && dispatchStarted
    assertNotDisposed(commitUnknown)
    if (combinedController.signal.aborted) {
      if (commitUnknown) fail('unknown_commit', true, null, 'cancelled')
      throw new HttpError('cancelled')
    }
    const postNow = readNow(commitUnknown)
    if (
      resolvedBearerExpiresAt !== undefined &&
      resolvedBearerExpiresAt <= postNow
    ) {
      fail('session_expired', commitUnknown)
    }
    if (isStartVerification) {
      assertDurableCheckpointCommitted(
        bound,
        durableCheckpointCommitted,
        commitUnknown
      )
    }
    assertCurrentAttemptMatches(bound, postNow, commitUnknown)
    verifyActiveIdentity(bound, postNow, commitUnknown)

    if (typeof responseText !== 'string' || responseText.length === 0) {
      fail('malformed_response', commitUnknown, 200, 'invalid_json')
    }

    const parsed = isStartVerification
      ? parseContinuityRecoveryStartVerificationResponseJson(
          responseText,
          bound,
          { now: postNow }
        )
      : parseContinuityRecoveryHandoffResponseJson(responseText, bound, {
          now: postNow,
        })
    if (!parsed.ok) {
      throw mapCodecFailureToError(parsed.reason, commitUnknown)
    }

    return freezeWireResponse(parsed.response as TResponse)
  }

  return {
    authorizeRecoveryBaselineHandoff: async (
      input: ContinuityRecoveryHandoffCallInput
    ): Promise<ContinuityRecoveryHandoffWireResponse> => {
      const prepared = snapshotAndEncodeCall('handoff', input)
      return sendOperation<ContinuityRecoveryHandoffWireResponse>(
        'handoff',
        prepared.bound,
        prepared.bodyText,
        false,
        prepared.callSignal
      )
    },

    startRecoveryVerification: async (
      input: ContinuityRecoveryStartVerificationCallInput
    ): Promise<ContinuityRecoveryStartVerificationWireResponse> => {
      const prepared = snapshotAndEncodeCall('start_verification', input)
      return sendOperation<ContinuityRecoveryStartVerificationWireResponse>(
        'start_verification',
        prepared.bound,
        prepared.bodyText,
        prepared.durableCheckpointCommitted,
        prepared.callSignal
      )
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
