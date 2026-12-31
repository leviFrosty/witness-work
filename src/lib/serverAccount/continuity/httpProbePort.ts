import {
  CONTINUITY_PROBE_LIMITS,
  CONTINUITY_PROBE_MIGRATION_VERSION,
  continuityProbePath,
  encodeContinuityProbeDeleteRequest,
  encodeContinuityProbeGetRequest,
  encodeContinuityProbePutRequest,
  isContinuityProbeCanonicalId16,
  parseContinuityProbeDeleteResponse,
  parseContinuityProbeGetResponse,
  parseContinuityProbePutResponse,
  type ContinuityProbeCodecFailureReason,
  type ContinuityProbeOperation,
} from '@shared/continuity/probe'
import { concatBytes, fromUtf8, utf8 } from '@/lib/bytes'
import { HttpError, request } from '@/lib/http/request'
import { ACCOUNT_TIMEOUT_MS } from '@/lib/serverAccount/client'
import { makeProbeHandle } from '@/lib/serverAccount/continuity/probe'
import type {
  ContinuityProbePort,
  ContinuityProbePutResult,
  ContinuityProbeRecord,
  ContinuityProbeSessionContext,
} from '@/lib/serverAccount/continuity/types'
import {
  AccountSessionError,
  toAccountSessionError,
} from '@/lib/serverAccount/session'

const BEARER_HEADER_PATTERN = /^Bearer [!-~]{1,4096}$/
const CONTENT_LENGTH_PATTERN = /^\d{1,12}$/
const MAX_ALLOWED_RETRIES = 2
const DEFAULT_IDEMPOTENT_RETRIES = 1
const ALLOWED_PUT_METADATA_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'sessionId',
])
const ALLOWED_CONTEXT_KEYS = new Set([
  'migrationVersion',
  'attemptId',
  'challenge',
  'probeObjectToken',
  'sessionId',
  'objectGeneration',
])

export type ContinuityProbeClientErrorCode =
  | 'invalid_config'
  | 'invalid_handle'
  | 'handle_mismatch'
  | 'invalid_request'
  | 'invalid_session'
  | 'session_unavailable'
  | 'session_mismatch'
  | 'identity_mismatch'
  | 'protocol_mismatch'
  | 'epoch_mismatch'
  | 'redirect_rejected'
  | 'unexpected_status'
  | 'unexpected_content_type'
  | 'response_too_large'
  | 'malformed_response'
  | 'invalid_response'
  | 'unexpected_present'

const ERROR_MESSAGES: Record<ContinuityProbeClientErrorCode, string> = {
  invalid_config: 'Invalid continuity probe HTTP client configuration',
  invalid_handle: 'Invalid continuity probe handle',
  handle_mismatch: 'Continuity probe handle does not match request binding',
  invalid_request: 'Invalid continuity probe wire request',
  invalid_session: 'Invalid continuity probe session identifier',
  session_unavailable: 'Continuity probe session bearer is unavailable',
  session_mismatch: 'Resolved bearer session does not match requested session',
  identity_mismatch:
    'Active account identity does not match expected probe identity',
  protocol_mismatch: 'Continuity probe requires active protocol version 2',
  epoch_mismatch: 'Active key epoch does not match expected probe key epoch',
  redirect_rejected: 'Continuity probe refused HTTP redirect',
  unexpected_status: 'Continuity probe requires HTTP 200 JSON response',
  unexpected_content_type:
    'Continuity probe requires application/json response',
  response_too_large: 'Continuity probe response exceeded transport size limit',
  malformed_response: 'Continuity probe returned malformed JSON response',
  invalid_response: 'Continuity probe response violated wire contract',
  unexpected_present:
    'Continuity probe object still present during cleanup check',
}

export class ContinuityProbeClientError extends Error {
  constructor(
    readonly code: ContinuityProbeClientErrorCode,
    readonly status: number | null = null,
    readonly reason?: ContinuityProbeCodecFailureReason
  ) {
    super(ERROR_MESSAGES[code])
    this.name = 'ContinuityProbeClientError'
  }
}

class ProbeTransportFailure extends HttpError {
  constructor(
    readonly clientCode: ContinuityProbeClientErrorCode,
    status: number | null
  ) {
    super('client', status, clientCode, null, ERROR_MESSAGES[clientCode])
    this.name = 'ProbeTransportFailure'
  }
}

export type ActiveProbeIdentity = {
  accountId: string
  keyEpoch: number
  keyGeneration: number
  protocolVersion: number
  sessionAccepted?: boolean
}

export type ResolvedProbeBearerSession = ActiveProbeIdentity & {
  sessionId: string
  sessionAccepted: boolean
  authorization: string
}

export type ResolveProbeSessionBearer = (input: {
  sessionId: string
  operation: ContinuityProbeOperation
}) => Promise<ResolvedProbeBearerSession | null>

export type CreateHttpProbePortOptions = {
  baseUrl: string
  expectedAccountId: string
  expectedKeyEpoch: number
  expectedKeyGeneration: number
  expectedProtocolVersion?: typeof CONTINUITY_PROBE_MIGRATION_VERSION
  resolveSessionBearer: ResolveProbeSessionBearer
  getActiveIdentity: () => ActiveProbeIdentity | null
  onUpgradeRequired?: () => void
  paused?: () => boolean
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
  maxRetries?: number
  retryBaseDelayMs?: number
  retryMaxDelayMs?: number
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.trim() !== raw) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new ContinuityProbeClientError('invalid_config')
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
    throw new ContinuityProbeClientError('invalid_config')
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${cleanPath}`
}

const SAFE_PROBE_ERRORS = new Set([
  'unauthorized',
  'disabled',
  'upgrade_required',
  'rate_limited',
  'suspended',
  'not_found',
  'bad_request',
  'unavailable',
  'internal',
  'stale_attempt',
  'attempt_timed_out',
  'attempt_terminal',
  'probe_conflict',
  'probe_already_deleted',
])

class LocalUpgradePause extends AccountSessionError {}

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
        throw new ProbeTransportFailure('response_too_large', response.status)
      }
      return new Uint8Array(0)
    }
    const declared = Number(trimmed)
    if (!Number.isSafeInteger(declared) || declared > maxBytes) {
      await cancelBody(response)
      if (rejectOnOverflow) {
        throw new ProbeTransportFailure('response_too_large', response.status)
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
            throw new ProbeTransportFailure(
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

  const buffer = new Uint8Array(await response.arrayBuffer())
  if (buffer.byteLength > maxBytes) {
    if (rejectOnOverflow) {
      throw new ProbeTransportFailure('response_too_large', response.status)
    }
    return new Uint8Array(0)
  }
  return buffer
}

export function createHttpContinuityProbePort(
  config: CreateHttpProbePortOptions
): ContinuityProbePort {
  if (!isPlainObject(config)) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  const options = { ...config }
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  if (!isContinuityProbeCanonicalId16(options.expectedAccountId)) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  if (!isNonNegativeSafeInt(options.expectedKeyEpoch)) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  if (!isPositiveSafeInt(options.expectedKeyGeneration)) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  const expectedProtocolVersion =
    options.expectedProtocolVersion ?? CONTINUITY_PROBE_MIGRATION_VERSION
  if (expectedProtocolVersion !== CONTINUITY_PROBE_MIGRATION_VERSION) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  if (typeof options.resolveSessionBearer !== 'function') {
    throw new ContinuityProbeClientError('invalid_config')
  }
  if (typeof options.getActiveIdentity !== 'function') {
    throw new ContinuityProbeClientError('invalid_config')
  }
  const timeoutMs = options.timeoutMs ?? ACCOUNT_TIMEOUT_MS
  if (!isPositiveSafeInt(timeoutMs) || timeoutMs > ACCOUNT_TIMEOUT_MS) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  const maxRetries = options.maxRetries ?? DEFAULT_IDEMPOTENT_RETRIES
  if (!isNonNegativeSafeInt(maxRetries) || maxRetries > MAX_ALLOWED_RETRIES) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  if (
    options.retryBaseDelayMs !== undefined &&
    (!isNonNegativeSafeInt(options.retryBaseDelayMs) ||
      options.retryBaseDelayMs > ACCOUNT_TIMEOUT_MS)
  ) {
    throw new ContinuityProbeClientError('invalid_config')
  }
  if (
    options.retryMaxDelayMs !== undefined &&
    (!isNonNegativeSafeInt(options.retryMaxDelayMs) ||
      options.retryMaxDelayMs > ACCOUNT_TIMEOUT_MS)
  ) {
    throw new ContinuityProbeClientError('invalid_config')
  }

  const baseFetch: typeof fetch = options.fetchImpl ?? fetch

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
      throw new ContinuityProbeClientError('identity_mismatch')
    }
    if (
      !isContinuityProbeCanonicalId16(identity.accountId) ||
      identity.accountId !== options.expectedAccountId
    ) {
      throw new ContinuityProbeClientError('identity_mismatch')
    }
    if (identity.protocolVersion !== expectedProtocolVersion) {
      throw new ContinuityProbeClientError('protocol_mismatch')
    }
    if (
      !isNonNegativeSafeInt(identity.keyEpoch) ||
      identity.keyEpoch !== options.expectedKeyEpoch
    ) {
      throw new ContinuityProbeClientError('epoch_mismatch')
    }
    if (!isPositiveSafeInt(identity.keyGeneration)) {
      throw new ContinuityProbeClientError('identity_mismatch')
    }
    if (identity.keyGeneration !== options.expectedKeyGeneration) {
      throw new ContinuityProbeClientError('identity_mismatch')
    }
    if (
      identity.sessionAccepted !== undefined &&
      identity.sessionAccepted !== true
    ) {
      throw new ContinuityProbeClientError('session_mismatch')
    }
  }

  function verifyActiveIdentity(): void {
    refuseIfPaused()
    const active = options.getActiveIdentity()
    if (!active) {
      throw new ContinuityProbeClientError('identity_mismatch')
    }
    assertIdentityMatches(active)
  }

  async function resolveAndVerifyBearer(
    requestedSessionId: unknown,
    operation: ContinuityProbeOperation
  ): Promise<string> {
    if (!isContinuityProbeCanonicalId16(requestedSessionId)) {
      throw new ContinuityProbeClientError('invalid_session')
    }
    verifyActiveIdentity()
    const resolved = await options.resolveSessionBearer({
      sessionId: requestedSessionId,
      operation,
    })
    if (!resolved || !isPlainObject(resolved)) {
      throw new ContinuityProbeClientError('session_unavailable')
    }
    if (
      !isContinuityProbeCanonicalId16(resolved.sessionId) ||
      resolved.sessionId !== requestedSessionId ||
      resolved.sessionAccepted !== true
    ) {
      throw new ContinuityProbeClientError('session_mismatch')
    }
    assertIdentityMatches(resolved)
    if (
      typeof resolved.authorization !== 'string' ||
      !BEARER_HEADER_PATTERN.test(resolved.authorization)
    ) {
      throw new ContinuityProbeClientError('session_unavailable')
    }
    return resolved.authorization
  }

  function assertLocalHandleMatches(
    handle: unknown,
    attemptId: string,
    probeObjectToken: string
  ): void {
    if (typeof handle !== 'string' || handle.length === 0) {
      throw new ContinuityProbeClientError('invalid_handle')
    }
    if (handle !== makeProbeHandle(attemptId, probeObjectToken)) {
      throw new ContinuityProbeClientError('handle_mismatch')
    }
  }

  async function sendProbeJson(
    operation: ContinuityProbeOperation,
    wireBody: Record<string, unknown>,
    requestedSessionId: unknown
  ): Promise<unknown> {
    const bodyText = JSON.stringify(wireBody)
    if (
      utf8(bodyText).byteLength > CONTINUITY_PROBE_LIMITS.maxRequestJsonBytes
    ) {
      throw new ContinuityProbeClientError('invalid_request')
    }
    const url = `${baseUrl}${continuityProbePath(operation)}`
    const idempotent = operation !== 'put'
    const hardenedFetch: typeof fetch = async (input, init) => {
      let currentAuthorization: string
      try {
        currentAuthorization = await resolveAndVerifyBearer(
          requestedSessionId,
          operation
        )
        verifyActiveIdentity()
      } catch (error) {
        if (error instanceof ContinuityProbeClientError) {
          throw new ProbeTransportFailure(error.code, error.status)
        }
        if (error instanceof HttpError) throw error
        const failure = toAccountSessionError(error)
        if (failure.failure === 'upgrade') throw failure
        throw new ProbeTransportFailure('session_unavailable', null)
      }
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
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
        if (isRedirectError(error)) {
          throw new ProbeTransportFailure('redirect_rejected', null)
        }
        throw error
      }
      if (
        response.redirected ||
        (response.url && response.url !== url) ||
        response.type === 'opaqueredirect' ||
        isRedirectStatus(response.status)
      ) {
        await cancelBody(response)
        throw new ProbeTransportFailure(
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
        throw new ProbeTransportFailure('unexpected_status', response.status)
      }
      if (
        response.status === 200 &&
        !isJsonContentType(response.headers.get('content-type'))
      ) {
        await cancelBody(response)
        throw new ProbeTransportFailure('unexpected_content_type', 200)
      }
      const bytes = await readBoundedBytes(
        response,
        CONTINUITY_PROBE_LIMITS.maxResponseJsonBytes,
        response.status === 200
      )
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
        signal: options.signal,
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
        throw new ContinuityProbeClientError(
          'unexpected_status',
          response.status
        )
      }
      responseText = response.data
    } catch (error) {
      if (error instanceof ProbeTransportFailure) {
        throw new ContinuityProbeClientError(error.clientCode, error.status)
      }
      if (error instanceof LocalUpgradePause) throw error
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
          code && SAFE_PROBE_ERRORS.has(code) ? code : null,
          error.retryAfterMs
        )
      }
      throw new ContinuityProbeClientError('invalid_response')
    }

    if (typeof responseText !== 'string' || responseText.length === 0) {
      throw new ContinuityProbeClientError('malformed_response', 200)
    }
    try {
      return JSON.parse(responseText) as unknown
    } catch {
      throw new ContinuityProbeClientError('malformed_response', 200)
    }
  }

  const probes = new Map<
    string,
    { writer: string; deleter?: string; deleted: boolean }
  >()
  const bindingKey = (request: {
    attemptId: string
    probeObjectToken: string
  }) => request.attemptId + ':' + request.probeObjectToken

  return {
    put: async (
      handle: string,
      blob: Uint8Array,
      metadata
    ): Promise<ContinuityProbePutResult> => {
      if (
        !isPlainObject(metadata) ||
        Object.keys(metadata).some((key) => !ALLOWED_PUT_METADATA_KEYS.has(key))
      ) {
        throw new ContinuityProbeClientError('invalid_request')
      }
      const blobSnapshot =
        blob instanceof Uint8Array ? new Uint8Array(blob) : blob
      const encoded = encodeContinuityProbePutRequest({
        migrationVersion: metadata.migrationVersion,
        attemptId: metadata.attemptId,
        challenge: metadata.challenge,
        probeObjectToken: metadata.probeObjectToken,
        blob: blobSnapshot,
      })
      if (!encoded.ok) {
        throw new ContinuityProbeClientError(
          'invalid_request',
          null,
          encoded.reason
        )
      }
      assertLocalHandleMatches(
        handle,
        encoded.request.attemptId,
        encoded.request.probeObjectToken
      )
      const sessionId = metadata.sessionId
      const key = bindingKey(encoded.request)
      const entry = probes.get(key)
      if (!isContinuityProbeCanonicalId16(sessionId)) {
        throw new ContinuityProbeClientError('invalid_session')
      }
      if (entry && (entry.writer !== sessionId || entry.deleted)) {
        throw new ContinuityProbeClientError('session_mismatch')
      }
      if (!entry) probes.set(key, { writer: sessionId, deleted: false })
      const parsedBody = await sendProbeJson('put', encoded.request, sessionId)
      const parsed = parseContinuityProbePutResponse(parsedBody)
      if (!parsed.ok) {
        throw new ContinuityProbeClientError(
          'invalid_response',
          200,
          parsed.reason
        )
      }
      return { objectGeneration: parsed.response.objectGeneration }
    },

    get: async (
      handle: string,
      context?: ContinuityProbeSessionContext
    ): Promise<ContinuityProbeRecord | null> => {
      if (
        !isPlainObject(context) ||
        Object.keys(context).some((key) => !ALLOWED_CONTEXT_KEYS.has(key))
      ) {
        throw new ContinuityProbeClientError('invalid_request')
      }
      const encoded = encodeContinuityProbeGetRequest({
        migrationVersion: context.migrationVersion,
        attemptId: context.attemptId,
        challenge: context.challenge,
        probeObjectToken: context.probeObjectToken,
        ...(context.objectGeneration !== undefined && {
          objectGeneration: context.objectGeneration,
        }),
      })
      if (!encoded.ok) {
        throw new ContinuityProbeClientError(
          'invalid_request',
          null,
          encoded.reason
        )
      }
      assertLocalHandleMatches(
        handle,
        encoded.request.attemptId,
        encoded.request.probeObjectToken
      )
      const sessionId = context.sessionId
      const key = bindingKey(encoded.request)
      const entry = probes.get(key)
      const hasGeneration = encoded.request.objectGeneration !== undefined
      const cleanup = entry?.deleted === true || !hasGeneration
      if (entry && hasGeneration) {
        if (entry.deleted) {
          if (sessionId !== entry.writer && sessionId !== entry.deleter) {
            throw new ContinuityProbeClientError('session_mismatch')
          }
        } else if (sessionId === entry.writer) {
          throw new ContinuityProbeClientError('session_mismatch')
        }
      }
      const parsedBody = await sendProbeJson('get', encoded.request, sessionId)
      const parsed = parseContinuityProbeGetResponse(parsedBody)
      if (!parsed.ok) {
        throw new ContinuityProbeClientError(
          'invalid_response',
          200,
          parsed.reason
        )
      }
      if (!parsed.present) {
        if (cleanup && entry?.deleted && probes.get(key) === entry)
          probes.delete(key)
        return null
      }
      if (!entry || cleanup || entry.deleted || probes.get(key) !== entry) {
        throw new ContinuityProbeClientError('unexpected_present', 200)
      }
      return {
        blob: parsed.blobBytes,
        objectGeneration: parsed.response.objectGeneration,
      }
    },

    delete: async (
      handle: string,
      context?: ContinuityProbeSessionContext
    ): Promise<void> => {
      if (
        !isPlainObject(context) ||
        Object.keys(context).some((key) => !ALLOWED_CONTEXT_KEYS.has(key))
      ) {
        throw new ContinuityProbeClientError('invalid_request')
      }
      const encoded = encodeContinuityProbeDeleteRequest({
        migrationVersion: context.migrationVersion,
        attemptId: context.attemptId,
        challenge: context.challenge,
        probeObjectToken: context.probeObjectToken,
        ...(context.objectGeneration !== undefined && {
          objectGeneration: context.objectGeneration,
        }),
      })
      if (!encoded.ok) {
        throw new ContinuityProbeClientError(
          'invalid_request',
          null,
          encoded.reason
        )
      }
      assertLocalHandleMatches(
        handle,
        encoded.request.attemptId,
        encoded.request.probeObjectToken
      )
      const sessionId = context.sessionId
      const key = bindingKey(encoded.request)
      const entry = probes.get(key)
      const hasGeneration = encoded.request.objectGeneration !== undefined
      if (
        entry &&
        hasGeneration &&
        sessionId !== entry.writer &&
        sessionId !== entry.deleter
      ) {
        throw new ContinuityProbeClientError('session_mismatch')
      }
      const parsedBody = await sendProbeJson(
        'delete',
        encoded.request,
        sessionId
      )
      const parsed = parseContinuityProbeDeleteResponse(parsedBody)
      if (!parsed.ok) {
        throw new ContinuityProbeClientError(
          'invalid_response',
          200,
          parsed.reason
        )
      }
      if (entry) {
        entry.deleted = true
        entry.deleter ??= sessionId
      }
    },
  }
}
