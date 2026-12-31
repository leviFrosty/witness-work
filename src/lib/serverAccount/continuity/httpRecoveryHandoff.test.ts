import { describe, expect, it, vi } from 'vitest'
import { createSyntheticContinuityProbeFixture } from '@shared/continuity/probeFixtures'
import {
  CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES,
  CONTINUITY_RECOVERY_HANDOFF_LIMITS,
  CONTINUITY_RECOVERY_HANDOFF_PATH,
  CONTINUITY_RECOVERY_MIGRATION_VERSION,
  CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
  parseContinuityRecoveryHandoffRequest,
  parseContinuityRecoveryStartVerificationRequest,
  type ContinuityRecoveryHandoffAuthorizedWireResponse,
  type ContinuityRecoveryHandoffOperation,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
  type ContinuityRecoveryStartVerificationAuthorizedWireResponse,
} from '@shared/continuity/recoveryHandoff'
import { encodeBase64Url } from '@shared/pq/proofs'
import { HttpError } from '@/lib/http/request'
import { bearerFailure } from '@/lib/serverAccount/bearerFailure'
import { ACCOUNT_TIMEOUT_MS } from '@/lib/serverAccount/client'
import {
  ContinuityRecoveryHandoffError,
  createHttpContinuityRecoveryHandoffClient,
  type ActiveRecoveryHandoffAttempt,
  type ActiveRecoveryHandoffIdentity,
  type ContinuityRecoveryHandoffClient,
  type CreateHttpRecoveryHandoffClientOptions,
  type ResolvedRecoveryHandoffBearerSession,
} from '@/lib/serverAccount/continuity/httpRecoveryHandoff'
import type { ContinuityRecoveryHandoffAuthorityPort } from '@/lib/serverAccount/continuity/types'
import {
  AccountSessionError,
  sessionFailureFor,
} from '@/lib/serverAccount/session'

const BASE_URL = 'https://api.witnesswork.test'
const BASE_NOW = 1_760_000_000_000
const DEFAULT_DEADLINE = BASE_NOW + 60_000
const DEFAULT_SESSION_EXPIRES_AT = BASE_NOW + 300_000

function deterministicB64u(length: number, seed: number): string {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 37 + i * 29 + 13) & 0xff
  }
  return encodeBase64Url(bytes)
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  })
}

type CapturedCall = {
  url: string
  method: string | undefined
  headers: Record<string, string>
  redirect: RequestRedirect | undefined
  cache: RequestCache | undefined
  credentials: RequestCredentials | undefined
  bodyText: string
  parsedBody: Record<string, unknown>
}

function makeWireFixture(seed = 1) {
  const sourceFixture = createSyntheticContinuityProbeFixture(seed)
  const destFixture = createSyntheticContinuityProbeFixture(seed + 41)
  const skippedAttemptId = deterministicB64u(16, seed + 83)
  const bearerToken = `tok-recovery-${deterministicB64u(24, seed + 97)}`
  const request: ContinuityRecoveryHandoffWireRequest = {
    accountId: sourceFixture.accountId,
    migrationVersion: CONTINUITY_RECOVERY_MIGRATION_VERSION,
    sessionId: sourceFixture.readSessionId,
    source: {
      attemptId: sourceFixture.binding.attemptId,
      challenge: sourceFixture.binding.challenge,
      probeObjectToken: sourceFixture.binding.probeObjectToken,
    },
    destination: {
      attemptId: destFixture.binding.attemptId,
      challenge: destFixture.binding.challenge,
      probeObjectToken: destFixture.binding.probeObjectToken,
    },
    deviceMode: 'returning_device',
    targetKeyEpoch: 2,
    targetKeyGeneration: 3,
  }
  const handoffAuthorized: ContinuityRecoveryHandoffAuthorizedWireResponse = {
    authorized: true,
    ...request,
    isRecovery: true,
    isCurrentAttempt: true,
    attemptStatus: 'started',
    deadlineAt: DEFAULT_DEADLINE,
    rolloutStatus: 'active',
    verificationAndRecoveryOpen: true,
    stickyIncidentPresent: false,
    stickyIncidentCount: 0,
    unremediatedIncidentBlocking: false,
    skippedAttemptIds: [skippedAttemptId],
    verificationStarted: false,
  }
  const startVerificationAuthorized: ContinuityRecoveryStartVerificationAuthorizedWireResponse =
    {
      ...handoffAuthorized,
      attemptStatus: 'verifying',
      verificationStarted: true,
    }
  return {
    request,
    handoffAuthorized,
    startVerificationAuthorized,
    skippedAttemptId,
    bearerToken,
    otherAccountId: deterministicB64u(16, seed + 109),
    otherSessionId: deterministicB64u(16, seed + 113),
    otherAttemptId: deterministicB64u(16, seed + 127),
    otherChallenge: deterministicB64u(24, seed + 131),
    otherProbeObjectToken: deterministicB64u(16, seed + 137),
  }
}

function createMockHandoffServer(options: {
  bearerToken: string
  handoffResponse: ContinuityRecoveryHandoffWireResponse
  startResponse: ContinuityRecoveryHandoffWireResponse
  intercept?: (
    call: CapturedCall,
    attemptNumber: number
  ) => Response | Promise<Response> | null
}) {
  const calls: CapturedCall[] = []
  let count = 0

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString()
    const headers: Record<string, string> = {}
    if (init?.headers) {
      const normalized = new Headers(init.headers)
      normalized.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
    }
    const bodyText = typeof init?.body === 'string' ? init.body : ''
    const parsedBody = bodyText
      ? (JSON.parse(bodyText) as Record<string, unknown>)
      : {}
    const captured: CapturedCall = {
      url,
      method: init?.method,
      headers,
      redirect: init?.redirect,
      cache: init?.cache,
      credentials: init?.credentials,
      bodyText,
      parsedBody,
    }
    calls.push(captured)
    count += 1

    const intercepted = await options.intercept?.(captured, count)
    if (intercepted) return intercepted

    if (headers.authorization !== `Bearer ${options.bearerToken}`) {
      return jsonResponse(
        { ok: false, error: 'unauthorized', code: 'unauthorized' },
        401
      )
    }

    if (url.endsWith(CONTINUITY_RECOVERY_HANDOFF_PATH)) {
      const parsed = parseContinuityRecoveryHandoffRequest(parsedBody)
      if (!parsed.ok) {
        return jsonResponse(
          { ok: false, error: 'bad_request', code: 'bad_request' },
          400
        )
      }
      return jsonResponse(options.handoffResponse)
    }

    if (url.endsWith(CONTINUITY_RECOVERY_START_VERIFICATION_PATH)) {
      const parsed = parseContinuityRecoveryStartVerificationRequest(parsedBody)
      if (!parsed.ok) {
        return jsonResponse(
          { ok: false, error: 'bad_request', code: 'bad_request' },
          400
        )
      }
      return jsonResponse(options.startResponse)
    }

    return jsonResponse(
      { ok: false, error: 'not_found', code: 'not_found' },
      404
    )
  }

  return {
    fetchImpl,
    calls,
    get count() {
      return count
    },
  }
}

function makeHarness(
  seed = 1,
  overrides: {
    expectedSessionId?: string
    handoffResponse?: ContinuityRecoveryHandoffWireResponse
    startResponse?: ContinuityRecoveryHandoffWireResponse
    intercept?: Parameters<typeof createMockHandoffServer>[0]['intercept']
    resolveSessionBearer?: CreateHttpRecoveryHandoffClientOptions['resolveSessionBearer']
    resolvedOverride?: Partial<ResolvedRecoveryHandoffBearerSession> | null
    activeIdentity?: ActiveRecoveryHandoffIdentity | null
    currentAttempt?: ActiveRecoveryHandoffAttempt | null
    isDurableCheckpointCommitted?: CreateHttpRecoveryHandoffClientOptions['isDurableCheckpointCommitted']
    now?: () => number
    isDisposed?: () => boolean
    onUpgradeRequired?: () => void
    paused?: () => boolean
    signal?: AbortSignal
    timeoutMs?: number
    maxRetries?: number
    retryBaseDelayMs?: number
    retryMaxDelayMs?: number
  } = {}
) {
  const fixture = makeWireFixture(seed)
  let currentNow = BASE_NOW
  let activeIdentity: ActiveRecoveryHandoffIdentity | null =
    overrides.activeIdentity !== undefined
      ? overrides.activeIdentity
      : {
          accountId: fixture.request.accountId,
          sessionId: fixture.request.sessionId,
          keyEpoch: fixture.request.targetKeyEpoch,
          keyGeneration: fixture.request.targetKeyGeneration,
          protocolVersion: CONTINUITY_RECOVERY_MIGRATION_VERSION,
          sessionAccepted: true,
          expiresAt: DEFAULT_SESSION_EXPIRES_AT,
        }
  let currentAttempt: ActiveRecoveryHandoffAttempt | null =
    overrides.currentAttempt !== undefined
      ? overrides.currentAttempt
      : {
          migrationVersion: CONTINUITY_RECOVERY_MIGRATION_VERSION,
          source: { ...fixture.request.source },
          destination: { ...fixture.request.destination },
          deadlineAt: DEFAULT_DEADLINE,
        }

  const server = createMockHandoffServer({
    bearerToken: fixture.bearerToken,
    handoffResponse: overrides.handoffResponse ?? fixture.handoffAuthorized,
    startResponse:
      overrides.startResponse ?? fixture.startVerificationAuthorized,
    intercept: overrides.intercept,
  })

  const resolveSessionBearer = vi.fn(
    async (input: {
      sessionId: string
      operation: ContinuityRecoveryHandoffOperation
    }): Promise<ResolvedRecoveryHandoffBearerSession | null> => {
      if (overrides.resolveSessionBearer) {
        return overrides.resolveSessionBearer(input)
      }
      if (overrides.resolvedOverride === null) return null
      return {
        sessionId: input.sessionId,
        accountId: fixture.request.accountId,
        keyEpoch: fixture.request.targetKeyEpoch,
        keyGeneration: fixture.request.targetKeyGeneration,
        protocolVersion: CONTINUITY_RECOVERY_MIGRATION_VERSION,
        sessionAccepted: true,
        expiresAt: DEFAULT_SESSION_EXPIRES_AT,
        authorization: `Bearer ${fixture.bearerToken}`,
        ...overrides.resolvedOverride,
      }
    }
  )

  const onUpgradeRequired = overrides.onUpgradeRequired ?? vi.fn()
  const client: ContinuityRecoveryHandoffClient =
    createHttpContinuityRecoveryHandoffClient({
      baseUrl: BASE_URL,
      expectedAccountId: fixture.request.accountId,
      expectedSessionId: overrides.expectedSessionId,
      expectedKeyEpoch: fixture.request.targetKeyEpoch,
      expectedKeyGeneration: fixture.request.targetKeyGeneration,
      resolveSessionBearer,
      getActiveIdentity: () => activeIdentity,
      getCurrentAttempt: () => currentAttempt,
      isDurableCheckpointCommitted: overrides.isDurableCheckpointCommitted,
      now: overrides.now ?? (() => currentNow),
      isDisposed: overrides.isDisposed,
      onUpgradeRequired,
      paused: overrides.paused,
      fetchImpl: server.fetchImpl,
      signal: overrides.signal,
      timeoutMs: overrides.timeoutMs,
      maxRetries: overrides.maxRetries ?? 1,
      retryBaseDelayMs: overrides.retryBaseDelayMs ?? 1,
      retryMaxDelayMs: overrides.retryMaxDelayMs ?? 5,
    })

  return {
    fixture,
    server,
    client,
    resolveSessionBearer,
    onUpgradeRequired,
    setNow(next: number) {
      currentNow = next
    },
    getNow() {
      return currentNow
    },
    setActiveIdentity(next: ActiveRecoveryHandoffIdentity | null) {
      activeIdentity = next
    },
    setCurrentAttempt(next: ActiveRecoveryHandoffAttempt | null) {
      currentAttempt = next
    },
  }
}

describe('HTTP continuity recovery handoff transport', () => {
  it('executes read-only authorize and explicit start-verification as distinct POST operations without automatic claim', async () => {
    const h = makeHarness(1, {
      expectedSessionId: makeWireFixture(1).request.sessionId,
      isDurableCheckpointCommitted: () => true,
    })
    const port: ContinuityRecoveryHandoffAuthorityPort = h.client
    expect(port).toBe(h.client)

    const authResult = await h.client.authorizeRecoveryBaselineHandoff(
      h.fixture.request
    )
    expect(authResult).toEqual(h.fixture.handoffAuthorized)
    expect(Object.isFrozen(authResult)).toBe(true)
    if (authResult.authorized) {
      expect(Object.isFrozen(authResult.source)).toBe(true)
      expect(Object.isFrozen(authResult.destination)).toBe(true)
      expect(Object.isFrozen(authResult.skippedAttemptIds)).toBe(true)
    }

    expect(h.server.calls).toHaveLength(1)
    expect(h.server.calls[0]).toMatchObject({
      url: `${BASE_URL}${CONTINUITY_RECOVERY_HANDOFF_PATH}`,
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${h.fixture.bearerToken}`,
      },
      parsedBody: h.fixture.request,
    })
    expect(h.resolveSessionBearer).toHaveBeenCalledWith({
      sessionId: h.fixture.request.sessionId,
      operation: 'handoff',
    })

    const startResult = await h.client.startRecoveryVerification({
      ...h.fixture.request,
      durableCheckpointCommitted: true,
    })
    expect(startResult).toEqual(h.fixture.startVerificationAuthorized)
    expect(Object.isFrozen(startResult)).toBe(true)
    expect(h.server.calls).toHaveLength(2)
    expect(h.server.calls[1]).toMatchObject({
      url: `${BASE_URL}${CONTINUITY_RECOVERY_START_VERIFICATION_PATH}`,
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      parsedBody: h.fixture.request,
    })
    expect(h.server.calls[1].bodyText).not.toContain(
      'durableCheckpointCommitted'
    )
    expect(h.resolveSessionBearer).toHaveBeenLastCalledWith({
      sessionId: h.fixture.request.sessionId,
      operation: 'start_verification',
    })
  })

  it('works without global TextDecoder or TextEncoder', async () => {
    const h = makeHarness(2)
    vi.stubGlobal('TextDecoder', undefined)
    vi.stubGlobal('TextEncoder', undefined)
    try {
      const auth = await h.client.authorizeRecoveryBaselineHandoff(
        h.fixture.request
      )
      expect(auth).toEqual(h.fixture.handoffAuthorized)
      const started = await h.client.startRecoveryVerification({
        ...h.fixture.request,
        durableCheckpointCommitted: true,
      })
      expect(started).toEqual(h.fixture.startVerificationAuthorized)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects a response when checkpoint ownership changes after dispatch', async () => {
    let committed = true
    const h = makeHarness(71, {
      isDurableCheckpointCommitted: () => committed,
      intercept: () => {
        committed = false
        return null
      },
    })
    await expect(
      h.client.startRecoveryVerification({
        ...h.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'checkpoint_not_committed',
      commitUnknown: true,
    })
    expect(h.server.calls).toHaveLength(1)
  })

  it('retains the uncertain claim when an upgrade pause begins after dispatch', async () => {
    let paused = false
    const h = makeHarness(72, {
      paused: () => paused,
      intercept: () => {
        paused = true
        return null
      },
    })
    await expect(
      h.client.startRecoveryVerification({
        ...h.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      status: 426,
      failure: 'upgrade',
      commitUnknown: true,
    })
    expect(h.server.calls).toHaveLength(1)
  })

  it('gates start-verification behind explicit durable checkpoint pre-await and post-bearer', async () => {
    let committed = false
    const h = makeHarness(3, {
      isDurableCheckpointCommitted: () => committed,
    })

    await expect(
      h.client.startRecoveryVerification(
        h.fixture.request as unknown as Parameters<
          ContinuityRecoveryHandoffClient['startRecoveryVerification']
        >[0]
      )
    ).rejects.toMatchObject({
      name: 'ContinuityRecoveryHandoffError',
      code: 'checkpoint_not_committed',
      commitUnknown: false,
    })
    await expect(
      h.client.startRecoveryVerification({
        ...h.fixture.request,
        durableCheckpointCommitted: false as unknown as true,
      })
    ).rejects.toMatchObject({
      code: 'checkpoint_not_committed',
      commitUnknown: false,
    })
    await expect(
      h.client.startRecoveryVerification({
        ...h.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'checkpoint_not_committed',
      commitUnknown: false,
    })
    expect(h.resolveSessionBearer).not.toHaveBeenCalled()
    expect(h.server.calls).toHaveLength(0)

    committed = true
    const revokedDuringBearer = makeHarness(4, {
      isDurableCheckpointCommitted: () => committed,
      resolveSessionBearer: async ({ sessionId }) => {
        committed = false
        return {
          sessionId,
          accountId: makeWireFixture(4).request.accountId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
          expiresAt: DEFAULT_SESSION_EXPIRES_AT,
          authorization: `Bearer ${makeWireFixture(4).bearerToken}`,
        }
      },
    })
    await expect(
      revokedDuringBearer.client.startRecoveryVerification({
        ...revokedDuringBearer.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'checkpoint_not_committed',
      commitUnknown: false,
    })
    expect(revokedDuringBearer.server.calls).toHaveLength(0)
  })

  it('returns frozen wire denials for every denial code on both operations and rejects clean_device_restore before network', async () => {
    for (const code of CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES) {
      const denied = { authorized: false as const, code }
      const h = makeHarness(5, {
        handoffResponse: denied,
        startResponse: denied,
      })
      const authRes = await h.client.authorizeRecoveryBaselineHandoff(
        h.fixture.request
      )
      expect(authRes).toEqual(denied)
      expect(Object.isFrozen(authRes)).toBe(true)

      const startRes = await h.client.startRecoveryVerification({
        ...h.fixture.request,
        durableCheckpointCommitted: true,
      })
      expect(startRes).toEqual(denied)
      expect(Object.isFrozen(startRes)).toBe(true)
    }

    const h = makeHarness(6)
    await expect(
      h.client.authorizeRecoveryBaselineHandoff({
        ...h.fixture.request,
        deviceMode: 'clean_device_restore',
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'clean_device_disallowed',
      commitUnknown: false,
    })
    await expect(
      h.client.startRecoveryVerification({
        ...h.fixture.request,
        deviceMode: 'clean_device_restore',
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'clean_device_disallowed',
      commitUnknown: false,
    })
    expect(h.server.calls).toHaveLength(0)
    expect(h.resolveSessionBearer).not.toHaveBeenCalled()
  })

  it('surfaces unknown_commit on lost start-verification ack without blind replay while keeping read-only authorize retryable', async () => {
    const networkDrop = makeHarness(10, {
      maxRetries: 2,
      intercept: () => {
        throw new TypeError('Failed to fetch')
      },
    })
    await expect(
      networkDrop.client.startRecoveryVerification({
        ...networkDrop.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityRecoveryHandoffError',
      code: 'unknown_commit',
      status: null,
      reason: 'network',
      commitUnknown: true,
    })
    expect(networkDrop.server.calls).toHaveLength(1)
    expect(networkDrop.resolveSessionBearer).toHaveBeenCalledTimes(1)

    for (const status of [500, 502, 503, 504] as const) {
      const serverErr = makeHarness(11, {
        maxRetries: 2,
        intercept: () => jsonResponse({ error: 'internal' }, status),
      })
      await expect(
        serverErr.client.startRecoveryVerification({
          ...serverErr.fixture.request,
          durableCheckpointCommitted: true,
        })
      ).rejects.toMatchObject({
        code: 'unknown_commit',
        status,
        reason: 'server_error',
        commitUnknown: true,
      })
      expect(serverErr.server.calls).toHaveLength(1)
    }

    const disabledStart = makeHarness(12, {
      maxRetries: 2,
      intercept: () =>
        jsonResponse({ code: 'disabled' }, 503, { 'retry-after': '12' }),
    })
    await expect(
      disabledStart.client.startRecoveryVerification({
        ...disabledStart.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      kind: 'server',
      status: 503,
      serverCode: 'disabled',
      retryAfterMs: 12_000,
    })
    expect(disabledStart.server.calls).toHaveLength(1)

    const retryableHandoff = makeHarness(13, {
      maxRetries: 2,
      intercept: (_call, attempt) =>
        attempt === 1 ? jsonResponse({ error: 'unavailable' }, 503) : null,
    })
    const recovered =
      await retryableHandoff.client.authorizeRecoveryBaselineHandoff(
        retryableHandoff.fixture.request
      )
    expect(recovered).toEqual(retryableHandoff.fixture.handoffAuthorized)
    expect(retryableHandoff.server.calls).toHaveLength(2)
    expect(retryableHandoff.resolveSessionBearer).toHaveBeenCalledTimes(2)

    const disabledHandoff = makeHarness(14, {
      maxRetries: 2,
      intercept: () => jsonResponse({ error: 'disabled' }, 503),
    })
    await expect(
      disabledHandoff.client.authorizeRecoveryBaselineHandoff(
        disabledHandoff.fixture.request
      )
    ).rejects.toMatchObject({
      name: 'HttpError',
      kind: 'server',
      status: 503,
      serverCode: 'disabled',
    })
    expect(disabledHandoff.server.calls).toHaveLength(1)
  })

  it('rejects malformed payloads, contract violations, non-canonical JSON, redirects, and wrong content-type or status', async () => {
    const startFalse = makeHarness(20, {
      intercept: () =>
        jsonResponse({
          ...makeWireFixture(20).startVerificationAuthorized,
          verificationStarted: false,
        }),
    })
    await expect(
      startFalse.client.startRecoveryVerification({
        ...startFalse.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'invalid_response',
      status: 200,
      reason: 'invalid_verification_started',
      commitUnknown: true,
    })

    const badBodies: {
      raw: string
      expectedCode: string
      expectedReason?: string
    }[] = [
      {
        raw: '',
        expectedCode: 'malformed_response',
        expectedReason: 'invalid_json',
      },
      {
        raw: '{not-json',
        expectedCode: 'malformed_response',
        expectedReason: 'invalid_json',
      },
      {
        raw: '{"authorized":false,"code":"not_authorized","code":"stale_attempt"}',
        expectedCode: 'malformed_response',
        expectedReason: 'duplicate_json_key',
      },
      {
        raw: '{"authorized":false,"code":"not_\\u0061uthorized"}',
        expectedCode: 'malformed_response',
        expectedReason: 'noncanonical_encoding',
      },
      {
        raw: JSON.stringify({
          authorized: false,
          code: 'not_authorized',
          extra: true,
        }),
        expectedCode: 'invalid_response',
        expectedReason: 'unexpected_fields',
      },
      {
        raw: JSON.stringify({
          authorized: false,
          code: 'made_up_denial',
        }),
        expectedCode: 'invalid_response',
        expectedReason: 'invalid_denial_code',
      },
      {
        raw: JSON.stringify({
          ...makeWireFixture(21).handoffAuthorized,
          verified: true,
        }),
        expectedCode: 'invalid_response',
        expectedReason: 'unexpected_fields',
      },
      {
        raw: JSON.stringify({
          ...makeWireFixture(21).handoffAuthorized,
          destination: {
            ...makeWireFixture(21).handoffAuthorized.destination,
            challenge: makeWireFixture(21).otherChallenge,
          },
        }),
        expectedCode: 'binding_mismatch',
        expectedReason: 'binding_mismatch',
      },
      {
        raw: JSON.stringify({
          ...makeWireFixture(21).handoffAuthorized,
          deadlineAt: BASE_NOW,
        }),
        expectedCode: 'attempt_expired',
        expectedReason: 'attempt_expired',
      },
    ]

    for (const testCase of badBodies) {
      const h = makeHarness(21, {
        intercept: () =>
          new Response(testCase.raw, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      })
      await expect(
        h.client.authorizeRecoveryBaselineHandoff(h.fixture.request)
      ).rejects.toMatchObject({
        code: testCase.expectedCode,
        status: 200,
        ...(testCase.expectedReason && { reason: testCase.expectedReason }),
        commitUnknown: false,
      })
    }

    const nonJson = makeHarness(22, {
      intercept: () =>
        new Response('<html>bad</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    })
    await expect(
      nonJson.client.authorizeRecoveryBaselineHandoff(nonJson.fixture.request)
    ).rejects.toMatchObject({
      code: 'unexpected_content_type',
      status: 200,
    })

    const redirectStatus = makeHarness(23, {
      intercept: () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/handoff' },
        }),
    })
    await expect(
      redirectStatus.client.startRecoveryVerification({
        ...redirectStatus.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'redirect_rejected',
      status: 302,
      commitUnknown: true,
    })

    const redirectThrow = makeHarness(24, {
      intercept: () => {
        throw new TypeError('Failed to fetch: redirect mode is error')
      },
    })
    await expect(
      redirectThrow.client.startRecoveryVerification({
        ...redirectThrow.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'redirect_rejected',
      commitUnknown: true,
    })

    const unexpected204 = makeHarness(25, {
      intercept: () => new Response(null, { status: 204 }),
    })
    await expect(
      unexpected204.client.authorizeRecoveryBaselineHandoff(
        unexpected204.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'unexpected_status',
      status: 204,
    })
  })

  it('enforces bounded streamed, Content-Length, and non-streamed 2 KiB response caps and cancels oversized streams', async () => {
    const cancelChunked = vi.fn(async () => {})
    const oversizedChunked = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1200))
        controller.enqueue(new Uint8Array(900))
      },
      cancel: cancelChunked,
    })
    const hStream = makeHarness(30, {
      intercept: () =>
        new Response(oversizedChunked, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    })
    await expect(
      hStream.client.authorizeRecoveryBaselineHandoff(hStream.fixture.request)
    ).rejects.toMatchObject({
      code: 'response_too_large',
      status: 200,
      reason: 'payload_too_large',
      commitUnknown: false,
    })
    expect(cancelChunked).toHaveBeenCalledTimes(1)
    expect(oversizedChunked.locked).toBe(false)

    const cancelHeader = vi.fn(async () => {})
    const headerStream = new ReadableStream<Uint8Array>({
      cancel: cancelHeader,
    })
    const hHeader = makeHarness(31, {
      intercept: () =>
        new Response(headerStream, {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(
              CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes + 1
            ),
          },
        }),
    })
    await expect(
      hHeader.client.startRecoveryVerification({
        ...hHeader.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'response_too_large',
      status: 200,
      commitUnknown: true,
    })
    expect(cancelHeader).toHaveBeenCalledTimes(1)

    const hNonStream = makeHarness(32, {
      intercept: () =>
        ({
          status: 200,
          type: 'basic',
          redirected: false,
          url: `${BASE_URL}${CONTINUITY_RECOVERY_HANDOFF_PATH}`,
          body: null,
          headers: new Headers({ 'content-type': 'application/json' }),
          arrayBuffer: async () =>
            new Uint8Array(
              CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes + 1
            ).buffer,
        }) as unknown as Response,
    })
    await expect(
      hNonStream.client.authorizeRecoveryBaselineHandoff(
        hNonStream.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'response_too_large',
      status: 200,
      commitUnknown: false,
    })
  })

  it('bounds stalled header/body reads, cancellation, disposal, and hanging bearer resolution without listener leaks or unhandled rejections', async () => {
    vi.useFakeTimers()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      for (const phase of ['headers', 'body'] as const) {
        const onUpgradeRequired = vi.fn()
        const cancel = vi.fn(() => new Promise<void>(() => {}))
        let respond!: (res: Response) => void
        const delayed = new Promise<Response>((resolve) => {
          respond = resolve
        })
        const stream = new ReadableStream<Uint8Array>({ cancel })
        const h = makeHarness(40, {
          maxRetries: 0,
          timeoutMs: 25,
          onUpgradeRequired,
          intercept: () =>
            phase === 'headers'
              ? delayed
              : new Response(stream, {
                  status: 200,
                  headers: { 'content-type': 'application/json' },
                }),
        })
        const settled = vi.fn()
        const req = h.client
          .startRecoveryVerification({
            ...h.fixture.request,
            durableCheckpointCommitted: true,
          })
          .then(settled, settled)
        await vi.advanceTimersByTimeAsync(26)
        if (phase === 'headers') respond(new Response(stream, { status: 426 }))
        await vi.advanceTimersByTimeAsync(0)
        await req
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining({
            code: 'unknown_commit',
            reason: 'timeout',
            commitUnknown: true,
          })
        )
        expect(onUpgradeRequired).not.toHaveBeenCalled()
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(stream.locked).toBe(false)
      }

      const preAborted = new AbortController()
      preAborted.abort()
      const hPre = makeHarness(41)
      await expect(
        hPre.client.startRecoveryVerification({
          ...hPre.fixture.request,
          durableCheckpointCommitted: true,
          signal: preAborted.signal,
        })
      ).rejects.toMatchObject({
        name: 'HttpError',
        kind: 'cancelled',
      })
      expect(hPre.resolveSessionBearer).not.toHaveBeenCalled()
      expect(hPre.server.calls).toHaveLength(0)

      for (const mode of ['abort', 'dispose', 'external'] as const) {
        const controller = new AbortController()
        const addSpy = vi.spyOn(controller.signal, 'addEventListener')
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')
        let externallyDisposed = false
        const cancel = vi.fn(async () => {
          throw new Error('cancel error ignored')
        })
        const stream = new ReadableStream<Uint8Array>({ cancel })
        const onUpgradeRequired = vi.fn()
        const h = makeHarness(42, {
          maxRetries: 2,
          timeoutMs: 80,
          onUpgradeRequired,
          signal: mode === 'abort' ? controller.signal : undefined,
          isDisposed: () => externallyDisposed,
          intercept: () => new Response(stream, { status: 426 }),
        })
        const settled = vi.fn()
        const req = h.client
          .authorizeRecoveryBaselineHandoff(h.fixture.request)
          .then(settled, settled)
        await vi.advanceTimersByTimeAsync(1)
        expect(stream.locked).toBe(true)
        if (mode === 'abort') controller.abort()
        else if (mode === 'dispose') h.client.dispose()
        else externallyDisposed = true
        await vi.advanceTimersByTimeAsync(mode === 'external' ? 80 : 0)
        await req
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining(
            mode === 'abort'
              ? { name: 'HttpError', kind: 'cancelled' }
              : { code: 'client_disposed', commitUnknown: false }
          )
        )
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(stream.locked).toBe(false)
        expect(onUpgradeRequired).not.toHaveBeenCalled()
        expect(h.server.calls).toHaveLength(1)
        if (mode === 'abort') {
          expect(removeSpy.mock.calls.length).toBeGreaterThanOrEqual(
            addSpy.mock.calls.length
          )
        }
      }

      const startAbortController = new AbortController()
      const cancelStart = vi.fn(async () => {})
      const startStream = new ReadableStream<Uint8Array>({
        cancel: cancelStart,
      })
      const hStartAbort = makeHarness(43, {
        maxRetries: 2,
        timeoutMs: 500,
        intercept: () =>
          new Response(startStream, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      })
      const startSettled = vi.fn()
      const startReq = hStartAbort.client
        .startRecoveryVerification({
          ...hStartAbort.fixture.request,
          durableCheckpointCommitted: true,
          signal: startAbortController.signal,
        })
        .then(startSettled, startSettled)
      await vi.advanceTimersByTimeAsync(1)
      startAbortController.abort()
      await vi.advanceTimersByTimeAsync(0)
      await startReq
      expect(startSettled).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'unknown_commit',
          reason: 'cancelled',
          commitUnknown: true,
        })
      )
      expect(cancelStart).toHaveBeenCalledTimes(1)
      expect(startStream.locked).toBe(false)

      let lateRejectBearer!: (error: Error) => void
      const hungUpgrade = vi.fn()
      const hHungBearer = makeHarness(44, {
        maxRetries: 0,
        timeoutMs: 25,
        onUpgradeRequired: hungUpgrade,
        resolveSessionBearer: () =>
          new Promise((_resolve, reject) => {
            lateRejectBearer = reject
          }),
      })
      const hungSettled = vi.fn()
      const hungReq = hHungBearer.client
        .startRecoveryVerification({
          ...hHungBearer.fixture.request,
          durableCheckpointCommitted: true,
        })
        .then(hungSettled, hungSettled)
      await vi.advanceTimersByTimeAsync(26)
      await hungReq
      expect(hungSettled).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'HttpError',
          kind: 'timeout',
        })
      )
      expect(hHungBearer.server.calls).toHaveLength(0)
      lateRejectBearer(new HttpError('client', 426, 'upgrade_required'))
      await vi.advanceTimersByTimeAsync(10)
      expect(hungUpgrade).not.toHaveBeenCalled()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      vi.useRealTimers()
    }
  })

  it('integrates with HTTP 426 upgrade_required, paused guard, and bearer-resolver 426 without retrying or downgrading protocol', async () => {
    for (const op of ['handoff', 'start_verification'] as const) {
      const onUpgradeRequired = vi.fn()
      const h = makeHarness(50, {
        maxRetries: 2,
        onUpgradeRequired,
        intercept: () =>
          jsonResponse(
            { error: 'upgrade_required', code: 'upgrade_required' },
            426
          ),
      })
      const err = await (
        op === 'handoff'
          ? h.client.authorizeRecoveryBaselineHandoff(h.fixture.request)
          : h.client.startRecoveryVerification({
              ...h.fixture.request,
              durableCheckpointCommitted: true,
            })
      ).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(AccountSessionError)
      expect(err).toMatchObject({
        failure: 'upgrade',
        status: 426,
        serverCode: 'upgrade_required',
      })
      expect(sessionFailureFor(err)).toBe('updateRequired')
      expect(bearerFailure(err, [])).toMatchObject({
        code: 'upgrade_required',
        status: 426,
      })
      expect(onUpgradeRequired).toHaveBeenCalledTimes(1)
      expect(h.server.calls).toHaveLength(1)
    }

    const pausedUpgrade = vi.fn()
    const hPaused = makeHarness(51, {
      paused: () => true,
      onUpgradeRequired: pausedUpgrade,
    })
    await expect(
      hPaused.client.authorizeRecoveryBaselineHandoff(hPaused.fixture.request)
    ).rejects.toMatchObject({
      failure: 'upgrade',
      status: 426,
      serverCode: 'upgrade_required',
    })
    expect(pausedUpgrade).not.toHaveBeenCalled()
    expect(hPaused.resolveSessionBearer).not.toHaveBeenCalled()
    expect(hPaused.server.calls).toHaveLength(0)

    const bearerUpgrade = vi.fn()
    const hBearer426 = makeHarness(52, {
      maxRetries: 2,
      onUpgradeRequired: bearerUpgrade,
      resolveSessionBearer: async () => {
        throw new AccountSessionError('upgrade', {
          status: 426,
          serverCode: 'upgrade_required',
        })
      },
    })
    await expect(
      hBearer426.client.startRecoveryVerification({
        ...hBearer426.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      failure: 'upgrade',
      status: 426,
      serverCode: 'upgrade_required',
    })
    expect(bearerUpgrade).toHaveBeenCalledTimes(1)
    expect(hBearer426.server.calls).toHaveLength(0)

    const hOldProto = makeHarness(53, {
      activeIdentity: {
        accountId: makeWireFixture(53).request.accountId,
        sessionId: makeWireFixture(53).request.sessionId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 1,
        sessionAccepted: true,
      },
    })
    await expect(
      hOldProto.client.authorizeRecoveryBaselineHandoff(
        hOldProto.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'protocol_mismatch',
      commitUnknown: false,
    })
    expect(hOldProto.server.calls).toHaveLength(0)
  })

  it('rejects expired sessions, changed sessions, account/rekey/generation/protocol drift, and source/target attempt binding drift pre-await and post-await', async () => {
    const hExpiredPre = makeHarness(60, {
      activeIdentity: {
        accountId: makeWireFixture(60).request.accountId,
        sessionId: makeWireFixture(60).request.sessionId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
        expiresAt: BASE_NOW + 10_000,
      },
    })
    hExpiredPre.setNow(BASE_NOW + 10_000)
    await expect(
      hExpiredPre.client.authorizeRecoveryBaselineHandoff(
        hExpiredPre.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_expired',
      commitUnknown: false,
    })
    expect(hExpiredPre.server.calls).toHaveLength(0)

    const hExpiredBearer = makeHarness(61, {
      resolvedOverride: { expiresAt: BASE_NOW },
    })
    await expect(
      hExpiredBearer.client.authorizeRecoveryBaselineHandoff(
        hExpiredBearer.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_expired',
      commitUnknown: false,
    })
    expect(hExpiredBearer.server.calls).toHaveLength(0)

    const hExpiredPost = makeHarness(62, {
      activeIdentity: {
        accountId: makeWireFixture(62).request.accountId,
        sessionId: makeWireFixture(62).request.sessionId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
      },
      resolvedOverride: { expiresAt: BASE_NOW + 10_000 },
      intercept: () => {
        hExpiredPost.setNow(BASE_NOW + 10_001)
        return null
      },
    })
    await expect(
      hExpiredPost.client.startRecoveryVerification({
        ...hExpiredPost.fixture.request,
        durableCheckpointCommitted: true,
      })
    ).rejects.toMatchObject({
      code: 'session_expired',
      commitUnknown: true,
    })

    const hPinnedSession = makeHarness(62, {
      expectedSessionId: makeWireFixture(62).otherSessionId,
    })
    await expect(
      hPinnedSession.client.authorizeRecoveryBaselineHandoff(
        hPinnedSession.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_mismatch',
      commitUnknown: false,
    })
    expect(hPinnedSession.server.calls).toHaveLength(0)

    const hDisposedAfter = makeHarness(62)
    expect(hDisposedAfter.client.isDisposed).toBe(false)
    hDisposedAfter.client.dispose()
    expect(hDisposedAfter.client.isDisposed).toBe(true)
    await expect(
      hDisposedAfter.client.authorizeRecoveryBaselineHandoff(
        hDisposedAfter.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'client_disposed',
      commitUnknown: false,
    })
    expect(hDisposedAfter.server.calls).toHaveLength(0)

    const hSessionChangedPre = makeHarness(63)
    hSessionChangedPre.setActiveIdentity({
      accountId: hSessionChangedPre.fixture.request.accountId,
      sessionId: hSessionChangedPre.fixture.otherSessionId,
      keyEpoch: 2,
      keyGeneration: 3,
      protocolVersion: 2,
      sessionAccepted: true,
    })
    await expect(
      hSessionChangedPre.client.authorizeRecoveryBaselineHandoff(
        hSessionChangedPre.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_mismatch',
      commitUnknown: false,
    })
    expect(hSessionChangedPre.server.calls).toHaveLength(0)

    const hSessionChangedPost = makeHarness(64, {
      intercept: () => {
        hSessionChangedPost.setActiveIdentity({
          accountId: hSessionChangedPost.fixture.request.accountId,
          sessionId: hSessionChangedPost.fixture.otherSessionId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
        })
        return null
      },
    })
    await expect(
      hSessionChangedPost.client.authorizeRecoveryBaselineHandoff(
        hSessionChangedPost.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_mismatch',
      commitUnknown: false,
    })

    const hSessionChangedBearer = makeHarness(65, {
      resolvedOverride: { sessionId: makeWireFixture(65).otherSessionId },
    })
    await expect(
      hSessionChangedBearer.client.authorizeRecoveryBaselineHandoff(
        hSessionChangedBearer.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_mismatch',
    })
    expect(hSessionChangedBearer.server.calls).toHaveLength(0)

    const postAwaitMutations: {
      name: string
      mutate: (h: ReturnType<typeof makeHarness>) => void
      expectedCode: string
    }[] = [
      {
        name: 'account switch',
        mutate: (h) =>
          h.setActiveIdentity({
            accountId: h.fixture.otherAccountId,
            sessionId: h.fixture.request.sessionId,
            keyEpoch: 2,
            keyGeneration: 3,
            protocolVersion: 2,
            sessionAccepted: true,
          }),
        expectedCode: 'identity_mismatch',
      },
      {
        name: 'rekey epoch drift',
        mutate: (h) =>
          h.setActiveIdentity({
            accountId: h.fixture.request.accountId,
            sessionId: h.fixture.request.sessionId,
            keyEpoch: 3,
            keyGeneration: 3,
            protocolVersion: 2,
            sessionAccepted: true,
          }),
        expectedCode: 'epoch_mismatch',
      },
      {
        name: 'keyGeneration drift',
        mutate: (h) =>
          h.setActiveIdentity({
            accountId: h.fixture.request.accountId,
            sessionId: h.fixture.request.sessionId,
            keyEpoch: 2,
            keyGeneration: 4,
            protocolVersion: 2,
            sessionAccepted: true,
          }),
        expectedCode: 'identity_mismatch',
      },
      {
        name: 'protocol downgrade',
        mutate: (h) =>
          h.setActiveIdentity({
            accountId: h.fixture.request.accountId,
            sessionId: h.fixture.request.sessionId,
            keyEpoch: 2,
            keyGeneration: 3,
            protocolVersion: 1,
            sessionAccepted: true,
          }),
        expectedCode: 'protocol_mismatch',
      },
      {
        name: 'source attemptId drift',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: {
              ...h.fixture.request.source,
              attemptId: h.fixture.otherAttemptId,
            },
            destination: { ...h.fixture.request.destination },
          }),
        expectedCode: 'attempt_mismatch',
      },
      {
        name: 'destination attemptId drift',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: { ...h.fixture.request.source },
            destination: {
              ...h.fixture.request.destination,
              attemptId: h.fixture.otherAttemptId,
            },
          }),
        expectedCode: 'attempt_mismatch',
      },
      {
        name: 'source challenge drift',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: {
              ...h.fixture.request.source,
              challenge: h.fixture.otherChallenge,
            },
            destination: { ...h.fixture.request.destination },
          }),
        expectedCode: 'binding_mismatch',
      },
      {
        name: 'source probeObjectToken drift',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: {
              ...h.fixture.request.source,
              probeObjectToken: h.fixture.otherProbeObjectToken,
            },
            destination: { ...h.fixture.request.destination },
          }),
        expectedCode: 'binding_mismatch',
      },
      {
        name: 'destination challenge drift',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: { ...h.fixture.request.source },
            destination: {
              ...h.fixture.request.destination,
              challenge: h.fixture.otherChallenge,
            },
          }),
        expectedCode: 'binding_mismatch',
      },
      {
        name: 'destination probeObjectToken drift',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: { ...h.fixture.request.source },
            destination: {
              ...h.fixture.request.destination,
              probeObjectToken: h.fixture.otherProbeObjectToken,
            },
          }),
        expectedCode: 'binding_mismatch',
      },
      {
        name: 'attempt deadline expired',
        mutate: (h) =>
          h.setCurrentAttempt({
            migrationVersion: 2,
            source: { ...h.fixture.request.source },
            destination: { ...h.fixture.request.destination },
            deadlineAt: BASE_NOW,
          }),
        expectedCode: 'attempt_expired',
      },
    ]

    for (const [idx, scenario] of postAwaitMutations.entries()) {
      const h = makeHarness(70 + idx, {
        intercept: () => {
          scenario.mutate(h)
          return null
        },
      })
      await expect(
        h.client.authorizeRecoveryBaselineHandoff(h.fixture.request),
        `post-await ${scenario.name}`
      ).rejects.toMatchObject({
        code: scenario.expectedCode,
        commitUnknown: false,
      })
    }

    const hRetryDrift = makeHarness(90, {
      maxRetries: 2,
      intercept: (_call, attempt) => {
        if (attempt === 1) {
          hRetryDrift.setActiveIdentity({
            accountId: hRetryDrift.fixture.request.accountId,
            sessionId: hRetryDrift.fixture.otherSessionId,
            keyEpoch: 2,
            keyGeneration: 3,
            protocolVersion: 2,
            sessionAccepted: true,
          })
          return jsonResponse({ error: 'unavailable' }, 503)
        }
        return null
      },
    })
    await expect(
      hRetryDrift.client.authorizeRecoveryBaselineHandoff(
        hRetryDrift.fixture.request
      )
    ).rejects.toMatchObject({
      code: 'session_mismatch',
    })
    expect(hRetryDrift.server.calls).toHaveLength(1)
    expect(hRetryDrift.resolveSessionBearer).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid config and hostile inputs without network and never logs or leaks credentials', async () => {
    const fixture = makeWireFixture(95)
    const baseConfig: CreateHttpRecoveryHandoffClientOptions = {
      baseUrl: BASE_URL,
      expectedAccountId: fixture.request.accountId,
      expectedKeyEpoch: 2,
      expectedKeyGeneration: 3,
      resolveSessionBearer: async () => null,
      getActiveIdentity: () => null,
      getCurrentAttempt: () => null,
    }

    expect(() =>
      createHttpContinuityRecoveryHandoffClient({
        ...baseConfig,
        baseUrl: 'http://api.witnesswork.test',
      })
    ).toThrow(ContinuityRecoveryHandoffError)
    expect(() =>
      createHttpContinuityRecoveryHandoffClient({
        ...baseConfig,
        baseUrl: 'https://user:pass@api.witnesswork.test',
      })
    ).toThrow(ContinuityRecoveryHandoffError)
    expect(() =>
      createHttpContinuityRecoveryHandoffClient({
        ...baseConfig,
        expectedProtocolVersion: 1 as unknown as 2,
      })
    ).toThrow(ContinuityRecoveryHandoffError)
    expect(() =>
      createHttpContinuityRecoveryHandoffClient({
        ...baseConfig,
        maxRetries: 3,
      })
    ).toThrow(ContinuityRecoveryHandoffError)
    expect(() =>
      createHttpContinuityRecoveryHandoffClient({
        ...baseConfig,
        timeoutMs: ACCOUNT_TIMEOUT_MS + 1,
      })
    ).toThrow(ContinuityRecoveryHandoffError)

    const consoleSpy = {
      log: vi.spyOn(console, 'log').mockImplementation(() => {}),
      warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
      error: vi.spyOn(console, 'error').mockImplementation(() => {}),
      info: vi.spyOn(console, 'info').mockImplementation(() => {}),
      debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
    }
    try {
      const secretMsg = `secret-bearer=${fixture.bearerToken} ch=${fixture.request.source.challenge} tok=${fixture.request.destination.probeObjectToken}`
      const hLeak = makeHarness(96, {
        intercept: () =>
          jsonResponse({ error: secretMsg, code: secretMsg }, 403),
      })
      const err = await hLeak.client
        .authorizeRecoveryBaselineHandoff(hLeak.fixture.request)
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(HttpError)
      expect(err).toMatchObject({
        kind: 'client',
        status: 403,
        serverCode: null,
      })
      const serialized = `${String(err)} ${JSON.stringify(err)}`
      for (const secret of [
        fixture.bearerToken,
        hLeak.fixture.bearerToken,
        hLeak.fixture.request.source.challenge,
        hLeak.fixture.request.destination.probeObjectToken,
        secretMsg,
      ]) {
        expect(serialized).not.toContain(secret)
      }

      const hBadSession = makeHarness(97)
      await expect(
        hBadSession.client.authorizeRecoveryBaselineHandoff({
          ...hBadSession.fixture.request,
          sessionId: 'not-valid-session',
        })
      ).rejects.toMatchObject({
        code: 'invalid_session',
        reason: 'invalid_session_id',
      })

      const hGetterTrap = makeHarness(98)
      const trappedInput = { ...hGetterTrap.fixture.request }
      Object.defineProperty(trappedInput, 'source', {
        enumerable: true,
        get() {
          throw new Error(`trap-${hGetterTrap.fixture.bearerToken}`)
        },
      })
      const trapErr = await hGetterTrap.client
        .authorizeRecoveryBaselineHandoff(trappedInput)
        .catch((e: unknown) => e)
      expect(trapErr).toMatchObject({
        code: 'invalid_request',
        reason: 'invalid_shape',
      })
      expect(String(trapErr)).not.toContain(hGetterTrap.fixture.bearerToken)
      expect(hGetterTrap.server.calls).toHaveLength(0)

      expect(consoleSpy.log).not.toHaveBeenCalled()
      expect(consoleSpy.warn).not.toHaveBeenCalled()
      expect(consoleSpy.error).not.toHaveBeenCalled()
      expect(consoleSpy.info).not.toHaveBeenCalled()
      expect(consoleSpy.debug).not.toHaveBeenCalled()
    } finally {
      consoleSpy.log.mockRestore()
      consoleSpy.warn.mockRestore()
      consoleSpy.error.mockRestore()
      consoleSpy.info.mockRestore()
      consoleSpy.debug.mockRestore()
    }
  })
})
