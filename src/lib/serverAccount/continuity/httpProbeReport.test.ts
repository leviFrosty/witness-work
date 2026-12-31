import { describe, expect, it, vi } from 'vitest'
import { createSyntheticContinuityProbeFixture } from '@shared/continuity/probeFixtures'
import {
  CONTINUITY_PROBE_REPORT_LIMITS,
  CONTINUITY_PROBE_REPORT_PATH,
  parseContinuityProbeReportRequest,
} from '@shared/continuity/probeReport'
import { encodeBase64Url } from '@shared/pq/proofs'
import { fromUtf8, toB64u, utf8 } from '@/lib/bytes'
import { HttpError } from '@/lib/http/request'
import { bearerFailure } from '@/lib/serverAccount/bearerFailure'
import { ACCOUNT_TIMEOUT_MS } from '@/lib/serverAccount/client'
import {
  deriveProbeKey,
  openEnvelope,
  sealEnvelope,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import {
  createHttpContinuityProbePort,
  type ActiveProbeIdentity,
  type ResolvedProbeBearerSession,
} from '@/lib/serverAccount/continuity/httpProbePort'
import {
  buildContinuityProbeReportEvidence,
  ContinuityProbeReportError,
  createHttpContinuityProbeReportClient,
  type ActiveProbeReportAttempt,
} from '@/lib/serverAccount/continuity/httpProbeReport'
import {
  makeProbeHandle,
  runIsolatedProbeRoundtrip,
} from '@/lib/serverAccount/continuity/probe'
import { createDeterministicRandom } from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import type { ContinuityProbeOutcome } from '@/lib/serverAccount/continuity/types'
import {
  AccountSessionError,
  sessionFailureFor,
} from '@/lib/serverAccount/session'

const BASE_URL = 'https://api.witnesswork.test'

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

type CapturedReportCall = {
  url: string
  method: string | undefined
  headers: Record<string, string>
  redirect: RequestRedirect | undefined
  cache: RequestCache | undefined
  credentials: RequestCredentials | undefined
  bodyText: string
  parsedBody: Record<string, unknown>
}

function createMockReportServer(options: {
  writeToken: string
  readToken: string
  intercept?: (
    call: CapturedReportCall,
    attemptNumber: number
  ) => Response | Promise<Response> | null
}) {
  const calls: CapturedReportCall[] = []
  const reconciled = new Map<
    string,
    { objectGeneration: number; outcome: 'passed' | 'incident_recorded' }
  >()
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
    const captured: CapturedReportCall = {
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

    if (
      headers.authorization !== `Bearer ${options.writeToken}` &&
      headers.authorization !== `Bearer ${options.readToken}`
    ) {
      return jsonResponse(
        { ok: false, error: 'unauthorized', code: 'unauthorized' },
        401
      )
    }

    if (!url.endsWith(CONTINUITY_PROBE_REPORT_PATH)) {
      return jsonResponse(
        { ok: false, error: 'not_found', code: 'not_found' },
        404
      )
    }

    count += 1
    const intercepted = await options.intercept?.(captured, count)
    if (intercepted) return intercepted

    const parsed = parseContinuityProbeReportRequest(parsedBody)
    if (!parsed.ok) {
      return jsonResponse(
        { ok: false, error: 'bad_request', code: 'bad_request' },
        400
      )
    }
    if (parsed.request.localComparison === 'incomplete') {
      return jsonResponse(
        {
          ok: false,
          error: 'incomplete_evidence',
          code: 'incomplete_evidence',
        },
        409
      )
    }

    const key = `${parsed.request.attemptId}:${parsed.request.probeObjectToken}`
    const outcome =
      parsed.request.localComparison === 'matched'
        ? 'passed'
        : 'incident_recorded'
    const existing = reconciled.get(key)
    if (existing) {
      if (
        existing.objectGeneration !== parsed.request.objectGeneration ||
        existing.outcome !== outcome
      ) {
        return jsonResponse(
          { ok: false, error: 'conflict', code: 'conflict' },
          409
        )
      }
      return jsonResponse({
        ok: true,
        objectGeneration: existing.objectGeneration,
        outcome: existing.outcome,
        deduplicated: true,
      })
    }

    reconciled.set(key, {
      objectGeneration: parsed.request.objectGeneration,
      outcome,
    })
    return jsonResponse({
      ok: true,
      objectGeneration: parsed.request.objectGeneration,
      outcome,
      deduplicated: false,
    })
  }

  return {
    fetchImpl,
    calls,
    reconciled,
    get count() {
      return count
    },
  }
}

function makeHarness(
  seed = 1,
  overrides: {
    intercept?: Parameters<typeof createMockReportServer>[0]['intercept']
    writeSessionOverride?: Partial<ResolvedProbeBearerSession> | null
    readSessionOverride?: Partial<ResolvedProbeBearerSession> | null
    resolveSessionBearer?: (input: {
      sessionId: string
      operation: 'report'
    }) => Promise<ResolvedProbeBearerSession | null>
    getActiveIdentity?: () => ActiveProbeIdentity | null
    getCurrentAttempt?: () => ActiveProbeReportAttempt | null
    isDisposed?: () => boolean
    onUpgradeRequired?: () => void
    paused?: () => boolean
    signal?: AbortSignal
    timeoutMs?: number
    maxRetries?: number
    retryBaseDelayMs?: number
    retryMaxDelayMs?: number
    expectedKeyEpoch?: number
    expectedKeyGeneration?: number
  } = {}
) {
  const fixture = createSyntheticContinuityProbeFixture(seed)
  const writeToken = `syn_report_write_${seed}_opaque`
  const readToken = `syn_report_read_${seed}_opaque`
  const server = createMockReportServer({
    writeToken,
    readToken,
    intercept: overrides.intercept,
  })
  const expectedKeyEpoch = overrides.expectedKeyEpoch ?? 2
  const expectedKeyGeneration = overrides.expectedKeyGeneration ?? 3

  const resolveSessionBearer = vi.fn(
    overrides.resolveSessionBearer ??
      (async ({
        sessionId,
      }: {
        sessionId: string
        operation: 'report'
      }): Promise<ResolvedProbeBearerSession | null> => {
        if (sessionId === fixture.writeSessionId) {
          if (overrides.writeSessionOverride === null) return null
          return {
            sessionId: fixture.writeSessionId,
            accountId: fixture.accountId,
            keyEpoch: expectedKeyEpoch,
            keyGeneration: expectedKeyGeneration,
            protocolVersion: 2,
            sessionAccepted: true,
            authorization: `Bearer ${writeToken}`,
            ...overrides.writeSessionOverride,
          }
        }
        if (sessionId === fixture.readSessionId) {
          if (overrides.readSessionOverride === null) return null
          return {
            sessionId: fixture.readSessionId,
            accountId: fixture.accountId,
            keyEpoch: expectedKeyEpoch,
            keyGeneration: expectedKeyGeneration,
            protocolVersion: 2,
            sessionAccepted: true,
            authorization: `Bearer ${readToken}`,
            ...overrides.readSessionOverride,
          }
        }
        return null
      })
  )

  const client = createHttpContinuityProbeReportClient({
    baseUrl: `${BASE_URL}/`,
    expectedAccountId: fixture.accountId,
    expectedKeyEpoch,
    expectedKeyGeneration,
    resolveSessionBearer,
    getActiveIdentity:
      overrides.getActiveIdentity ??
      (() => ({
        accountId: fixture.accountId,
        keyEpoch: expectedKeyEpoch,
        keyGeneration: expectedKeyGeneration,
        protocolVersion: 2,
        sessionAccepted: true,
      })),
    getCurrentAttempt:
      overrides.getCurrentAttempt ?? (() => ({ ...fixture.binding })),
    isDisposed: overrides.isDisposed,
    onUpgradeRequired: overrides.onUpgradeRequired,
    paused: overrides.paused,
    fetchImpl: server.fetchImpl,
    signal: overrides.signal,
    timeoutMs: overrides.timeoutMs,
    maxRetries: overrides.maxRetries,
    retryBaseDelayMs: overrides.retryBaseDelayMs ?? 0,
    retryMaxDelayMs: overrides.retryMaxDelayMs ?? 0,
  })

  return {
    fixture,
    server,
    client,
    resolveSessionBearer,
    writeToken,
    readToken,
  }
}

describe('HTTP continuity probe report client', () => {
  it('submits strict matched report, handles idempotent duplicate retry, and never claims account continuity', async () => {
    const { fixture, server, client, resolveSessionBearer, readToken } =
      makeHarness(1)

    const first = await client.report({
      ...fixture.binding,
      localComparison: 'matched',
      objectGeneration: 5,
      sessionId: fixture.readSessionId,
    })

    expect(first).toEqual({
      objectGeneration: 5,
      outcome: 'passed',
      deduplicated: false,
    })
    expect(Object.isFrozen(first)).toBe(true)
    expect(Object.keys(first).sort()).toEqual([
      'deduplicated',
      'objectGeneration',
      'outcome',
    ])
    expect(first).not.toHaveProperty('verified')
    expect(first).not.toHaveProperty('accountVerified')
    expect(first).not.toHaveProperty('commitEligible')

    const duplicate = await client.report({
      ...fixture.binding,
      localComparison: 'matched',
      objectGeneration: 5,
      sessionId: fixture.writeSessionId,
    })

    expect(duplicate).toEqual({
      objectGeneration: 5,
      outcome: 'passed',
      deduplicated: true,
    })

    expect(server.calls).toHaveLength(2)
    expect(resolveSessionBearer.mock.calls).toEqual([
      [{ sessionId: fixture.readSessionId, operation: 'report' }],
      [{ sessionId: fixture.writeSessionId, operation: 'report' }],
    ])

    const [firstCall] = server.calls
    expect(firstCall.url).toBe(`${BASE_URL}${CONTINUITY_PROBE_REPORT_PATH}`)
    expect(firstCall.method).toBe('POST')
    expect(firstCall.redirect).toBe('error')
    expect(firstCall.cache).toBe('no-store')
    expect(firstCall.credentials).toBe('omit')
    expect(firstCall.headers.authorization).toBe(`Bearer ${readToken}`)
    expect(firstCall.headers.accept).toBe('application/json')
    expect(firstCall.headers['content-type']).toBe('application/json')
    expect(firstCall.bodyText.length).toBeLessThanOrEqual(
      CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes
    )
    expect(firstCall.bodyText).not.toContain(fixture.accountId)
    expect(firstCall.bodyText).not.toContain(fixture.readSessionId)
    expect(firstCall.bodyText).not.toContain(fixture.writeSessionId)
    expect(firstCall.parsedBody).toEqual({
      ...fixture.binding,
      localComparison: 'matched',
      objectGeneration: 5,
    })
  })

  it('works without global TextDecoder or TextEncoder', async () => {
    const { fixture, client } = makeHarness(2)
    vi.stubGlobal('TextDecoder', undefined)
    vi.stubGlobal('TextEncoder', undefined)
    try {
      const result = await client.report({
        ...fixture.binding,
        localComparison: 'matched',
        objectGeneration: 3,
        sessionId: fixture.readSessionId,
      })
      expect(result).toEqual({
        objectGeneration: 3,
        outcome: 'passed',
        deduplicated: false,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('derives matched, mismatch, and incomplete evidence strictly from real local roundtrip outcomes without downgrade or inference', async () => {
    const fixture = createSyntheticContinuityProbeFixture(3)
    const rand = createDeterministicRandom('http-probe-report-roundtrip')
    const writeKey = rand(32)
    const wrongReadKey = rand(32)
    const objects = new Map<string, { blob: string; gen: number }>()

    const makeRoundtripPort = () =>
      createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 2,
        expectedKeyGeneration: 3,
        getActiveIdentity: () => ({
          accountId: fixture.accountId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
        }),
        resolveSessionBearer: async ({ sessionId }) => ({
          sessionId,
          accountId: fixture.accountId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
          authorization: `Bearer tok_${sessionId}`,
        }),
        fetchImpl: async (input, init) => {
          const url = typeof input === 'string' ? input : input.toString()
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<
            string,
            unknown
          >
          const key = `${String(body.attemptId)}:${String(body.probeObjectToken)}`
          if (url.endsWith('/put')) {
            objects.set(key, { blob: String(body.blob), gen: 7 })
            return jsonResponse({ ok: true, objectGeneration: 7 })
          }
          if (url.endsWith('/get')) {
            const entry = objects.get(key)
            if (!entry) return jsonResponse({ ok: true, absent: true })
            return jsonResponse({
              ok: true,
              objectGeneration: entry.gen,
              blob: entry.blob,
            })
          }
          objects.delete(key)
          return jsonResponse({ ok: true, absent: true })
        },
      })

    const matchedOutcome = await runIsolatedProbeRoundtrip({
      port: makeRoundtripPort(),
      accountId: fixture.accountId,
      attemptId: fixture.binding.attemptId,
      challenge: fixture.binding.challenge,
      probeObjectToken: fixture.binding.probeObjectToken,
      writeSessionId: fixture.writeSessionId,
      writeKey,
      withReadKey: (run) =>
        run(new Uint8Array(writeKey), fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })
    expect(matchedOutcome).toEqual({
      status: 'pass',
      cleanup: 'cleaned',
      objectGeneration: 7,
      checksumMatched: true,
      cleanupConfirmed: true,
      reason: 'ok',
    })

    const matchedHarness = makeHarness(3)
    const matchedReport = await matchedHarness.client.reportFromOutcome({
      ...fixture.binding,
      outcome: matchedOutcome,
      sessionId: fixture.readSessionId,
    })
    expect(matchedReport).toEqual({
      objectGeneration: 7,
      outcome: 'passed',
      deduplicated: false,
    })

    const decryptFailedOutcome = await runIsolatedProbeRoundtrip({
      port: makeRoundtripPort(),
      accountId: fixture.accountId,
      attemptId: fixture.binding.attemptId,
      challenge: fixture.binding.challenge,
      probeObjectToken: fixture.binding.probeObjectToken,
      writeSessionId: fixture.writeSessionId,
      writeKey,
      withReadKey: (run) =>
        run(new Uint8Array(wrongReadKey), fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_100,
    })
    expect(decryptFailedOutcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 7,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'decrypt_failed',
    })

    const decryptFailedEvidence = buildContinuityProbeReportEvidence({
      ...fixture.binding,
      outcome: decryptFailedOutcome,
    })
    expect(decryptFailedEvidence).toEqual({
      ...fixture.binding,
      localComparison: 'incomplete',
      objectGeneration: 7,
    })

    const decryptFailedHarness = makeHarness(3)
    await expect(
      decryptFailedHarness.client.reportFromOutcome({
        ...fixture.binding,
        outcome: decryptFailedOutcome,
        sessionId: fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      status: 409,
      serverCode: 'incomplete_evidence',
    })
    expect(decryptFailedHarness.server.reconciled.size).toBe(0)

    const mismatchBasePort = makeRoundtripPort()
    const mismatchPort = {
      ...mismatchBasePort,
      put: async (
        handle: string,
        blob: Uint8Array,
        metadata: Parameters<typeof mismatchBasePort.put>[2]
      ) => {
        const aad = utf8(
          `ww-account/v1/continuity-probe\n${metadata.migrationVersion}\n${fixture.accountId}\n${metadata.attemptId}\n${metadata.challenge}\n${metadata.probeObjectToken}\n${handle}`
        )
        const probeKey = deriveProbeKey(writeKey)
        let alteredBlob: Uint8Array
        try {
          const parsed = JSON.parse(
            fromUtf8(openEnvelope(probeKey, blob, aad))
          ) as { marker: string } & Record<string, unknown>
          let nextMarker = toB64u(rand(24))
          if (nextMarker === parsed.marker) nextMarker = toB64u(rand(24))
          alteredBlob = sealEnvelope(
            probeKey,
            utf8(JSON.stringify({ ...parsed, marker: nextMarker })),
            aad,
            rand(24)
          )
        } finally {
          zeroizeBytes(probeKey)
        }
        return mismatchBasePort.put(handle, alteredBlob, metadata)
      },
    }

    const mismatchOutcome = await runIsolatedProbeRoundtrip({
      port: mismatchPort,
      accountId: fixture.accountId,
      attemptId: fixture.binding.attemptId,
      challenge: fixture.binding.challenge,
      probeObjectToken: fixture.binding.probeObjectToken,
      writeSessionId: fixture.writeSessionId,
      writeKey,
      withReadKey: (run) =>
        run(new Uint8Array(writeKey), fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_150,
    })
    expect(mismatchOutcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 7,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'mismatch',
    })

    const mismatchHarness = makeHarness(3)
    const mismatchFirst = await mismatchHarness.client.reportFromOutcome({
      ...fixture.binding,
      outcome: mismatchOutcome,
      sessionId: fixture.readSessionId,
    })
    expect(mismatchFirst).toEqual({
      objectGeneration: 7,
      outcome: 'incident_recorded',
      deduplicated: false,
    })
    const mismatchDup = await mismatchHarness.client.reportFromOutcome({
      ...fixture.binding,
      outcome: mismatchOutcome,
      sessionId: fixture.writeSessionId,
    })
    expect(mismatchDup).toEqual({
      objectGeneration: 7,
      outcome: 'incident_recorded',
      deduplicated: true,
    })

    const mismatchBeforeCleanup = buildContinuityProbeReportEvidence({
      ...fixture.binding,
      outcome: {
        status: 'fail',
        cleanup: 'cleanup_failed',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'mismatch',
      },
    })
    expect(mismatchBeforeCleanup).toEqual({
      ...fixture.binding,
      localComparison: 'mismatch',
      objectGeneration: 7,
    })
    expect(Object.isFrozen(mismatchBeforeCleanup)).toBe(true)

    const incompleteCases: ContinuityProbeOutcome[] = [
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'put_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'read_reload_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'read_reload_rejected',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'get_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'not_found',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'generation_mismatch',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'decrypt_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleanup_failed',
        objectGeneration: 7,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'decrypt_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleanup_failed',
        objectGeneration: 7,
        checksumMatched: true,
        cleanupConfirmed: false,
        reason: 'cleanup_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleanup_failed',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'cleanup_failed',
      },
      {
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'recovery_attempt_required',
      },
      {
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: 7,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'recovery_attempt_required',
      },
      {
        status: 'incomplete',
        cleanup: 'not_created',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'skipped',
      },
    ]

    for (const outcome of incompleteCases) {
      const evidence = buildContinuityProbeReportEvidence({
        ...fixture.binding,
        outcome,
      })
      expect(evidence.localComparison).toBe('incomplete')
      if (outcome.objectGeneration === null) {
        expect(evidence).not.toHaveProperty('objectGeneration')
      } else {
        expect(evidence.objectGeneration).toBe(outcome.objectGeneration)
      }
    }

    const incompleteHarness = makeHarness(3)
    await expect(
      incompleteHarness.client.reportFromOutcome({
        ...fixture.binding,
        outcome: {
          status: 'incomplete',
          cleanup: 'cleaned',
          objectGeneration: null,
          checksumMatched: false,
          cleanupConfirmed: true,
          reason: 'recovery_attempt_required',
        },
        sessionId: fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      status: 409,
      serverCode: 'incomplete_evidence',
    })
    expect(incompleteHarness.server.calls).toHaveLength(1)
    expect(incompleteHarness.server.calls[0].parsedBody).toEqual({
      ...fixture.binding,
      localComparison: 'incomplete',
    })
  })

  it('rejects response generation mismatches and outcome downgrades or false passes', async () => {
    const wrongGen = makeHarness(10, {
      intercept: () =>
        jsonResponse({
          ok: true,
          objectGeneration: 4200,
          outcome: 'passed',
          deduplicated: false,
        }),
    })
    await expect(
      wrongGen.client.report({
        ...wrongGen.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 5,
        sessionId: wrongGen.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'generation_mismatch',
      status: 200,
    })

    const mismatchDowngradedToPass = makeHarness(11, {
      intercept: () =>
        jsonResponse({
          ok: true,
          objectGeneration: 5,
          outcome: 'passed',
          deduplicated: false,
        }),
    })
    await expect(
      mismatchDowngradedToPass.client.report({
        ...mismatchDowngradedToPass.fixture.binding,
        localComparison: 'mismatch',
        objectGeneration: 5,
        sessionId: mismatchDowngradedToPass.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'outcome_mismatch',
      status: 200,
    })

    const matchedReturnedIncident = makeHarness(12, {
      intercept: () =>
        jsonResponse({
          ok: true,
          objectGeneration: 5,
          outcome: 'incident_recorded',
          deduplicated: false,
        }),
    })
    await expect(
      matchedReturnedIncident.client.report({
        ...matchedReturnedIncident.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 5,
        sessionId: matchedReturnedIncident.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'outcome_mismatch',
      status: 200,
    })

    const incompleteReturned200 = makeHarness(13, {
      intercept: () =>
        jsonResponse({
          ok: true,
          objectGeneration: 5,
          outcome: 'passed',
          deduplicated: false,
        }),
    })
    await expect(
      incompleteReturned200.client.report({
        ...incompleteReturned200.fixture.binding,
        localComparison: 'incomplete',
        objectGeneration: 5,
        sessionId: incompleteReturned200.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'outcome_mismatch',
      status: 200,
    })
  })

  it('fails closed on invalid inputs, contradictory evidence, and forbidden sensitive fields without touching network', async () => {
    const h = makeHarness(20)
    const valid = {
      ...h.fixture.binding,
      localComparison: 'matched' as const,
      objectGeneration: 2,
      sessionId: h.fixture.readSessionId,
    }

    for (const forbidden of [
      { plaintext: 'secret-note' },
      { fingerprint: 'sha256:abcd' },
      { accountKey: encodeBase64Url(new Uint8Array(32).fill(9)) },
      { key: 'secret-key' },
      { blob: h.fixture.blob },
      { accountId: h.fixture.accountId },
      {
        handle: makeProbeHandle(
          h.fixture.binding.attemptId,
          h.fixture.binding.probeObjectToken
        ),
      },
      { verified: true },
      { probePassed: true },
      { checksumMatched: true },
      { cleanupConfirmed: true },
    ]) {
      await expect(
        h.client.report({
          ...valid,
          ...forbidden,
        } as Parameters<typeof h.client.report>[0])
      ).rejects.toMatchObject({
        code: 'invalid_request',
        reason: 'unexpected_fields',
      })
    }

    await expect(
      h.client.report({
        ...valid,
        migrationVersion: 1 as unknown as 2,
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'unsupported_migration_version',
    })

    await expect(
      h.client.report({
        ...valid,
        objectGeneration: 0,
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'invalid_object_generation',
    })

    await expect(
      h.client.report({
        ...h.fixture.binding,
        localComparison: 'matched',
        sessionId: h.fixture.readSessionId,
      } as Parameters<typeof h.client.report>[0])
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'invalid_object_generation',
    })

    await expect(
      h.client.report({
        ...h.fixture.binding,
        localComparison: 'mismatch',
        sessionId: h.fixture.readSessionId,
      } as Parameters<typeof h.client.report>[0])
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'invalid_object_generation',
    })

    await expect(
      h.client.report({
        ...valid,
        sessionId: 'not-canonical-session',
      })
    ).rejects.toMatchObject({ code: 'invalid_session' })

    const contradictoryOutcomes: unknown[] = [
      null,
      undefined,
      {},
      {
        status: 'pass',
        cleanup: 'cleanup_failed',
        objectGeneration: 1,
        checksumMatched: true,
        cleanupConfirmed: false,
        reason: 'ok',
      },
      {
        status: 'pass',
        cleanup: 'cleaned',
        objectGeneration: 1,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'ok',
      },
      {
        status: 'pass',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'ok',
      },
      {
        status: 'fail',
        cleanup: 'not_created',
        objectGeneration: 1,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'mismatch',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'decrypt_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 1,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'mismatch',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 1,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'mismatch',
      },
      {
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'skipped',
      },
      {
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'skipped',
      },
      {
        status: 'incomplete',
        cleanup: 'cleanup_failed',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'skipped',
      },
      {
        status: 'incomplete',
        cleanup: 'not_created',
        objectGeneration: 1,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'skipped',
      },
      {
        status: 'fail',
        cleanup: 'not_created',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'skipped',
      },
      {
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'recovery_attempt_required',
      },
      {
        status: 'incomplete',
        cleanup: 'not_created',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: false,
        reason: 'recovery_attempt_required',
      },
      {
        status: 'fail',
        cleanup: 'cleanup_failed',
        objectGeneration: null,
        checksumMatched: true,
        cleanupConfirmed: false,
        reason: 'cleanup_failed',
      },
      {
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 1,
        checksumMatched: false,
        cleanupConfirmed: true,
        reason: 'put_failed',
      },
      {
        status: 'pass',
        cleanup: 'cleaned',
        objectGeneration: 1,
        checksumMatched: true,
        cleanupConfirmed: true,
        reason: 'ok',
        extraField: true,
      },
    ]

    for (const badOutcome of contradictoryOutcomes) {
      expect(() =>
        buildContinuityProbeReportEvidence({
          ...h.fixture.binding,
          outcome: badOutcome as ContinuityProbeOutcome,
        })
      ).toThrow(ContinuityProbeReportError)

      await expect(
        h.client.reportFromOutcome({
          ...h.fixture.binding,
          outcome: badOutcome as ContinuityProbeOutcome,
          sessionId: h.fixture.readSessionId,
        })
      ).rejects.toMatchObject({ code: 'invalid_evidence' })
    }

    expect(h.resolveSessionBearer).not.toHaveBeenCalled()
    expect(h.server.calls).toHaveLength(0)

    const mutableInput = {
      ...h.fixture.binding,
      localComparison: 'matched' as const,
      objectGeneration: 4,
      sessionId: h.fixture.readSessionId,
    }
    const pending = h.client.report(mutableInput)
    ;(mutableInput as { objectGeneration: number }).objectGeneration = 999
    ;(mutableInput as { localComparison: string }).localComparison = 'mismatch'
    const result = await pending
    expect(result).toEqual({
      objectGeneration: 4,
      outcome: 'passed',
      deduplicated: false,
    })
    expect(h.server.calls[0].parsedBody).toEqual({
      ...h.fixture.binding,
      localComparison: 'matched',
      objectGeneration: 4,
    })

    const validCurrentAttempt = () => ({ ...h.fixture.binding })
    const badConfigs: unknown[] = [
      null,
      {
        baseUrl: BASE_URL,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
      },
      {
        baseUrl: 'http://api.witnesswork.test',
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: `${BASE_URL}?x=1`,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: BASE_URL,
        expectedAccountId: 'bad-id',
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: BASE_URL,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: -1,
        expectedKeyGeneration: 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: BASE_URL,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 0,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: BASE_URL,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        expectedProtocolVersion: 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: BASE_URL,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        timeoutMs: ACCOUNT_TIMEOUT_MS + 1,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
      {
        baseUrl: BASE_URL,
        expectedAccountId: h.fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 1,
        maxRetries: 3,
        resolveSessionBearer: async () => null,
        getActiveIdentity: () => null,
        getCurrentAttempt: validCurrentAttempt,
      },
    ]

    for (const cfg of badConfigs) {
      expect(() =>
        createHttpContinuityProbeReportClient(
          cfg as Parameters<typeof createHttpContinuityProbeReportClient>[0]
        )
      ).toThrow(ContinuityProbeReportError)
    }

    for (const incompleteAttempt of [
      { attemptId: h.fixture.binding.attemptId },
      {
        migrationVersion: 2,
        attemptId: h.fixture.binding.attemptId,
        challenge: h.fixture.binding.challenge,
      },
      {
        migrationVersion: 2,
        attemptId: h.fixture.binding.attemptId,
        probeObjectToken: h.fixture.binding.probeObjectToken,
      },
      {
        attemptId: h.fixture.binding.attemptId,
        challenge: h.fixture.binding.challenge,
        probeObjectToken: h.fixture.binding.probeObjectToken,
      },
      {
        ...h.fixture.binding,
        extra: 'forbidden',
      },
    ]) {
      const partialHarness = makeHarness(21, {
        getCurrentAttempt: () =>
          incompleteAttempt as unknown as ActiveProbeReportAttempt,
      })
      await expect(
        partialHarness.client.report({
          ...partialHarness.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: partialHarness.fixture.readSessionId,
        })
      ).rejects.toMatchObject({ code: 'binding_mismatch' })
      expect(partialHarness.resolveSessionBearer).not.toHaveBeenCalled()
      expect(partialHarness.server.calls).toHaveLength(0)
    }
  })

  it('rejects oversized 1 KiB responses, redirects, non-JSON, malformed bodies, and extra account-continuity fields', async () => {
    const oversizeHeader = makeHarness(30, {
      intercept: () =>
        new Response('{}', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(
              CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes + 1
            ),
          },
        }),
    })
    await expect(
      oversizeHeader.client.report({
        ...oversizeHeader.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: oversizeHeader.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })

    const oversizeStream = makeHarness(31, {
      intercept: () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(600).fill(0x20))
            controller.enqueue(new Uint8Array(600).fill(0x20))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    await expect(
      oversizeStream.client.report({
        ...oversizeStream.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: oversizeStream.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })

    const badContentLength = makeHarness(32, {
      intercept: () =>
        new Response(
          '{"ok":true,"objectGeneration":1,"outcome":"passed","deduplicated":false}',
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'content-length': 'abc',
            },
          }
        ),
    })
    await expect(
      badContentLength.client.report({
        ...badContentLength.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: badContentLength.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })

    const redirect302 = makeHarness(33, {
      intercept: () =>
        new Response('', {
          status: 302,
          headers: { location: 'https://evil.example/steal' },
        }),
    })
    await expect(
      redirect302.client.report({
        ...redirect302.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: redirect302.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'redirect_rejected', status: 302 })

    const htmlResponse = makeHarness(34, {
      intercept: () =>
        new Response('<html>ok</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    })
    await expect(
      htmlResponse.client.report({
        ...htmlResponse.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: htmlResponse.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'unexpected_content_type', status: 200 })

    const status204 = makeHarness(35, {
      intercept: () => new Response(null, { status: 204 }),
    })
    await expect(
      status204.client.report({
        ...status204.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: status204.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'unexpected_status', status: 204 })

    const malformedJson = makeHarness(36, {
      intercept: () =>
        new Response('{"ok":true', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    })
    await expect(
      malformedJson.client.report({
        ...malformedJson.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: malformedJson.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'malformed_response', status: 200 })

    const continuityClaim = makeHarness(37, {
      intercept: () =>
        jsonResponse({
          ok: true,
          objectGeneration: 1,
          outcome: 'passed',
          deduplicated: false,
          verified: true,
        }),
    })
    await expect(
      continuityClaim.client.report({
        ...continuityClaim.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: continuityClaim.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      code: 'invalid_response',
      reason: 'unexpected_fields',
      status: 200,
    })

    const unknownErrorCode = makeHarness(38, {
      maxRetries: 0,
      intercept: () =>
        jsonResponse(
          {
            ok: false,
            error: 'leaked_internal_sql_detail',
            code: 'leaked_internal_sql_detail',
          },
          500
        ),
    })
    await expect(
      unknownErrorCode.client.report({
        ...unknownErrorCode.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: unknownErrorCode.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      status: 500,
      serverCode: null,
    })
  })

  it('refuses stale sessions, account/key/protocol/attempt drift, and post-teardown dispatch', async () => {
    const otherFixture = createSyntheticContinuityProbeFixture(49)

    const wrongAccount = makeHarness(40, {
      getActiveIdentity: () => ({
        accountId: otherFixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
    })
    await expect(
      wrongAccount.client.report({
        ...wrongAccount.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: wrongAccount.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'identity_mismatch' })
    expect(wrongAccount.server.calls).toHaveLength(0)

    const wrongEpoch = makeHarness(41, {
      getActiveIdentity: () => ({
        accountId: wrongEpoch.fixture.accountId,
        keyEpoch: 3,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
    })
    await expect(
      wrongEpoch.client.report({
        ...wrongEpoch.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: wrongEpoch.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'epoch_mismatch' })
    expect(wrongEpoch.server.calls).toHaveLength(0)

    const wrongKeyGen = makeHarness(42, {
      getActiveIdentity: () => ({
        accountId: wrongKeyGen.fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 4,
        protocolVersion: 2,
      }),
    })
    await expect(
      wrongKeyGen.client.report({
        ...wrongKeyGen.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: wrongKeyGen.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'identity_mismatch' })
    expect(wrongKeyGen.server.calls).toHaveLength(0)

    const v1Downgrade = makeHarness(43, {
      getActiveIdentity: () => ({
        accountId: v1Downgrade.fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 1,
      }),
    })
    await expect(
      v1Downgrade.client.report({
        ...v1Downgrade.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: v1Downgrade.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'protocol_mismatch' })
    expect(v1Downgrade.server.calls).toHaveLength(0)

    const unacceptedSession = makeHarness(44, {
      readSessionOverride: { sessionAccepted: false },
    })
    await expect(
      unacceptedSession.client.report({
        ...unacceptedSession.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: unacceptedSession.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'session_mismatch' })
    expect(unacceptedSession.server.calls).toHaveLength(0)

    const swappedSession = makeHarness(45, {
      readSessionOverride: { sessionId: otherFixture.readSessionId },
    })
    await expect(
      swappedSession.client.report({
        ...swappedSession.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: swappedSession.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'session_mismatch' })
    expect(swappedSession.server.calls).toHaveLength(0)

    const missingBearer = makeHarness(46, {
      readSessionOverride: null,
    })
    await expect(
      missingBearer.client.report({
        ...missingBearer.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: missingBearer.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'session_unavailable' })
    expect(missingBearer.server.calls).toHaveLength(0)

    const staleAttempt = makeHarness(47, {
      getCurrentAttempt: () => ({ ...otherFixture.binding }),
    })
    await expect(
      staleAttempt.client.report({
        ...staleAttempt.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: staleAttempt.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'attempt_mismatch' })
    expect(staleAttempt.server.calls).toHaveLength(0)

    let activeAttempt: ActiveProbeReportAttempt | null = null
    const driftDuringBearer = makeHarness(48, {
      getCurrentAttempt: () => activeAttempt,
      resolveSessionBearer: async ({ sessionId }) => {
        activeAttempt = { ...otherFixture.binding }
        return {
          sessionId,
          accountId: driftDuringBearer.fixture.accountId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
          authorization: 'Bearer drift_token',
        }
      },
    })
    activeAttempt = { ...driftDuringBearer.fixture.binding }
    await expect(
      driftDuringBearer.client.report({
        ...driftDuringBearer.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: driftDuringBearer.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'attempt_mismatch' })
    expect(driftDuringBearer.server.calls).toHaveLength(0)

    const preDisposed = makeHarness(50)
    preDisposed.client.dispose()
    expect(preDisposed.client.isDisposed).toBe(true)
    await expect(
      preDisposed.client.report({
        ...preDisposed.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: preDisposed.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'client_disposed' })
    expect(preDisposed.resolveSessionBearer).not.toHaveBeenCalled()
    expect(preDisposed.server.calls).toHaveLength(0)

    const disposeMidFlight = makeHarness(51, {
      maxRetries: 1,
      intercept: (_call) =>
        new Promise((_resolve, reject) => {
          disposeMidFlight.client.dispose()
          reject(new DOMException('Aborted', 'AbortError'))
        }),
    })
    await expect(
      disposeMidFlight.client.report({
        ...disposeMidFlight.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: disposeMidFlight.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'client_disposed' })
    expect(disposeMidFlight.server.calls).toHaveLength(1)

    let activeKeyGen = 3
    const driftInFlight = makeHarness(52, {
      getActiveIdentity: () => ({
        accountId: driftInFlight.fixture.accountId,
        keyEpoch: 2,
        keyGeneration: activeKeyGen,
        protocolVersion: 2,
      }),
      intercept: () => {
        activeKeyGen = 4
        return jsonResponse({
          ok: true,
          objectGeneration: 1,
          outcome: 'passed',
          deduplicated: false,
        })
      },
    })
    await expect(
      driftInFlight.client.report({
        ...driftInFlight.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: driftInFlight.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'identity_mismatch' })
  })

  it('preserves bounded retries on transient failures, rechecks session on retry, and never retries disabled or client errors', async () => {
    const transientRetry = makeHarness(60, {
      maxRetries: 1,
      intercept: (_call, attempt) => {
        if (attempt === 1) {
          return jsonResponse(
            { ok: false, error: 'unavailable', code: 'unavailable' },
            503
          )
        }
        return jsonResponse({
          ok: true,
          objectGeneration: 6,
          outcome: 'passed',
          deduplicated: true,
        })
      },
    })
    const recovered = await transientRetry.client.report({
      ...transientRetry.fixture.binding,
      localComparison: 'matched',
      objectGeneration: 6,
      sessionId: transientRetry.fixture.readSessionId,
    })
    expect(recovered).toEqual({
      objectGeneration: 6,
      outcome: 'passed',
      deduplicated: true,
    })
    expect(transientRetry.server.count).toBe(2)

    const disabledNoRetry = makeHarness(61, {
      maxRetries: 2,
      retryMaxDelayMs: 10_000,
      intercept: () =>
        jsonResponse(
          {
            ok: false,
            error: 'disabled',
            code: 'disabled',
            retryAfter: 60,
          },
          503,
          { 'retry-after': '60' }
        ),
    })
    await expect(
      disabledNoRetry.client.report({
        ...disabledNoRetry.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: disabledNoRetry.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      status: 503,
      serverCode: 'disabled',
    })
    expect(disabledNoRetry.server.count).toBe(1)

    let activeEpoch = 2
    const retryDrift = makeHarness(62, {
      maxRetries: 1,
      getActiveIdentity: () => ({
        accountId: retryDrift.fixture.accountId,
        keyEpoch: activeEpoch,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
      intercept: (_call, attempt) => {
        if (attempt === 1) {
          activeEpoch = 3
          return jsonResponse(
            { ok: false, error: 'unavailable', code: 'unavailable' },
            503
          )
        }
        return null
      },
    })
    await expect(
      retryDrift.client.report({
        ...retryDrift.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: retryDrift.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'epoch_mismatch' })
    expect(retryDrift.server.count).toBe(1)

    const networkFailure = makeHarness(63, {
      maxRetries: 1,
      intercept: () => {
        throw new TypeError('Network request failed')
      },
    })
    await expect(
      networkFailure.client.report({
        ...networkFailure.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: networkFailure.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      kind: 'offline',
      status: null,
    })
    expect(networkFailure.server.count).toBe(2)

    const fixture = createSyntheticContinuityProbeFixture(64)
    const slowClient = createHttpContinuityProbeReportClient({
      baseUrl: BASE_URL,
      expectedAccountId: fixture.accountId,
      expectedKeyEpoch: 2,
      expectedKeyGeneration: 3,
      timeoutMs: 20,
      maxRetries: 0,
      getActiveIdentity: () => ({
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
      getCurrentAttempt: () => ({ ...fixture.binding }),
      resolveSessionBearer: async ({ sessionId }) => ({
        sessionId,
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
        authorization: 'Bearer slow_report_token',
      }),
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true }
          )
        }),
    })
    await expect(
      slowClient.report({
        ...fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: fixture.readSessionId,
      })
    ).rejects.toMatchObject({ name: 'HttpError', kind: 'timeout' })

    const controller = new AbortController()
    controller.abort()
    const aborted = makeHarness(65, { signal: controller.signal })
    await expect(
      aborted.client.report({
        ...aborted.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: aborted.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ name: 'HttpError', kind: 'cancelled' })
    expect(aborted.server.calls).toHaveLength(0)
  })

  it('integrates with 426 upgrade_required, paused guard, and bearer-resolver 426 without retrying', async () => {
    const onUpgradeRequired = vi.fn()
    const upgrade426 = makeHarness(70, {
      maxRetries: 2,
      onUpgradeRequired,
      intercept: () =>
        jsonResponse(
          {
            ok: false,
            error: 'upgrade_required',
            code: 'upgrade_required',
          },
          426
        ),
    })

    let caught: unknown
    try {
      await upgrade426.client.report({
        ...upgrade426.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: upgrade426.fixture.readSessionId,
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(AccountSessionError)
    expect(caught).toBeInstanceOf(HttpError)
    expect((caught as AccountSessionError).failure).toBe('upgrade')
    expect((caught as AccountSessionError).status).toBe(426)
    expect(sessionFailureFor(caught)).toBe('updateRequired')
    expect(bearerFailure(caught, [])).toMatchObject({
      code: 'upgrade_required',
      status: 426,
    })
    expect(onUpgradeRequired).toHaveBeenCalledTimes(1)
    expect(upgrade426.server.calls).toHaveLength(1)

    const pausedUpgrade = vi.fn()
    const pausedHarness = makeHarness(71, {
      paused: () => true,
      onUpgradeRequired: pausedUpgrade,
    })
    await expect(
      pausedHarness.client.report({
        ...pausedHarness.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: pausedHarness.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'AccountSessionError',
      failure: 'upgrade',
      status: 426,
    })
    expect(pausedHarness.server.calls).toHaveLength(0)
    expect(pausedUpgrade).not.toHaveBeenCalled()

    const resolverUpgrade = vi.fn()
    const resolver426 = makeHarness(72, {
      onUpgradeRequired: resolverUpgrade,
      resolveSessionBearer: async () => {
        throw new HttpError('client', 426, 'upgrade_required')
      },
    })
    await expect(
      resolver426.client.report({
        ...resolver426.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: resolver426.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'AccountSessionError',
      failure: 'upgrade',
      status: 426,
    })
    expect(resolverUpgrade).toHaveBeenCalledTimes(1)
    expect(resolver426.server.calls).toHaveLength(0)

    for (const rejection of [
      () => new HttpError('client', 426, 'upgrade_required'),
      () =>
        new AccountSessionError('upgrade', {
          status: 426,
          serverCode: 'upgrade_required',
        }),
      () => new HttpError('server', 503, 'unavailable'),
      () => new HttpError('offline'),
    ]) {
      let rejectBearer!: (err: Error) => void
      let started!: () => void
      const waitStarted = new Promise<void>((resolve) => {
        started = resolve
      })
      let externalDisposed = false
      const disposedUpgrade = vi.fn()
      const disposedResolver = makeHarness(73, {
        maxRetries: 2,
        isDisposed: () => externalDisposed,
        onUpgradeRequired: disposedUpgrade,
        resolveSessionBearer: () =>
          new Promise((_resolve, reject) => {
            rejectBearer = reject
            started()
          }),
      })

      const run = disposedResolver.client
        .report({
          ...disposedResolver.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: disposedResolver.fixture.readSessionId,
        })
        .catch((error: unknown) => error)

      await waitStarted
      externalDisposed = true
      rejectBearer(rejection())

      const caughtError = await run
      expect(caughtError).toMatchObject({
        name: 'ContinuityProbeReportError',
        code: 'client_disposed',
      })
      expect(disposedUpgrade).not.toHaveBeenCalled()
      expect(disposedResolver.resolveSessionBearer).toHaveBeenCalledTimes(1)
      expect(disposedResolver.server.calls).toHaveLength(0)
    }

    let rejectAfterDisposeMethod!: (err: Error) => void
    let startedDisposeMethod!: () => void
    const waitDisposeMethod = new Promise<void>((resolve) => {
      startedDisposeMethod = resolve
    })
    const disposeMethodUpgrade = vi.fn()
    const disposedViaMethod = makeHarness(74, {
      maxRetries: 2,
      onUpgradeRequired: disposeMethodUpgrade,
      resolveSessionBearer: () =>
        new Promise((_resolve, reject) => {
          rejectAfterDisposeMethod = reject
          startedDisposeMethod()
        }),
    })
    const runDisposeMethod = disposedViaMethod.client
      .report({
        ...disposedViaMethod.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: disposedViaMethod.fixture.readSessionId,
      })
      .catch((error: unknown) => error)
    await waitDisposeMethod
    disposedViaMethod.client.dispose()
    rejectAfterDisposeMethod(new HttpError('client', 426, 'upgrade_required'))
    expect(await runDisposeMethod).toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'client_disposed',
    })
    expect(disposeMethodUpgrade).not.toHaveBeenCalled()
    expect(disposedViaMethod.resolveSessionBearer).toHaveBeenCalledTimes(1)
    expect(disposedViaMethod.server.calls).toHaveLength(0)
  })

  it.each(['identity', 'attempt', 'paused', 'disposed', 'abort'] as const)(
    'revalidates %s synchronously after bearer resolution before baseFetch on initial and retry attempts',
    async (kind) => {
      for (const onRetry of [false, true]) {
        const abortController = new AbortController()
        let attemptSeen = 0
        let releaseBearer!: () => void
        let bearerPending!: () => void
        const waitForBearer = new Promise<void>((resolve) => {
          bearerPending = resolve
        })
        let alive = true

        const h = makeHarness(onRetry ? 85 : 80, {
          maxRetries: onRetry ? 1 : 0,
          signal: kind === 'abort' ? abortController.signal : undefined,
          resolveSessionBearer: ({ sessionId }) => {
            attemptSeen += 1
            if (onRetry && attemptSeen === 1) {
              return Promise.resolve({
                sessionId,
                accountId: h.fixture.accountId,
                keyEpoch: 2,
                keyGeneration: 3,
                protocolVersion: 2,
                sessionAccepted: true,
                authorization: `Bearer ${h.readToken}`,
              })
            }
            return new Promise((resolve) => {
              releaseBearer = () =>
                resolve({
                  sessionId,
                  accountId: h.fixture.accountId,
                  keyEpoch: 2,
                  keyGeneration: 3,
                  protocolVersion: 2,
                  sessionAccepted: true,
                  authorization: `Bearer ${h.readToken}`,
                })
              bearerPending()
            })
          },
          intercept: (_call, count) =>
            onRetry && count === 1
              ? jsonResponse(
                  { ok: false, error: 'unavailable', code: 'unavailable' },
                  503
                )
              : null,
          getActiveIdentity: () =>
            !alive && kind === 'identity'
              ? null
              : {
                  accountId: h.fixture.accountId,
                  keyEpoch: 2,
                  keyGeneration: 3,
                  protocolVersion: 2,
                  sessionAccepted: true,
                },
          getCurrentAttempt: () =>
            !alive && kind === 'attempt' ? null : { ...h.fixture.binding },
          paused: () => !alive && kind === 'paused',
        })

        const run = h.client
          .report({
            ...h.fixture.binding,
            localComparison: 'mismatch',
            objectGeneration: 1,
            sessionId: h.fixture.readSessionId,
          })
          .catch((error: unknown) => error)

        await waitForBearer
        releaseBearer()
        queueMicrotask(() => {
          alive = false
          if (kind === 'disposed') h.client.dispose()
          if (kind === 'abort') abortController.abort()
        })

        const caught = await run
        expect(h.server.calls.length).toBe(onRetry ? 1 : 0)
        if (kind === 'identity') {
          expect(caught).toMatchObject({
            name: 'ContinuityProbeReportError',
            code: 'identity_mismatch',
          })
        } else if (kind === 'attempt') {
          expect(caught).toMatchObject({
            name: 'ContinuityProbeReportError',
            code: 'attempt_mismatch',
          })
        } else if (kind === 'paused') {
          expect(caught).toBeInstanceOf(AccountSessionError)
          expect(caught).toMatchObject({
            failure: 'upgrade',
            status: 426,
            serverCode: 'upgrade_required',
          })
        } else if (kind === 'disposed') {
          expect(caught).toMatchObject({
            name: 'ContinuityProbeReportError',
            code: 'client_disposed',
          })
        } else {
          expect(caught).toMatchObject({
            name: 'HttpError',
            kind: 'cancelled',
          })
        }
      }
    }
  )

  it('enforces bound session validation, non-stream response caps, and zero sensitive evidence leakage', async () => {
    const otherFixture = createSyntheticContinuityProbeFixture(99)

    const unacceptedActive = makeHarness(90, {
      getActiveIdentity: () => ({
        accountId: unacceptedActive.fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: false,
      }),
    })
    await expect(
      unacceptedActive.client.report({
        ...unacceptedActive.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: unacceptedActive.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'session_mismatch' })
    expect(unacceptedActive.server.calls).toHaveLength(0)

    for (const badAuth of [
      'Basic dXNlcjpwYXNz',
      'Bearer ',
      'Bearer tok\r\nX-Injected: 1',
      `Bearer ${'a'.repeat(4097)}`,
    ]) {
      const badBearer = makeHarness(91, {
        readSessionOverride: { authorization: badAuth },
      })
      await expect(
        badBearer.client.report({
          ...badBearer.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: badBearer.fixture.readSessionId,
        })
      ).rejects.toMatchObject({ code: 'session_unavailable' })
      expect(badBearer.server.calls).toHaveLength(0)
    }

    for (const override of [
      { accountId: otherFixture.accountId, expected: 'identity_mismatch' },
      { keyEpoch: 9, expected: 'epoch_mismatch' },
      { keyGeneration: 9, expected: 'identity_mismatch' },
      { protocolVersion: 1, expected: 'protocol_mismatch' },
    ] as const) {
      const mismatchedBearer = makeHarness(92, {
        readSessionOverride: override,
      })
      await expect(
        mismatchedBearer.client.report({
          ...mismatchedBearer.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: mismatchedBearer.fixture.readSessionId,
        })
      ).rejects.toMatchObject({ code: override.expected })
      expect(mismatchedBearer.server.calls).toHaveLength(0)
    }

    const nonStreamArrayBufferTooLarge = makeHarness(93, {
      intercept: () =>
        ({
          status: 200,
          type: 'basic',
          redirected: false,
          url: `${BASE_URL}${CONTINUITY_PROBE_REPORT_PATH}`,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: null,
          arrayBuffer: async () =>
            new Uint8Array(
              CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes + 1
            ).fill(0x20).buffer,
        }) as unknown as Response,
    })
    await expect(
      nonStreamArrayBufferTooLarge.client.report({
        ...nonStreamArrayBufferTooLarge.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: nonStreamArrayBufferTooLarge.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })

    const nonStreamTextOnlyTooLarge = makeHarness(94, {
      intercept: () =>
        ({
          status: 200,
          type: 'basic',
          redirected: false,
          url: `${BASE_URL}${CONTINUITY_PROBE_REPORT_PATH}`,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: null,
          text: async () => '😀'.repeat(257),
        }) as unknown as Response,
    })
    await expect(
      nonStreamTextOnlyTooLarge.client.report({
        ...nonStreamTextOnlyTooLarge.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: nonStreamTextOnlyTooLarge.fixture.readSessionId,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })

    const nonStreamValid = makeHarness(95, {
      intercept: () => {
        const payload = utf8(
          JSON.stringify({
            ok: true,
            objectGeneration: 8,
            outcome: 'passed',
            deduplicated: false,
          })
        )
        return {
          status: 200,
          type: 'basic',
          redirected: false,
          url: `${BASE_URL}${CONTINUITY_PROBE_REPORT_PATH}`,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: null,
          arrayBuffer: async () => payload.buffer.slice(0),
        } as unknown as Response
      },
    })
    expect(
      await nonStreamValid.client.report({
        ...nonStreamValid.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 8,
        sessionId: nonStreamValid.fixture.readSessionId,
      })
    ).toEqual({
      objectGeneration: 8,
      outcome: 'passed',
      deduplicated: false,
    })

    const onUpgradeRequired = vi.fn()
    const oversizedNonStream426 = makeHarness(96, {
      onUpgradeRequired,
      intercept: () =>
        ({
          status: 426,
          type: 'basic',
          redirected: false,
          url: `${BASE_URL}${CONTINUITY_PROBE_REPORT_PATH}`,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: null,
          arrayBuffer: async () => new Uint8Array(2048).fill(0x78).buffer,
        }) as unknown as Response,
    })
    await expect(
      oversizedNonStream426.client.report({
        ...oversizedNonStream426.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: oversizedNonStream426.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'AccountSessionError',
      failure: 'upgrade',
      status: 426,
      serverCode: 'upgrade_required',
    })
    expect(onUpgradeRequired).toHaveBeenCalledTimes(1)

    const sensitiveLeakCheck = makeHarness(97, {
      maxRetries: 0,
      intercept: () =>
        jsonResponse(
          {
            ok: false,
            error: `leak_${sensitiveLeakCheck.fixture.accountId}_${sensitiveLeakCheck.readToken}`,
            code: `leak_${sensitiveLeakCheck.fixture.binding.challenge}`,
          },
          500
        ),
    })
    const secrets = [
      sensitiveLeakCheck.fixture.accountId,
      sensitiveLeakCheck.fixture.readSessionId,
      sensitiveLeakCheck.fixture.binding.attemptId,
      sensitiveLeakCheck.fixture.binding.challenge,
      sensitiveLeakCheck.fixture.binding.probeObjectToken,
      sensitiveLeakCheck.readToken,
    ]
    const leakedError = await sensitiveLeakCheck.client
      .report({
        ...sensitiveLeakCheck.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: sensitiveLeakCheck.fixture.readSessionId,
      })
      .catch((error: unknown) => error)
    const serialized = `${String(leakedError)} ${JSON.stringify(leakedError)}`
    for (const secret of secrets) {
      expect(serialized).not.toContain(secret)
    }
  })

  it.each(['headers', 'body', 'overflow'] as const)(
    'bounds waits for %s and ignores late upgrade responses',
    async (phase) => {
      vi.useFakeTimers()
      try {
        const onUpgradeRequired = vi.fn()
        const cancel = vi.fn(() => new Promise<void>(() => {}))
        let respond!: (response: Response) => void
        const delayed = new Promise<Response>((resolve) => {
          respond = resolve
        })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            if (phase === 'overflow') controller.enqueue(new Uint8Array(9000))
          },
          cancel,
        })
        const h = makeHarness(120, {
          maxRetries: 0,
          timeoutMs: 25,
          onUpgradeRequired,
          intercept: () =>
            phase === 'headers'
              ? delayed
              : new Response(stream, {
                  status: phase === 'body' ? 426 : 200,
                  headers: { 'content-type': 'application/json' },
                }),
        })
        const settled = vi.fn()
        const request = h.client
          .report({
            ...h.fixture.binding,
            localComparison: 'matched',
            objectGeneration: 1,
            sessionId: h.fixture.readSessionId,
          })
          .then(settled, settled)
        await vi.advanceTimersByTimeAsync(26)
        expect(h.server.calls).toHaveLength(1)
        const finishedByDeadline = settled.mock.calls.length
        if (phase === 'headers') respond(new Response(stream, { status: 426 }))
        await vi.advanceTimersByTimeAsync(0)
        expect(finishedByDeadline).toBe(1)
        await request
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining(
            phase === 'overflow'
              ? { code: 'response_too_large' }
              : { kind: 'timeout' }
          )
        )
        expect(onUpgradeRequired).not.toHaveBeenCalled()
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(stream.locked).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it.each(['abort', 'dispose', 'external'] as const)(
    'stops a pending 426 body on %s without an upgrade callback or retry',
    async (mode) => {
      vi.useFakeTimers()
      try {
        const controller = new AbortController()
        let disposed = false
        const cancel = vi.fn(async () => {
          throw new Error('cleanup failed')
        })
        const stream = new ReadableStream<Uint8Array>({ cancel })
        const onUpgradeRequired = vi.fn()
        const h = makeHarness(121, {
          maxRetries: 2,
          timeoutMs: 100,
          retryBaseDelayMs: 500,
          retryMaxDelayMs: 500,
          onUpgradeRequired,
          isDisposed: () => disposed,
          signal: controller.signal,
          intercept: () => new Response(stream, { status: 426 }),
        })
        const settled = vi.fn()
        const request = h.client
          .report({
            ...h.fixture.binding,
            localComparison: 'matched',
            objectGeneration: 1,
            sessionId: h.fixture.readSessionId,
          })
          .then(settled, settled)
        await vi.advanceTimersByTimeAsync(1)
        expect(stream.locked).toBe(true)
        if (mode === 'abort') controller.abort()
        else if (mode === 'dispose') h.client.dispose()
        else disposed = true
        await vi.advanceTimersByTimeAsync(mode === 'external' ? 100 : 0)
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining(
            mode === 'abort'
              ? { kind: 'cancelled' }
              : { code: 'client_disposed' }
          )
        )
        await request
        expect(h.server.calls).toHaveLength(1)
        expect(h.resolveSessionBearer).toHaveBeenCalledTimes(1)
        expect(cancel).toHaveBeenCalledTimes(1)
        expect(stream.locked).toBe(false)
        expect(onUpgradeRequired).not.toHaveBeenCalled()
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('bounds never-settling resolveSessionBearer on timeout, abort, and disposal without stale fetch, retry, upgrade callback, listener leaks, or unhandled rejections', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      let lateRejectTimeout!: (error: Error) => void
      const timeoutUpgrade = vi.fn()
      const hungTimeout = makeHarness(100, {
        timeoutMs: 25,
        maxRetries: 0,
        onUpgradeRequired: timeoutUpgrade,
        resolveSessionBearer: () =>
          new Promise((_resolve, reject) => {
            lateRejectTimeout = reject
          }),
      })
      await expect(
        hungTimeout.client.report({
          ...hungTimeout.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: hungTimeout.fixture.readSessionId,
        })
      ).rejects.toMatchObject({
        name: 'HttpError',
        kind: 'timeout',
        status: null,
        serverCode: null,
      })
      expect(hungTimeout.resolveSessionBearer).toHaveBeenCalledTimes(1)
      expect(hungTimeout.server.calls).toHaveLength(0)
      expect(timeoutUpgrade).not.toHaveBeenCalled()
      lateRejectTimeout(new HttpError('client', 426, 'upgrade_required'))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(hungTimeout.server.calls).toHaveLength(0)
      expect(timeoutUpgrade).not.toHaveBeenCalled()

      let lateResolveFirstTry!: (session: ResolvedProbeBearerSession) => void
      const retryUpgrade = vi.fn()
      let resolverCalls = 0
      const retryAfterHung = makeHarness(101, {
        timeoutMs: 25,
        maxRetries: 1,
        onUpgradeRequired: retryUpgrade,
        resolveSessionBearer: ({ sessionId }) => {
          resolverCalls += 1
          if (resolverCalls === 1) {
            return new Promise((resolve) => {
              lateResolveFirstTry = resolve
            })
          }
          return Promise.resolve({
            sessionId,
            accountId: retryAfterHung.fixture.accountId,
            keyEpoch: 2,
            keyGeneration: 3,
            protocolVersion: 2,
            sessionAccepted: true,
            authorization: `Bearer ${retryAfterHung.readToken}`,
          })
        },
      })
      const recovered = await retryAfterHung.client.report({
        ...retryAfterHung.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 4,
        sessionId: retryAfterHung.fixture.readSessionId,
      })
      expect(recovered).toEqual({
        objectGeneration: 4,
        outcome: 'passed',
        deduplicated: false,
      })
      expect(retryAfterHung.resolveSessionBearer).toHaveBeenCalledTimes(2)
      expect(retryAfterHung.server.calls).toHaveLength(1)
      lateResolveFirstTry({
        sessionId: retryAfterHung.fixture.readSessionId,
        accountId: retryAfterHung.fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
        authorization: `Bearer ${retryAfterHung.readToken}`,
      })
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(retryAfterHung.server.calls).toHaveLength(1)
      expect(retryUpgrade).not.toHaveBeenCalled()

      for (const mode of ['clientSignal', 'callSignal'] as const) {
        const controller = new AbortController()
        const addSpy = vi.spyOn(controller.signal, 'addEventListener')
        const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')
        let started!: () => void
        const waitStarted = new Promise<void>((resolve) => {
          started = resolve
        })
        let lateRejectAbort!: (error: Error) => void
        const abortUpgrade = vi.fn()
        const abortHarness = makeHarness(mode === 'clientSignal' ? 102 : 103, {
          timeoutMs: 10_000,
          maxRetries: 2,
          signal: mode === 'clientSignal' ? controller.signal : undefined,
          onUpgradeRequired: abortUpgrade,
          resolveSessionBearer: () =>
            new Promise((_resolve, reject) => {
              lateRejectAbort = reject
              started()
            }),
        })
        const run = abortHarness.client
          .report({
            ...abortHarness.fixture.binding,
            localComparison: 'matched',
            objectGeneration: 1,
            sessionId: abortHarness.fixture.readSessionId,
            ...(mode === 'callSignal' ? { signal: controller.signal } : {}),
          })
          .catch((error: unknown) => error)

        await waitStarted
        controller.abort()

        expect(await run).toMatchObject({
          name: 'HttpError',
          kind: 'cancelled',
          status: null,
          serverCode: null,
        })
        expect(abortHarness.resolveSessionBearer).toHaveBeenCalledTimes(1)
        expect(abortHarness.server.calls).toHaveLength(0)
        expect(abortUpgrade).not.toHaveBeenCalled()
        expect(addSpy).toHaveBeenCalledTimes(1)
        expect(removeSpy).toHaveBeenCalledTimes(1)

        lateRejectAbort(new HttpError('client', 426, 'upgrade_required'))
        await new Promise((resolve) => setTimeout(resolve, 10))
        expect(abortHarness.server.calls).toHaveLength(0)
        expect(abortUpgrade).not.toHaveBeenCalled()
      }

      const normalSignalController = new AbortController()
      const normalAddSpy = vi.spyOn(
        normalSignalController.signal,
        'addEventListener'
      )
      const normalRemoveSpy = vi.spyOn(
        normalSignalController.signal,
        'removeEventListener'
      )
      const normalHarness = makeHarness(104, {
        signal: normalSignalController.signal,
      })
      await expect(
        normalHarness.client.report({
          ...normalHarness.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 2,
          sessionId: normalHarness.fixture.readSessionId,
        })
      ).resolves.toEqual({
        objectGeneration: 2,
        outcome: 'passed',
        deduplicated: false,
      })
      expect(normalAddSpy).toHaveBeenCalledTimes(1)
      expect(normalRemoveSpy).toHaveBeenCalledTimes(1)

      let disposeStarted!: () => void
      const waitDisposeStarted = new Promise<void>((resolve) => {
        disposeStarted = resolve
      })
      let lateRejectDispose!: (error: Error) => void
      const disposeUpgrade = vi.fn()
      const disposeHarness = makeHarness(105, {
        timeoutMs: 10_000,
        maxRetries: 2,
        onUpgradeRequired: disposeUpgrade,
        resolveSessionBearer: () =>
          new Promise((_resolve, reject) => {
            lateRejectDispose = reject
            disposeStarted()
          }),
      })
      const disposeRun = disposeHarness.client
        .report({
          ...disposeHarness.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: disposeHarness.fixture.readSessionId,
        })
        .catch((error: unknown) => error)
      await waitDisposeStarted
      disposeHarness.client.dispose()
      expect(await disposeRun).toMatchObject({
        name: 'ContinuityProbeReportError',
        code: 'client_disposed',
      })
      expect(disposeHarness.resolveSessionBearer).toHaveBeenCalledTimes(1)
      expect(disposeHarness.server.calls).toHaveLength(0)
      expect(disposeUpgrade).not.toHaveBeenCalled()
      lateRejectDispose(new HttpError('client', 426, 'upgrade_required'))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(disposeHarness.server.calls).toHaveLength(0)
      expect(disposeUpgrade).not.toHaveBeenCalled()

      let extDisposed = false
      let extStarted!: () => void
      const waitExtStarted = new Promise<void>((resolve) => {
        extStarted = resolve
      })
      let lateRejectExt!: (error: Error) => void
      const extUpgrade = vi.fn()
      const extDisposeHarness = makeHarness(106, {
        timeoutMs: 25,
        maxRetries: 2,
        isDisposed: () => extDisposed,
        onUpgradeRequired: extUpgrade,
        resolveSessionBearer: () =>
          new Promise((_resolve, reject) => {
            lateRejectExt = reject
            extStarted()
          }),
      })
      const extRun = extDisposeHarness.client
        .report({
          ...extDisposeHarness.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 1,
          sessionId: extDisposeHarness.fixture.readSessionId,
        })
        .catch((error: unknown) => error)
      await waitExtStarted
      extDisposed = true
      expect(await extRun).toMatchObject({
        name: 'ContinuityProbeReportError',
        code: 'client_disposed',
      })
      expect(extDisposeHarness.resolveSessionBearer).toHaveBeenCalledTimes(1)
      expect(extDisposeHarness.server.calls).toHaveLength(0)
      expect(extUpgrade).not.toHaveBeenCalled()
      lateRejectExt(new Error('late_bearer_failure'))
      await new Promise((resolve) => setTimeout(resolve, 10))

      const sharedFixture = createSyntheticContinuityProbeFixture(107)
      let resolveShared!: (session: ResolvedProbeBearerSession) => void
      const sharedPromise = new Promise<ResolvedProbeBearerSession>(
        (resolve) => {
          resolveShared = resolve
        }
      )
      const sharedResolver = vi.fn(() => sharedPromise)
      const sharedToken = 'syn_shared_report_token'
      const sharedServer = createMockReportServer({
        writeToken: sharedToken,
        readToken: sharedToken,
      })
      const sharedController = new AbortController()
      const makeSharedClient = (signal?: AbortSignal) =>
        createHttpContinuityProbeReportClient({
          baseUrl: BASE_URL,
          expectedAccountId: sharedFixture.accountId,
          expectedKeyEpoch: 2,
          expectedKeyGeneration: 3,
          resolveSessionBearer: sharedResolver,
          getActiveIdentity: () => ({
            accountId: sharedFixture.accountId,
            keyEpoch: 2,
            keyGeneration: 3,
            protocolVersion: 2,
            sessionAccepted: true,
          }),
          getCurrentAttempt: () => ({ ...sharedFixture.binding }),
          fetchImpl: sharedServer.fetchImpl,
          signal,
          timeoutMs: 10_000,
          maxRetries: 0,
        })
      const cancelledClient = makeSharedClient(sharedController.signal)
      const survivingClient = makeSharedClient()

      const cancelledRun = cancelledClient
        .report({
          ...sharedFixture.binding,
          localComparison: 'matched',
          objectGeneration: 3,
          sessionId: sharedFixture.readSessionId,
        })
        .catch((error: unknown) => error)
      const survivingRun = survivingClient.report({
        ...sharedFixture.binding,
        localComparison: 'matched',
        objectGeneration: 3,
        sessionId: sharedFixture.readSessionId,
      })

      await Promise.resolve()
      sharedController.abort()
      expect(await cancelledRun).toMatchObject({
        name: 'HttpError',
        kind: 'cancelled',
      })
      expect(sharedServer.calls).toHaveLength(0)

      resolveShared({
        sessionId: sharedFixture.readSessionId,
        accountId: sharedFixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
        authorization: `Bearer ${sharedToken}`,
      })
      expect(await survivingRun).toEqual({
        objectGeneration: 3,
        outcome: 'passed',
        deduplicated: false,
      })
      expect(sharedResolver).toHaveBeenCalledTimes(2)
      expect(sharedServer.calls).toHaveLength(1)

      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('synchronously verifies attempt, identity, and abort before bearer resolution on retries', async () => {
    let currentAttempt: ActiveProbeReportAttempt | null = null
    const attemptDriftRetry = makeHarness(108, {
      maxRetries: 1,
      getCurrentAttempt: () => currentAttempt,
      intercept: (_call, attempt) => {
        if (attempt === 1) {
          currentAttempt = null
          return jsonResponse(
            { ok: false, error: 'unavailable', code: 'unavailable' },
            503
          )
        }
        return null
      },
    })
    currentAttempt = { ...attemptDriftRetry.fixture.binding }
    await expect(
      attemptDriftRetry.client.report({
        ...attemptDriftRetry.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: attemptDriftRetry.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'attempt_mismatch',
    })
    expect(attemptDriftRetry.resolveSessionBearer).toHaveBeenCalledTimes(1)
    expect(attemptDriftRetry.server.calls).toHaveLength(1)

    const abortController = new AbortController()
    let activeChecks = 0
    const abortAtIdentityCheck = makeHarness(109, {
      maxRetries: 1,
      signal: abortController.signal,
      getActiveIdentity: () => {
        activeChecks += 1
        if (activeChecks === 4) {
          abortController.abort()
        }
        return {
          accountId: abortAtIdentityCheck.fixture.accountId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
        }
      },
    })
    await expect(
      abortAtIdentityCheck.client.report({
        ...abortAtIdentityCheck.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: abortAtIdentityCheck.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'HttpError',
      kind: 'cancelled',
    })
    expect(abortAtIdentityCheck.server.calls).toHaveLength(0)
  })

  it('prefers client_disposed when external isDisposed flips during streaming or non-streaming response overflow', async () => {
    let externalDisposed = false
    let streamCancelled = false
    let pullStep = 0
    const disposeMidOverflowStream = makeHarness(110, {
      maxRetries: 2,
      isDisposed: () => externalDisposed,
      intercept: () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pullStep += 1
            if (pullStep === 1) {
              controller.enqueue(new Uint8Array(600).fill(0x20))
              return
            }
            externalDisposed = true
            controller.enqueue(new Uint8Array(600).fill(0x20))
          },
          cancel() {
            streamCancelled = true
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    await expect(
      disposeMidOverflowStream.client.report({
        ...disposeMidOverflowStream.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: disposeMidOverflowStream.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'client_disposed',
      status: null,
    })
    expect(streamCancelled).toBe(true)
    expect(disposeMidOverflowStream.server.calls).toHaveLength(1)

    let disposedOnCancel = false
    const disposeDuringCancelOverflow = makeHarness(111, {
      maxRetries: 2,
      isDisposed: () => disposedOnCancel,
      intercept: () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new Uint8Array(
                CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes + 64
              ).fill(0x20)
            )
          },
          cancel() {
            disposedOnCancel = true
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    })
    await expect(
      disposeDuringCancelOverflow.client.report({
        ...disposeDuringCancelOverflow.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: disposeDuringCancelOverflow.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'client_disposed',
      status: null,
    })
    expect(disposedOnCancel).toBe(true)
    expect(disposeDuringCancelOverflow.server.calls).toHaveLength(1)

    let nonStreamDisposed = false
    const disposeNonStreamOverflow = makeHarness(112, {
      maxRetries: 2,
      isDisposed: () => nonStreamDisposed,
      intercept: () =>
        ({
          status: 200,
          type: 'basic',
          redirected: false,
          url: `${BASE_URL}${CONTINUITY_PROBE_REPORT_PATH}`,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: null,
          arrayBuffer: async () => {
            nonStreamDisposed = true
            return new Uint8Array(
              CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes + 16
            ).fill(0x20).buffer
          },
        }) as unknown as Response,
    })
    await expect(
      disposeNonStreamOverflow.client.report({
        ...disposeNonStreamOverflow.fixture.binding,
        localComparison: 'matched',
        objectGeneration: 1,
        sessionId: disposeNonStreamOverflow.fixture.readSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeReportError',
      code: 'client_disposed',
      status: null,
    })
    expect(disposeNonStreamOverflow.server.calls).toHaveLength(1)
  })

  it('does not retry 410 attempt_timed_out/gone or 409 stale_attempt/probe_cleanup_incomplete and sanitizes error payloads', async () => {
    const cases: Array<{
      status: 409 | 410
      code: string
      expectedServerCode: string | null
    }> = [
      {
        status: 410,
        code: 'attempt_timed_out',
        expectedServerCode: 'attempt_timed_out',
      },
      {
        status: 410,
        code: 'gone',
        expectedServerCode: 'gone',
      },
      {
        status: 409,
        code: 'stale_attempt',
        expectedServerCode: 'stale_attempt',
      },
      {
        status: 409,
        code: 'probe_cleanup_incomplete',
        expectedServerCode: 'probe_cleanup_incomplete',
      },
      {
        status: 410,
        code: 'internal_expired_secret',
        expectedServerCode: null,
      },
      {
        status: 409,
        code: 'internal_conflict_secret',
        expectedServerCode: null,
      },
    ]

    for (const [index, testCase] of cases.entries()) {
      const h = makeHarness(120 + index, {
        maxRetries: 2,
        intercept: () =>
          jsonResponse(
            {
              ok: false,
              error: testCase.code,
              code: testCase.code,
              detail: `sensitive_${h.fixture.accountId}_${h.readToken}`,
            },
            testCase.status
          ),
      })

      const caught = await h.client
        .report({
          ...h.fixture.binding,
          localComparison: 'matched',
          objectGeneration: 2,
          sessionId: h.fixture.readSessionId,
        })
        .catch((error: unknown) => error)

      expect(caught).toBeInstanceOf(HttpError)
      expect(caught).toMatchObject({
        name: 'HttpError',
        kind: 'client',
        status: testCase.status,
        serverCode: testCase.expectedServerCode,
        body: null,
      })
      expect(h.server.calls).toHaveLength(1)
      expect(h.resolveSessionBearer).toHaveBeenCalledTimes(1)

      const serialized = `${String(caught)} ${JSON.stringify(caught)}`
      expect(serialized).not.toContain('sensitive_')
      expect(serialized).not.toContain('internal_expired_secret')
      expect(serialized).not.toContain('internal_conflict_secret')
      expect(serialized).not.toContain(h.fixture.accountId)
      expect(serialized).not.toContain(h.fixture.readSessionId)
      expect(serialized).not.toContain(h.readToken)
    }
  })
})
