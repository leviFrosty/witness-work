import {
  CONTINUITY_RECOVERY_HANDOFF_LIMITS,
  CONTINUITY_RECOVERY_HANDOFF_PATH,
  CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
  encodeContinuityRecoveryHandoffResponseJson,
  encodeContinuityRecoveryStartVerificationResponseJson,
  isContinuityRecoveryAccountId,
  isContinuityRecoveryKeyEpoch,
  isContinuityRecoverySessionId,
  matchesContinuityRecoveryCrosscheck,
  parseContinuityRecoveryHandoffRequestJson,
  parseContinuityRecoveryStartVerificationRequestJson,
  type ContinuityRecoveryHandoffCodecFailureReason,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
  type ContinuityRecoveryStartVerificationWireRequest,
  type ContinuityRecoveryStartVerificationWireResponse,
} from '@shared/continuity/recoveryHandoff'
import { authenticateAccount, type AccountAuth } from '../accounts/auth'
import { guarded, refuseAtEdge } from '../accounts/signed'
import { readBodyText } from '../buddies/envelope'
import {
  buddiesErrorResponse,
  buddiesInternalError,
} from '../buddies/errorResponse'
import { timingSafeEqual } from '../crypto'
import { apiError } from '../errors'
import { captureOperationFailure } from '../sentry'
import type { AppContext, Environment } from '../types'
import type { ContinuityEnv } from './contracts'

/**
 * Dormant, unmounted HTTP route handler factory for post-quantum continuity
 * baseline recovery (`migrationVersion: 2`):
 * - `POST /accounts/v1/continuity/recovery/handoff`
 * - `POST /accounts/v1/continuity/recovery/start-verification`
 *
 * Security & privacy invariants:
 * - Fail-closed gate: `enabled(env)` must explicitly return `true` (never
 *   truthy/non-boolean, never throwing) AND `env.ACCOUNTS_DB` must be bound;
 *   otherwise fails closed with HTTP 503 `disabled` before rate limits, auth,
 *   body reads, or injected callbacks run.
 * - No default authority or persistence implementations: `authorize` and
 *   `startVerification` must be injected explicitly, are strictly separated
 *   (`handoff` never invokes `startVerification`, `startVerification` never
 *   invokes `authorize`), and are invoked at most once per request (no retries).
 * - Exact POST method and canonical path enforcement on each handler so a
 *   miswired route can never dispatch the wrong operation.
 * - Live committed v2 bearer sessions only
 *   (`authenticateAccount(c, { requireLiveSession: true })`): obsolete sessions
 *   below a committed proof minimum keep the existing HTTP 426
 *   `upgrade_required` flow, while uncommitted v1 sessions and invalid tokens
 *   fail with 401 `unauthorized` (never a sticky 426).
 * - Bounded streamed 1 KiB raw UTF-8 JSON request bodies (with or without
 *   `Content-Length`), parsed directly via `@shared/continuity/recoveryHandoff`
 *   so duplicate JSON keys, non-canonical encodings, extra fields, non-canonical
 *   base64url bindings, duplicate source/destination values, and
 *   `clean_device_restore` are rejected before invoking callbacks.
 * - Strict cross-check of request `accountId`/`sessionId` (403 `forbidden`)
 *   and `targetKeyEpoch` (409 `conflict`) against the authenticated `AccountAuth`
 *   snapshot before invoking callbacks.
 * - Valid authorized responses and valid typed denials (`{ authorized: false,
 *   code }`) are validated/encoded through the exact shared codec (<= 2 KiB,
 *   exact binding echo, unexpired deadline, and `verificationStarted: true` on
 *   `startVerification`) and returned as HTTP 200 JSON per the client contract.
 * - Thrown/rejected callbacks or invalid/oversized/mismatched callback outputs
 *   return sanitized HTTP 500 `internal` (NEVER 503 `disabled`), preserving the
 *   client's `unknown_commit` handling on uncertain `startVerification` writes
 *   while redacting all secrets, identifiers, tokens, and error messages from
 *   HTTP responses, console logs, and Sentry events.
 * - Every response carries `Cache-Control: no-store`.
 */

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const
const CONTENT_LENGTH_PATTERN = /^\d+$/

export type ContinuityRecoveryEnabledCheck = (env: Environment) => boolean

export type ContinuityRecoveryAuthorizeHandler = (
  env: ContinuityEnv,
  auth: AccountAuth,
  request: ContinuityRecoveryHandoffWireRequest
) => Promise<ContinuityRecoveryHandoffWireResponse>

export type ContinuityRecoveryStartVerificationHandler = (
  env: ContinuityEnv,
  auth: AccountAuth,
  request: ContinuityRecoveryStartVerificationWireRequest
) => Promise<ContinuityRecoveryStartVerificationWireResponse>

export interface CreateContinuityRecoveryHandlersOptions {
  enabled: ContinuityRecoveryEnabledCheck
  authorize: ContinuityRecoveryAuthorizeHandler
  startVerification: ContinuityRecoveryStartVerificationHandler
}

export type ContinuityRecoveryRouteHandler = (
  c: AppContext
) => Promise<Response>

export interface ContinuityRecoveryHandlers {
  readonly handoff: ContinuityRecoveryRouteHandler
  readonly startVerification: ContinuityRecoveryRouteHandler
}

const withNoStore = (response: Response): Response => {
  try {
    response.headers.set('Cache-Control', 'no-store')
    return response
  } catch {
    const copy = new Response(response.body, response)
    copy.headers.set('Cache-Control', 'no-store')
    return copy
  }
}

const recoveryGuarded = (
  op: string,
  handler: (c: AppContext) => Promise<Response>
): ContinuityRecoveryRouteHandler => {
  const run = guarded(op, handler)
  return async (c: AppContext): Promise<Response> => withNoStore(await run(c))
}

const hasAccountsDb = (env: Environment | null | undefined): boolean => {
  try {
    return (
      env !== null &&
      env !== undefined &&
      typeof env.ACCOUNTS_DB === 'object' &&
      env.ACCOUNTS_DB !== null
    )
  } catch {
    return false
  }
}

const isRecoveryRouteEnabled = (
  enabled: ContinuityRecoveryEnabledCheck,
  env: Environment,
  op: string
): boolean => {
  if (!hasAccountsDb(env)) return false
  try {
    return enabled(env) === true
  } catch (error) {
    captureOperationFailure(error, `${op}/enabled`)
    return false
  }
}

const isJsonContentType = (header: string | undefined): boolean => {
  if (!header) return false
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase()
  return mediaType === 'application/json'
}

const codecErrorResponse = (
  reason: ContinuityRecoveryHandoffCodecFailureReason
): Response =>
  reason === 'payload_too_large'
    ? buddiesErrorResponse('too_large')
    : buddiesErrorResponse('bad_request')

const readBoundedRecoveryJsonText = async (
  c: AppContext,
  maxBytes: number = CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
): Promise<{ ok: true; text: string } | { ok: false; response: Response }> => {
  if (!isJsonContentType(c.req.header('content-type'))) {
    return { ok: false, response: buddiesErrorResponse('bad_request') }
  }

  const declared = c.req.header('content-length')
  if (declared !== undefined) {
    const trimmed = declared.trim()
    if (!CONTENT_LENGTH_PATTERN.test(trimmed)) {
      return { ok: false, response: buddiesErrorResponse('bad_request') }
    }
    const parsedLength = Number(trimmed)
    if (!Number.isSafeInteger(parsedLength) || parsedLength > maxBytes) {
      return { ok: false, response: buddiesErrorResponse('too_large') }
    }
  }

  let body: Awaited<ReturnType<typeof readBodyText>>
  try {
    body = await readBodyText(c.req.raw, maxBytes)
  } catch {
    return { ok: false, response: buddiesErrorResponse('bad_request') }
  }
  if (!body.ok) {
    return { ok: false, response: buddiesErrorResponse(body.error) }
  }

  return { ok: true, text: body.value }
}

const freezeAccountAuth = (account: AccountAuth): AccountAuth =>
  Object.freeze({
    accountId: account.accountId,
    sessionId: account.sessionId,
    platform: account.platform,
    keyEpoch: account.keyEpoch,
    proofVersion: 2 as const,
    ...(account.proofGuard ? { proofGuard: true as const } : {}),
    ...(account.capabilities
      ? { capabilities: Object.freeze([...account.capabilities]) }
      : {}),
  })

const freezeWireRequest = (
  request: ContinuityRecoveryHandoffWireRequest
): ContinuityRecoveryHandoffWireRequest =>
  Object.freeze({
    accountId: request.accountId,
    migrationVersion: request.migrationVersion,
    sessionId: request.sessionId,
    source: Object.freeze({
      attemptId: request.source.attemptId,
      challenge: request.source.challenge,
      probeObjectToken: request.source.probeObjectToken,
    }),
    destination: Object.freeze({
      attemptId: request.destination.attemptId,
      challenge: request.destination.challenge,
      probeObjectToken: request.destination.probeObjectToken,
    }),
    deviceMode: request.deviceMode,
    targetKeyEpoch: request.targetKeyEpoch,
    targetKeyGeneration: request.targetKeyGeneration,
  })

const requireRecoveryCaller = async (
  c: AppContext,
  enabled: ContinuityRecoveryEnabledCheck,
  op: string,
  expectedPath: string,
  edgeAs: 'blob/put' | 'inbox/sync'
): Promise<
  { ok: true; account: AccountAuth } | { ok: false; response: Response }
> => {
  if (!isRecoveryRouteEnabled(enabled, c.env, op)) {
    return { ok: false, response: buddiesErrorResponse('disabled') }
  }

  if (c.req.method !== 'POST') {
    return {
      ok: false,
      response: apiError(405, 'method_not_allowed', {
        headers: { Allow: 'POST', ...NO_STORE_HEADERS },
      }),
    }
  }

  if (c.req.path !== expectedPath) {
    return { ok: false, response: buddiesErrorResponse('not_found') }
  }

  const limited = await refuseAtEdge(c, edgeAs)
  if (limited) return { ok: false, response: limited }

  const auth = await authenticateAccount(c, { requireLiveSession: true })
  if (!auth.ok) return { ok: false, response: auth.response }

  // Live committed v2 sessions only. An uncommitted account's v1 session passes
  // `authenticateAccount` without a sticky 426 and is refused here with 401.
  if (
    auth.account.proofVersion !== 2 ||
    !isContinuityRecoveryAccountId(auth.account.accountId) ||
    !isContinuityRecoverySessionId(auth.account.sessionId) ||
    !isContinuityRecoveryKeyEpoch(auth.account.keyEpoch)
  ) {
    return { ok: false, response: buddiesErrorResponse('unauthorized') }
  }

  return { ok: true, account: freezeAccountAuth(auth.account) }
}

const verifyCallerRequestBinding = (
  auth: AccountAuth,
  request: ContinuityRecoveryHandoffWireRequest
): Response | null => {
  // Run constant-time comparisons unconditionally to avoid sub-field oracles.
  const accountMatches = timingSafeEqual(request.accountId, auth.accountId)
  const sessionMatches = timingSafeEqual(request.sessionId, auth.sessionId)
  const crosscheckOk = matchesContinuityRecoveryCrosscheck(request, {
    accountId: auth.accountId,
    sessionId: auth.sessionId,
  })
  if (!accountMatches || !sessionMatches || !crosscheckOk) {
    return buddiesErrorResponse('forbidden')
  }
  if (request.targetKeyEpoch !== auth.keyEpoch) {
    return buddiesErrorResponse('conflict')
  }
  return null
}

const jsonNoStoreResponse = (json: string): Response =>
  new Response(json, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      ...NO_STORE_HEADERS,
    },
  })

/**
 * Creates the dormant, unmounted Hono route handlers for
 * `POST /accounts/v1/continuity/recovery/handoff` and
 * `POST /accounts/v1/continuity/recovery/start-verification`.
 */
export const createContinuityRecoveryHandlers = (
  options: CreateContinuityRecoveryHandlersOptions
): ContinuityRecoveryHandlers => {
  if (
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options)
  ) {
    throw new TypeError('continuity/recovery: invalid handler configuration')
  }

  const { enabled, authorize, startVerification } = options
  if (
    typeof enabled !== 'function' ||
    typeof authorize !== 'function' ||
    typeof startVerification !== 'function'
  ) {
    throw new TypeError(
      'continuity/recovery: enabled, authorize, and startVerification callbacks are required'
    )
  }

  const handoff = recoveryGuarded('continuity/recovery/handoff', async (c) => {
    const caller = await requireRecoveryCaller(
      c,
      enabled,
      'continuity/recovery/handoff',
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      'inbox/sync'
    )
    if (!caller.ok) return caller.response

    const body = await readBoundedRecoveryJsonText(c)
    if (!body.ok) return body.response

    const parsed = parseContinuityRecoveryHandoffRequestJson(body.text)
    if (!parsed.ok) return codecErrorResponse(parsed.reason)

    const frozenRequest = freezeWireRequest(parsed.request)
    const bindingRefusal = verifyCallerRequestBinding(
      caller.account,
      frozenRequest
    )
    if (bindingRefusal) return bindingRefusal

    let rawResponse: ContinuityRecoveryHandoffWireResponse
    try {
      rawResponse = await authorize(c.env, caller.account, frozenRequest)
    } catch (error) {
      console.error('accounts: request failed', {
        op: 'continuity/recovery/handoff',
      })
      captureOperationFailure(error, 'continuity/recovery/handoff')
      return buddiesInternalError()
    }

    const encoded = encodeContinuityRecoveryHandoffResponseJson(
      rawResponse,
      frozenRequest,
      { now: Date.now() }
    )
    if (!encoded.ok) {
      console.error('accounts: request failed', {
        op: 'continuity/recovery/handoff',
      })
      return buddiesInternalError()
    }

    return jsonNoStoreResponse(encoded.json)
  })

  const startVerificationHandler = recoveryGuarded(
    'continuity/recovery/start-verification',
    async (c) => {
      const caller = await requireRecoveryCaller(
        c,
        enabled,
        'continuity/recovery/start-verification',
        CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
        'blob/put'
      )
      if (!caller.ok) return caller.response

      const body = await readBoundedRecoveryJsonText(c)
      if (!body.ok) return body.response

      const parsed = parseContinuityRecoveryStartVerificationRequestJson(
        body.text
      )
      if (!parsed.ok) return codecErrorResponse(parsed.reason)

      const frozenRequest = freezeWireRequest(parsed.request)
      const bindingRefusal = verifyCallerRequestBinding(
        caller.account,
        frozenRequest
      )
      if (bindingRefusal) return bindingRefusal

      let rawResponse: ContinuityRecoveryStartVerificationWireResponse
      try {
        rawResponse = await startVerification(
          c.env,
          caller.account,
          frozenRequest
        )
      } catch (error) {
        // Uncertain write outcome: always return sanitized 500 `internal`
        // (never 503 `disabled`) so the client surfaces `unknown_commit`.
        console.error('accounts: request failed', {
          op: 'continuity/recovery/start-verification',
        })
        captureOperationFailure(
          error,
          'continuity/recovery/start-verification'
        )
        return buddiesInternalError()
      }

      const encoded = encodeContinuityRecoveryStartVerificationResponseJson(
        rawResponse,
        frozenRequest,
        { now: Date.now() }
      )
      if (!encoded.ok) {
        console.error('accounts: request failed', {
          op: 'continuity/recovery/start-verification',
        })
        return buddiesInternalError()
      }

      return jsonNoStoreResponse(encoded.json)
    }
  )

  return Object.freeze({
    handoff,
    startVerification: startVerificationHandler,
  })
}
