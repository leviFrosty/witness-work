import { describe, expect, it, vi } from 'vitest'
import {
  CONTINUITY_PROBE_LIMITS,
  CONTINUITY_PROBE_MIGRATION_VERSION,
  parseContinuityProbeDeleteRequest,
  parseContinuityProbeGetRequest,
  parseContinuityProbePutRequest,
} from '@shared/continuity/probe'
import { createSyntheticContinuityProbeFixture } from '@shared/continuity/probeFixtures'
import { encodeBase64Url } from '@shared/pq/proofs'
import { AttestationHttpError } from '@/lib/attestation/appAttest'
import { HttpError } from '@/lib/http/request'
import { bearerFailure } from '@/lib/serverAccount/bearerFailure'
import { ACCOUNT_TIMEOUT_MS } from '@/lib/serverAccount/client'
import {
  ContinuityProbeClientError,
  createHttpContinuityProbePort,
  type ActiveProbeIdentity,
  type ResolvedProbeBearerSession,
} from '@/lib/serverAccount/continuity/httpProbePort'
import {
  cleanupOrphanedProbe,
  makeProbeHandle,
  ProbeReadSessionRejectedError,
  runIsolatedProbeRoundtrip,
} from '@/lib/serverAccount/continuity/probe'
import { createDeterministicRandom } from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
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

type CapturedHttpCall = {
  url: string
  method: string | undefined
  headers: Record<string, string>
  redirect: RequestRedirect | undefined
  cache: RequestCache | undefined
  credentials: RequestCredentials | undefined
  bodyText: string
  parsedBody: Record<string, unknown>
}

function createMockProbeServer(options: {
  writeToken: string
  readToken: string
  intercept?: (
    op: 'put' | 'get' | 'delete',
    call: CapturedHttpCall,
    attemptNumber: number
  ) => Response | Promise<Response> | null
}) {
  const calls: CapturedHttpCall[] = []
  let generation = 0
  const objects = new Map<
    string,
    { objectGeneration: number; blob: string; challenge: string }
  >()
  const counts = { put: 0, get: 0, delete: 0 }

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
    const captured: CapturedHttpCall = {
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
      return jsonResponse({ ok: false, error: 'unauthorized' }, 401)
    }

    const op = url.endsWith('/accounts/v1/continuity/probe/put')
      ? 'put'
      : url.endsWith('/accounts/v1/continuity/probe/get')
        ? 'get'
        : url.endsWith('/accounts/v1/continuity/probe/delete')
          ? 'delete'
          : null

    if (!op) {
      return jsonResponse({ ok: false, error: 'not_found' }, 404)
    }

    counts[op] += 1
    const intercepted = await options.intercept?.(op, captured, counts[op])
    if (intercepted) return intercepted

    if (op === 'put') {
      const parsed = parseContinuityProbePutRequest(parsedBody)
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: 'bad_request' }, 400)
      }
      const key = `${parsed.request.attemptId}:${parsed.request.probeObjectToken}`
      generation += 1
      objects.set(key, {
        objectGeneration: generation,
        blob: parsed.request.blob,
        challenge: parsed.request.challenge,
      })
      return jsonResponse({ ok: true, objectGeneration: generation })
    }

    if (op === 'get') {
      const parsed = parseContinuityProbeGetRequest(parsedBody)
      if (!parsed.ok) {
        return jsonResponse({ ok: false, error: 'bad_request' }, 400)
      }
      const key = `${parsed.request.attemptId}:${parsed.request.probeObjectToken}`
      const entry = objects.get(key)
      if (!entry || entry.challenge !== parsed.request.challenge) {
        return jsonResponse({ ok: true, absent: true })
      }
      if (
        parsed.request.objectGeneration !== undefined &&
        entry.objectGeneration !== parsed.request.objectGeneration
      ) {
        return jsonResponse({ ok: true, absent: true })
      }
      return jsonResponse({
        ok: true,
        objectGeneration: entry.objectGeneration,
        blob: entry.blob,
      })
    }

    const parsed = parseContinuityProbeDeleteRequest(parsedBody)
    if (!parsed.ok) {
      return jsonResponse({ ok: false, error: 'bad_request' }, 400)
    }
    const key = `${parsed.request.attemptId}:${parsed.request.probeObjectToken}`
    objects.delete(key)
    return jsonResponse({ ok: true, absent: true })
  }

  return {
    fetchImpl,
    calls,
    objects,
    counts,
  }
}

function makeHarness(
  seed = 1,
  overrides: {
    intercept?: Parameters<typeof createMockProbeServer>[0]['intercept']
    writeSessionOverride?: Partial<ResolvedProbeBearerSession> | null
    readSessionOverride?: Partial<ResolvedProbeBearerSession> | null
    getActiveIdentity?: () => ActiveProbeIdentity | null
    onUpgradeRequired?: () => void
    paused?: () => boolean
    timeoutMs?: number
    maxRetries?: number
    retryBaseDelayMs?: number
    retryMaxDelayMs?: number
    expectedKeyEpoch?: number
    expectedKeyGeneration?: number
  } = {}
) {
  const fixture = createSyntheticContinuityProbeFixture(seed)
  const writeToken = `syn_write_token_${seed}_opaque`
  const readToken = `syn_read_token_${seed}_opaque`
  const server = createMockProbeServer({
    writeToken,
    readToken,
    intercept: overrides.intercept,
  })
  const expectedKeyEpoch = overrides.expectedKeyEpoch ?? 2
  const expectedKeyGeneration = overrides.expectedKeyGeneration ?? 3

  const resolveSessionBearer = vi.fn(
    async ({
      sessionId,
    }: {
      sessionId: string
      operation: 'put' | 'get' | 'delete'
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
    }
  )

  const port = createHttpContinuityProbePort({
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
      })),
    onUpgradeRequired: overrides.onUpgradeRequired,
    paused: overrides.paused,
    fetchImpl: server.fetchImpl,
    timeoutMs: overrides.timeoutMs,
    maxRetries: overrides.maxRetries,
    retryBaseDelayMs: overrides.retryBaseDelayMs ?? 0,
    retryMaxDelayMs: overrides.retryMaxDelayMs ?? 0,
  })

  return {
    fixture,
    server,
    port,
    resolveSessionBearer,
    writeToken,
    readToken,
    handle: makeProbeHandle(
      fixture.binding.attemptId,
      fixture.binding.probeObjectToken
    ),
  }
}

describe('HTTP continuity probe port', () => {
  it('runs real runIsolatedProbeRoundtrip end-to-end with distinct sessions, strict wire contract, and verified cleanup', async () => {
    const rand = createDeterministicRandom('http-probe-roundtrip-ok')
    const accountKey = rand(32)
    const {
      fixture,
      server,
      port,
      resolveSessionBearer,
      writeToken,
      readToken,
      handle,
    } = makeHarness(10)
    const createdHandles: string[] = []
    const cleanedHandles: string[] = []

    const outcome = await runIsolatedProbeRoundtrip({
      port,
      accountId: fixture.accountId,
      attemptId: fixture.binding.attemptId,
      challenge: fixture.binding.challenge,
      probeObjectToken: fixture.binding.probeObjectToken,
      migrationVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
      writeSessionId: fixture.writeSessionId,
      writeKey: accountKey,
      withReadKey: (run) =>
        run(new Uint8Array(accountKey), fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_000,
      onProbeCreated: async (h) => {
        createdHandles.push(h)
      },
      onProbeCleaned: async (h) => {
        cleanedHandles.push(h)
      },
    })

    expect(outcome).toEqual({
      status: 'pass',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: true,
      reason: 'ok',
    })
    expect(createdHandles).toEqual([handle])
    expect(cleanedHandles).toEqual([handle])
    expect(server.objects.size).toBe(0)
    expect(server.calls).toHaveLength(4)

    const [putCall, readCall, deleteCall, cleanupGetCall] = server.calls
    expect(putCall.url).toBe(`${BASE_URL}/accounts/v1/continuity/probe/put`)
    expect(readCall.url).toBe(`${BASE_URL}/accounts/v1/continuity/probe/get`)
    expect(deleteCall.url).toBe(
      `${BASE_URL}/accounts/v1/continuity/probe/delete`
    )
    expect(cleanupGetCall.url).toBe(
      `${BASE_URL}/accounts/v1/continuity/probe/get`
    )

    expect(putCall.headers.authorization).toBe(`Bearer ${writeToken}`)
    expect(readCall.headers.authorization).toBe(`Bearer ${readToken}`)
    expect(deleteCall.headers.authorization).toBe(`Bearer ${writeToken}`)
    expect(cleanupGetCall.headers.authorization).toBe(`Bearer ${writeToken}`)

    expect(resolveSessionBearer.mock.calls).toEqual([
      [{ sessionId: fixture.writeSessionId, operation: 'put' }],
      [{ sessionId: fixture.readSessionId, operation: 'get' }],
      [{ sessionId: fixture.writeSessionId, operation: 'delete' }],
      [{ sessionId: fixture.writeSessionId, operation: 'get' }],
    ])

    for (const call of server.calls) {
      expect(call.method).toBe('POST')
      expect(call.redirect).toBe('error')
      expect(call.cache).toBe('no-store')
      expect(call.credentials).toBe('omit')
      expect(call.headers['content-type']).toBe('application/json')
      expect(call.headers.accept).toBe('application/json')
      expect(call.bodyText).not.toContain(handle)
      expect(call.bodyText).not.toContain(fixture.accountId)
      expect(call.bodyText).not.toContain(fixture.writeSessionId)
      expect(call.bodyText).not.toContain(fixture.readSessionId)
      expect(call.parsedBody).not.toHaveProperty('handle')
      expect(call.parsedBody).not.toHaveProperty('path')
      expect(call.parsedBody).not.toHaveProperty('key')
      expect(call.parsedBody).not.toHaveProperty('accountId')
      expect(call.parsedBody).not.toHaveProperty('sessionId')
    }

    expect(Object.keys(putCall.parsedBody).sort()).toEqual([
      'attemptId',
      'blob',
      'challenge',
      'migrationVersion',
      'probeObjectToken',
    ])
    expect(readCall.parsedBody).toEqual({
      ...fixture.binding,
      objectGeneration: 1,
    })
    expect(deleteCall.parsedBody).toEqual({
      ...fixture.binding,
      objectGeneration: 1,
    })
    expect(cleanupGetCall.parsedBody).toEqual({
      ...fixture.binding,
      objectGeneration: 1,
    })
  })

  it('works without global TextDecoder during real roundtrip encryption and HTTP decoding', async () => {
    const rand = createDeterministicRandom('http-probe-hermes')
    const accountKey = rand(32)
    const { fixture, port } = makeHarness(11)
    vi.stubGlobal('TextDecoder', undefined)
    try {
      const outcome = await runIsolatedProbeRoundtrip({
        port,
        accountId: fixture.accountId,
        attemptId: fixture.binding.attemptId,
        challenge: fixture.binding.challenge,
        probeObjectToken: fixture.binding.probeObjectToken,
        writeSessionId: fixture.writeSessionId,
        writeKey: accountKey,
        withReadKey: (run) =>
          run(new Uint8Array(accountKey), fixture.readSessionId),
        randomBytes: rand,
        now: () => 1_760_000_000_100,
      })
      expect(outcome.status).toBe('pass')
      expect(outcome.cleanupConfirmed).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('detects wrong read key, tampered ciphertext, generation mismatch, and rejected read session while still cleaning up', async () => {
    const rand = createDeterministicRandom('http-probe-crypto-checks')
    const writeKey = rand(32)
    const wrongReadKey = rand(32)

    const wrongKeyHarness = makeHarness(12)
    const wrongKeyOutcome = await runIsolatedProbeRoundtrip({
      port: wrongKeyHarness.port,
      accountId: wrongKeyHarness.fixture.accountId,
      attemptId: wrongKeyHarness.fixture.binding.attemptId,
      challenge: wrongKeyHarness.fixture.binding.challenge,
      probeObjectToken: wrongKeyHarness.fixture.binding.probeObjectToken,
      writeSessionId: wrongKeyHarness.fixture.writeSessionId,
      writeKey,
      withReadKey: (run) =>
        run(
          new Uint8Array(wrongReadKey),
          wrongKeyHarness.fixture.readSessionId
        ),
      randomBytes: rand,
      now: () => 1_760_000_000_200,
    })
    expect(wrongKeyOutcome).toMatchObject({
      status: 'fail',
      reason: 'decrypt_failed',
      checksumMatched: false,
      cleanup: 'cleaned',
      cleanupConfirmed: true,
    })
    expect(wrongKeyHarness.server.objects.size).toBe(0)

    const tamperedHarness = makeHarness(13, {
      intercept: (op, _call, attempt) => {
        if (op === 'get' && attempt === 1) {
          return jsonResponse({
            ok: true,
            objectGeneration: 1,
            blob: encodeBase64Url(new Uint8Array(64).fill(0x99)),
          })
        }
        return null
      },
    })
    const tamperedOutcome = await runIsolatedProbeRoundtrip({
      port: tamperedHarness.port,
      accountId: tamperedHarness.fixture.accountId,
      attemptId: tamperedHarness.fixture.binding.attemptId,
      challenge: tamperedHarness.fixture.binding.challenge,
      probeObjectToken: tamperedHarness.fixture.binding.probeObjectToken,
      writeSessionId: tamperedHarness.fixture.writeSessionId,
      writeKey,
      withReadKey: (run) =>
        run(new Uint8Array(writeKey), tamperedHarness.fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_300,
    })
    expect(tamperedOutcome).toMatchObject({
      status: 'fail',
      reason: 'decrypt_failed',
      cleanup: 'cleaned',
      cleanupConfirmed: true,
    })

    const mismatchGenHarness = makeHarness(14, {
      intercept: (op, _call, attempt) => {
        if (op === 'get' && attempt === 1) {
          return jsonResponse({
            ok: true,
            objectGeneration: 99,
            blob: encodeBase64Url(new Uint8Array(64).fill(0x55)),
          })
        }
        return null
      },
    })
    const mismatchGenOutcome = await runIsolatedProbeRoundtrip({
      port: mismatchGenHarness.port,
      accountId: mismatchGenHarness.fixture.accountId,
      attemptId: mismatchGenHarness.fixture.binding.attemptId,
      challenge: mismatchGenHarness.fixture.binding.challenge,
      probeObjectToken: mismatchGenHarness.fixture.binding.probeObjectToken,
      writeSessionId: mismatchGenHarness.fixture.writeSessionId,
      writeKey,
      withReadKey: (run) =>
        run(new Uint8Array(writeKey), mismatchGenHarness.fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_400,
    })
    expect(mismatchGenOutcome).toMatchObject({
      status: 'fail',
      reason: 'generation_mismatch',
      cleanup: 'cleaned',
      cleanupConfirmed: true,
    })

    const rejectedReadHarness = makeHarness(15)
    const rejectedReadOutcome = await runIsolatedProbeRoundtrip({
      port: rejectedReadHarness.port,
      accountId: rejectedReadHarness.fixture.accountId,
      attemptId: rejectedReadHarness.fixture.binding.attemptId,
      challenge: rejectedReadHarness.fixture.binding.challenge,
      probeObjectToken: rejectedReadHarness.fixture.binding.probeObjectToken,
      writeSessionId: rejectedReadHarness.fixture.writeSessionId,
      writeKey,
      withReadKey: async () => {
        throw new ProbeReadSessionRejectedError()
      },
      randomBytes: rand,
      now: () => 1_760_000_000_500,
    })
    expect(rejectedReadOutcome).toMatchObject({
      status: 'fail',
      reason: 'read_reload_rejected',
      cleanup: 'cleaned',
      cleanupConfirmed: true,
    })
    expect(rejectedReadHarness.server.objects.size).toBe(0)
  })

  it('rejects wrong handles before resolving bearer or making HTTP requests', async () => {
    const { fixture, server, port, resolveSessionBearer } = makeHarness(20)
    const wrongHandle = makeProbeHandle(
      fixture.binding.attemptId,
      encodeBase64Url(new Uint8Array(16).fill(0xee))
    )

    await expect(
      port.put(wrongHandle, fixture.blobBytes, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeClientError',
      code: 'handle_mismatch',
    })

    await expect(
      port.get(wrongHandle, {
        ...fixture.binding,
        sessionId: fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeClientError',
      code: 'handle_mismatch',
    })

    await expect(
      port.delete('', {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      name: 'ContinuityProbeClientError',
      code: 'invalid_handle',
    })

    expect(resolveSessionBearer).not.toHaveBeenCalled()
    expect(server.calls).toHaveLength(0)
  })

  it('fails closed on missing/invalid/mismatched session, identity, protocol v1, epoch, or active drift without leaking secrets', async () => {
    const base = makeHarness(21)
    const badSession = 'not-a-canonical-session'
    await expect(
      base.port.put(base.handle, base.fixture.blobBytes, {
        ...base.fixture.binding,
      })
    ).rejects.toMatchObject({ code: 'invalid_session' })
    await expect(
      base.port.put(base.handle, base.fixture.blobBytes, {
        ...base.fixture.binding,
        sessionId: badSession,
      })
    ).rejects.toMatchObject({ code: 'invalid_session' })
    expect(base.server.calls).toHaveLength(0)

    const cases: {
      label: string
      override: Partial<ResolvedProbeBearerSession> | null
      expectedCode: ContinuityProbeClientError['code']
    }[] = [
      {
        label: 'null session',
        override: null,
        expectedCode: 'session_unavailable',
      },
      {
        label: 'wrong sessionId returned',
        override: { sessionId: encodeBase64Url(new Uint8Array(16).fill(0x77)) },
        expectedCode: 'session_mismatch',
      },
      {
        label: 'wrong accountId',
        override: { accountId: encodeBase64Url(new Uint8Array(16).fill(0x88)) },
        expectedCode: 'identity_mismatch',
      },
      {
        label: 'v1 protocol downgrade',
        override: { protocolVersion: 1 },
        expectedCode: 'protocol_mismatch',
      },
      {
        label: 'wrong keyEpoch',
        override: { keyEpoch: 1 },
        expectedCode: 'epoch_mismatch',
      },
      {
        label: 'missing key generation',
        override: { keyGeneration: undefined },
        expectedCode: 'identity_mismatch',
      },
      {
        label: 'unconfirmed session',
        override: { sessionAccepted: undefined },
        expectedCode: 'session_mismatch',
      },
      {
        label: 'wrong keyGeneration',
        override: { keyGeneration: 2 },
        expectedCode: 'identity_mismatch',
      },
      {
        label: 'unaccepted session',
        override: { sessionAccepted: false },
        expectedCode: 'session_mismatch',
      },
      {
        label: 'malformed authorization header',
        override: { authorization: 'Basic leaked_secret_token' },
        expectedCode: 'session_unavailable',
      },
    ]

    for (const testCase of cases) {
      const h = makeHarness(22, { writeSessionOverride: testCase.override })
      let caught: unknown = null
      try {
        await h.port.put(h.handle, h.fixture.blobBytes, {
          ...h.fixture.binding,
          sessionId: h.fixture.writeSessionId,
        })
      } catch (error) {
        caught = error
      }
      expect(caught, testCase.label).toBeInstanceOf(ContinuityProbeClientError)
      expect((caught as ContinuityProbeClientError).code, testCase.label).toBe(
        testCase.expectedCode
      )
      expect((caught as Error).message).not.toContain(h.writeToken)
      expect((caught as Error).message).not.toContain(h.fixture.accountId)
      expect((caught as Error).message).not.toContain(h.fixture.writeSessionId)
      expect((caught as Error).message).not.toContain(
        h.fixture.binding.probeObjectToken
      )
      expect(h.server.calls, testCase.label).toHaveLength(0)
    }

    const activeDrift = makeHarness(23, {
      getActiveIdentity: () => ({
        accountId: encodeBase64Url(new Uint8Array(16).fill(0x55)),
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
    })
    await expect(
      activeDrift.port.put(activeDrift.handle, activeDrift.fixture.blobBytes, {
        ...activeDrift.fixture.binding,
        sessionId: activeDrift.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'identity_mismatch' })
    expect(activeDrift.resolveSessionBearer).not.toHaveBeenCalled()
    expect(activeDrift.server.calls).toHaveLength(0)
  })

  it('rejects an identity change during bearer resolution before sending', async () => {
    let epoch = 2
    const h = makeHarness(24, {
      getActiveIdentity: () => ({
        accountId: h.fixture.accountId,
        keyEpoch: epoch,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
    })
    const original = h.resolveSessionBearer.getMockImplementation()!
    h.resolveSessionBearer.mockImplementationOnce(async (input) => {
      const session = await original(input)
      epoch++
      return session
    })
    await expect(
      h.port.put(h.handle, h.fixture.blobBytes, {
        ...h.fixture.binding,
        sessionId: h.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'epoch_mismatch' })
    expect(h.server.calls).toHaveLength(0)
  })

  it('allows HTTP only for local verification', () => {
    const fixture = createSyntheticContinuityProbeFixture(25)
    const create = (baseUrl: string) =>
      createHttpContinuityProbePort({
        baseUrl,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 2,
        expectedKeyGeneration: 3,
        getActiveIdentity: () => null,
        resolveSessionBearer: async () => null,
      })
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(() => create('http://' + host + ':8787')).not.toThrow()
    }
    for (const host of [
      'api.witnesswork.test',
      'localhost.test',
      '127.0.0.1.test',
    ]) {
      expect(() => create('http://' + host)).toThrow(ContinuityProbeClientError)
    }
  })

  it('cannot verify with the writer or substitute the cleanup session', async () => {
    const h = makeHarness(26)
    const { binding, writeSessionId, readSessionId, blobBytes } = h.fixture
    const randomBytes = createDeterministicRandom('same-session-probe')
    const writeKey = randomBytes(32)
    const result = await runIsolatedProbeRoundtrip({
      ...binding,
      port: h.port,
      writeKey,
      writeSessionId,
      accountId: h.fixture.accountId,
      randomBytes,
      now: () => 1_760_000_000_100,
      withReadKey: (run) => run(new Uint8Array(writeKey), writeSessionId),
    })
    expect(result).toMatchObject({
      status: 'fail',
      checksumMatched: false,
      cleanupConfirmed: true,
    })
    expect(h.server.counts).toEqual({ put: 1, get: 1, delete: 1 })
    const writer = { ...binding, sessionId: writeSessionId }
    const reader = { ...binding, sessionId: readSessionId }
    const putResult = await h.port.put(h.handle, blobBytes, writer)
    await expect(
      h.port.delete(h.handle, {
        ...reader,
        objectGeneration: putResult.objectGeneration,
      })
    ).rejects.toMatchObject({
      code: 'session_mismatch',
    })
    await h.port.delete(h.handle, {
      ...writer,
      objectGeneration: putResult.objectGeneration,
    })
    await expect(
      h.port.get(h.handle, {
        ...reader,
        objectGeneration: putResult.objectGeneration,
      })
    ).rejects.toMatchObject({
      code: 'session_mismatch',
    })
    await expect(
      h.port.get(h.handle, {
        ...writer,
        objectGeneration: putResult.objectGeneration,
      })
    ).resolves.toBeNull()
    expect(h.server.counts).toEqual({ put: 2, get: 2, delete: 2 })
  })

  it('allows a fresh authorized pinned session for generationless cleanup on the same port instance after transient delete or absence failures and refuses present blobs', async () => {
    const cleanupSessionId = encodeBase64Url(new Uint8Array(16).fill(0x6c))
    const cleanupToken = 'syn_cleanup_token_fresh_opaque'
    let failNextDelete = true
    let failNextGet = false
    let returnPresentOnCleanupGet = false
    const fixture = createSyntheticContinuityProbeFixture(29)
    const writeToken = 'syn_write_token_29_opaque'
    const readToken = 'syn_read_token_29_opaque'
    const server = createMockProbeServer({
      writeToken,
      readToken,
      intercept: (op) => {
        if (op === 'delete' && failNextDelete) {
          failNextDelete = false
          return jsonResponse({ ok: false, error: 'unavailable' }, 503)
        }
        if (op === 'get' && failNextGet) {
          failNextGet = false
          return jsonResponse({ ok: false, error: 'unavailable' }, 503)
        }
        if (op === 'get' && returnPresentOnCleanupGet) {
          return jsonResponse({
            ok: true,
            objectGeneration: 1,
            blob: fixture.blob,
          })
        }
        return null
      },
    })
    const authFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers)
      if (headers.get('authorization') === `Bearer ${cleanupToken}`) {
        headers.set('authorization', `Bearer ${writeToken}`)
        return server.fetchImpl(input, { ...init, headers })
      }
      return server.fetchImpl(input, init)
    }
    const port = createHttpContinuityProbePort({
      baseUrl: BASE_URL,
      expectedAccountId: fixture.accountId,
      expectedKeyEpoch: 2,
      expectedKeyGeneration: 3,
      maxRetries: 0,
      fetchImpl: authFetch,
      getActiveIdentity: () => ({
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
      resolveSessionBearer: async ({ sessionId }) => {
        const token =
          sessionId === fixture.writeSessionId
            ? writeToken
            : sessionId === fixture.readSessionId
              ? readToken
              : sessionId === cleanupSessionId
                ? cleanupToken
                : null
        if (!token) return null
        return {
          sessionId,
          accountId: fixture.accountId,
          keyEpoch: 2,
          keyGeneration: 3,
          protocolVersion: 2,
          sessionAccepted: true,
          authorization: `Bearer ${token}`,
        }
      },
    })
    const handle = makeProbeHandle(
      fixture.binding.attemptId,
      fixture.binding.probeObjectToken
    )
    const putRes = await port.put(handle, fixture.blobBytes, {
      ...fixture.binding,
      sessionId: fixture.writeSessionId,
    })
    await expect(
      port.delete(handle, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
        objectGeneration: putRes.objectGeneration,
      })
    ).rejects.toMatchObject({ status: 503 })

    returnPresentOnCleanupGet = true
    await expect(
      port.get(handle, {
        ...fixture.binding,
        sessionId: cleanupSessionId,
      })
    ).rejects.toMatchObject({ code: 'unexpected_present', status: 200 })
    returnPresentOnCleanupGet = false

    expect(
      await cleanupOrphanedProbe(port, handle, {
        ...fixture.binding,
        sessionId: cleanupSessionId,
      })
    ).toBe('cleaned')
    expect(server.objects.size).toBe(0)

    const putRes2 = await port.put(handle, fixture.blobBytes, {
      ...fixture.binding,
      sessionId: fixture.writeSessionId,
    })
    await port.delete(handle, {
      ...fixture.binding,
      sessionId: fixture.writeSessionId,
      objectGeneration: putRes2.objectGeneration,
    })
    failNextGet = true
    await expect(
      port.get(handle, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
        objectGeneration: putRes2.objectGeneration,
      })
    ).rejects.toMatchObject({ status: 503 })
    expect(
      await cleanupOrphanedProbe(port, handle, {
        ...fixture.binding,
        sessionId: cleanupSessionId,
      })
    ).toBe('cleaned')
  })

  it('accepts only cleanup evidence on a fresh adapter with no writer binding', async () => {
    const h = makeHarness(32, {
      intercept: (operation, _call, attempt) =>
        operation === 'get' && attempt === 1
          ? jsonResponse(h.fixture.responses.getPresent)
          : null,
    })
    const context = { ...h.fixture.binding, sessionId: h.fixture.readSessionId }
    await expect(
      h.port.get(h.handle, { ...context, objectGeneration: 1 })
    ).rejects.toMatchObject({ code: 'unexpected_present' })
    await expect(cleanupOrphanedProbe(h.port, h.handle, context)).resolves.toBe(
      'cleaned'
    )
  })

  it('strips response bodies and unknown codes without losing the retry policy', async () => {
    for (const [status, code] of [
      [429, 'rate_limited'],
      [401, 'unauthorized'],
      [403, 'suspended'],
      [503, 'unavailable'],
      [400, 'private_identifier'],
    ] as const) {
      const h = makeHarness(27, {
        maxRetries: 0,
        intercept: () =>
          jsonResponse({ code, detail: 'private_identifier' }, status, {
            'retry-after': '2',
          }),
      })
      const failure = await h.port
        .delete(h.handle, {
          ...h.fixture.binding,
          sessionId: h.fixture.writeSessionId,
        })
        .catch((error) => error)
      expect(failure).toMatchObject({
        status,
        body: null,
        retryAfterMs: 2000,
        serverCode: status === 400 ? null : code,
      })
      expect(failure.message).not.toContain('private_identifier')
      expect(JSON.stringify(failure)).not.toContain('private_identifier')
    }
  })

  it('rejects opaque responses and redirect causes or changed destinations without retries', async () => {
    for (const mode of ['opaque', 'cause', 'url']) {
      const h = makeHarness(28, {
        intercept: () => {
          if (mode === 'opaque') return Response.error()
          if (mode === 'cause')
            throw new TypeError('fetch failed', {
              cause: new Error('unexpected redirect'),
            })
          return Object.defineProperty(
            jsonResponse({ ok: true, absent: true }),
            'url',
            { value: 'https://other.invalid/' }
          )
        },
      })
      await expect(
        h.port.delete(h.handle, {
          ...h.fixture.binding,
          sessionId: h.fixture.writeSessionId,
        })
      ).rejects.toMatchObject({
        code: mode === 'opaque' ? 'unexpected_status' : 'redirect_rejected',
      })
      expect(h.server.calls).toHaveLength(1)
    }
  })

  it('reports a retry attestation upgrade once and keeps local pauses local', async () => {
    const onUpgradeRequired = vi.fn()
    const h = makeHarness(29, {
      onUpgradeRequired,
      intercept: () => {
        h.resolveSessionBearer.mockRejectedValueOnce(
          new AttestationHttpError({ kind: 'http', status: 426 })
        )
        return jsonResponse({ ok: false }, 503)
      },
    })
    const attempt = (port: typeof h.port) =>
      port.delete(h.handle, {
        ...h.fixture.binding,
        sessionId: h.fixture.writeSessionId,
      })
    await expect(attempt(h.port)).rejects.toMatchObject({ failure: 'upgrade' })
    expect(onUpgradeRequired).toHaveBeenCalledTimes(1)
    await expect(
      attempt(makeHarness(29, { onUpgradeRequired, paused: () => true }).port)
    ).rejects.toMatchObject({ failure: 'upgrade' })
    expect(onUpgradeRequired).toHaveBeenCalledTimes(1)
    h.resolveSessionBearer.mockRejectedValueOnce(
      new Error('private_identifier')
    )
    await expect(attempt(h.port)).rejects.toMatchObject({
      code: 'session_unavailable',
    })
  })

  it('preserves existing 426 upgrade_required flow without retries or v1 fallback', async () => {
    const onUpgradeRequired = vi.fn()
    const { fixture, server, port, handle } = makeHarness(30, {
      onUpgradeRequired,
      intercept: () =>
        jsonResponse(
          { ok: false, error: 'upgrade_required', code: 'upgrade_required' },
          426
        ),
    })

    let caught: unknown = null
    try {
      await port.get(handle, {
        ...fixture.binding,
        sessionId: fixture.readSessionId,
        objectGeneration: 1,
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
    expect(server.calls).toHaveLength(1)

    const pausedHarness = makeHarness(31, {
      paused: () => true,
    })
    await expect(
      pausedHarness.port.put(
        pausedHarness.handle,
        pausedHarness.fixture.blobBytes,
        {
          ...pausedHarness.fixture.binding,
          sessionId: pausedHarness.fixture.writeSessionId,
        }
      )
    ).rejects.toMatchObject({
      name: 'AccountSessionError',
      failure: 'upgrade',
      status: 426,
    })
    expect(pausedHarness.server.calls).toHaveLength(0)
  })

  it('fails closed on redirects and never converts HTTP errors into absence', async () => {
    const redirect302 = makeHarness(40, {
      intercept: () =>
        new Response('', {
          status: 302,
          headers: { location: 'https://evil.example/steal' },
        }),
    })
    await expect(
      redirect302.port.get(redirect302.handle, {
        ...redirect302.fixture.binding,
        sessionId: redirect302.fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'redirect_rejected', status: 302 })
    expect(redirect302.server.calls).toHaveLength(1)

    const redirectThrow = makeHarness(41, {
      intercept: () => {
        throw new TypeError('Failed to fetch: redirect mode is set to error')
      },
    })
    await expect(
      redirectThrow.port.delete(redirectThrow.handle, {
        ...redirectThrow.fixture.binding,
        sessionId: redirectThrow.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'redirect_rejected' })
    expect(redirectThrow.server.calls).toHaveLength(1)

    const redirectedFlag = makeHarness(42, {
      intercept: () => {
        const res = jsonResponse({ ok: true, absent: true })
        Object.defineProperty(res, 'redirected', { value: true })
        return res
      },
    })
    await expect(
      redirectedFlag.port.get(redirectedFlag.handle, {
        ...redirectedFlag.fixture.binding,
        sessionId: redirectedFlag.fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'redirect_rejected' })
    expect(redirectedFlag.server.calls).toHaveLength(1)

    for (const status of [404, 410, 400, 401, 403, 500, 503]) {
      const errHarness = makeHarness(43, {
        maxRetries: 0,
        intercept: () => jsonResponse({ ok: false, error: 'failed' }, status),
      })
      await expect(
        errHarness.port.get(errHarness.handle, {
          ...errHarness.fixture.binding,
          sessionId: errHarness.fixture.readSessionId,
          objectGeneration: 1,
        })
      ).rejects.toMatchObject({
        name: 'HttpError',
        status,
      })
    }

    const cleanup404 = makeHarness(44, {
      maxRetries: 0,
      intercept: (op) =>
        op === 'get'
          ? jsonResponse({ ok: false, error: 'not_found' }, 404)
          : null,
    })
    expect(
      await cleanupOrphanedProbe(cleanup404.port, cleanup404.handle, {
        ...cleanup404.fixture.binding,
        sessionId: cleanup404.fixture.writeSessionId,
      })
    ).toBe('cleanup_failed')
  })

  it('rejects partial, malformed, non-200, wrong content-type, schema-invalid, and oversize inputs/responses', async () => {
    const oversizedBlob = new Uint8Array(
      CONTINUITY_PROBE_LIMITS.maxBlobBytes + 1
    ).fill(0x42)
    const emptyBlob = new Uint8Array(0)
    const inputHarness = makeHarness(50)

    await expect(
      inputHarness.port.put(inputHarness.handle, oversizedBlob, {
        ...inputHarness.fixture.binding,
        sessionId: inputHarness.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'blob_too_large',
    })
    await expect(
      inputHarness.port.put(inputHarness.handle, emptyBlob, {
        ...inputHarness.fixture.binding,
        sessionId: inputHarness.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      code: 'invalid_request',
      reason: 'invalid_blob',
    })
    expect(inputHarness.server.calls).toHaveLength(0)

    const partialJson = makeHarness(51, {
      intercept: () =>
        new Response('{"ok":true,"objectGen', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    })
    await expect(
      partialJson.port.put(partialJson.handle, partialJson.fixture.blobBytes, {
        ...partialJson.fixture.binding,
        sessionId: partialJson.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'malformed_response', status: 200 })

    const empty200 = makeHarness(52, {
      intercept: () =>
        new Response('', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    })
    await expect(
      empty200.port.delete(empty200.handle, {
        ...empty200.fixture.binding,
        sessionId: empty200.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'malformed_response', status: 200 })
    expect(empty200.server.calls).toHaveLength(1)

    const status204 = makeHarness(53, {
      intercept: () => new Response(null, { status: 204 }),
    })
    await expect(
      status204.port.delete(status204.handle, {
        ...status204.fixture.binding,
        sessionId: status204.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'unexpected_status', status: 204 })

    const htmlContentType = makeHarness(54, {
      intercept: () =>
        new Response('{"ok":true,"absent":true}', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    })
    await expect(
      htmlContentType.port.delete(htmlContentType.handle, {
        ...htmlContentType.fixture.binding,
        sessionId: htmlContentType.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ code: 'unexpected_content_type', status: 200 })

    const oversizeHeader = makeHarness(55, {
      intercept: () =>
        new Response('{}', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(
              CONTINUITY_PROBE_LIMITS.maxResponseJsonBytes + 1
            ),
          },
        }),
    })
    await expect(
      oversizeHeader.port.get(oversizeHeader.handle, {
        ...oversizeHeader.fixture.binding,
        sessionId: oversizeHeader.fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })
    expect(oversizeHeader.server.calls).toHaveLength(1)

    const oversizeStream = makeHarness(56, {
      intercept: () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(5000).fill(0x20))
            controller.enqueue(new Uint8Array(5000).fill(0x20))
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
      oversizeStream.port.get(oversizeStream.handle, {
        ...oversizeStream.fixture.binding,
        sessionId: oversizeStream.fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'response_too_large', status: 200 })

    const plaintextClaim = makeHarness(57, {
      intercept: () =>
        jsonResponse({
          ok: true,
          objectGeneration: 1,
          blob: encodeBase64Url(new Uint8Array(32).fill(1)),
          plaintextVerified: true,
        }),
    })
    await expect(
      plaintextClaim.port.get(plaintextClaim.handle, {
        ...plaintextClaim.fixture.binding,
        sessionId: plaintextClaim.fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({
      code: 'invalid_response',
      reason: 'unexpected_fields',
    })

    const missingAbsentDelete = makeHarness(58, {
      intercept: () => jsonResponse({ ok: true }),
    })
    await expect(
      missingAbsentDelete.port.delete(missingAbsentDelete.handle, {
        ...missingAbsentDelete.fixture.binding,
        sessionId: missingAbsentDelete.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      code: 'invalid_response',
      reason: 'unexpected_fields',
    })
  })

  it('retries transient failures on idempotent get/delete, never retries put, and rechecks session on retry', async () => {
    const rand = createDeterministicRandom('http-probe-retries')
    const accountKey = rand(32)

    const transientGetDelete = makeHarness(60, {
      maxRetries: 1,
      intercept: (op, _call, attempt) => {
        if (op === 'get' && attempt === 1) {
          return jsonResponse({ ok: false, error: 'unavailable' }, 503)
        }
        if (op === 'delete' && attempt === 1) {
          return jsonResponse({ ok: false, error: 'rate_limited' }, 429, {
            'retry-after': '0',
          })
        }
        return null
      },
    })

    const outcome = await runIsolatedProbeRoundtrip({
      port: transientGetDelete.port,
      accountId: transientGetDelete.fixture.accountId,
      attemptId: transientGetDelete.fixture.binding.attemptId,
      challenge: transientGetDelete.fixture.binding.challenge,
      probeObjectToken: transientGetDelete.fixture.binding.probeObjectToken,
      writeSessionId: transientGetDelete.fixture.writeSessionId,
      writeKey: accountKey,
      withReadKey: (run) =>
        run(
          new Uint8Array(accountKey),
          transientGetDelete.fixture.readSessionId
        ),
      randomBytes: rand,
      now: () => 1_760_000_000_600,
    })

    expect(outcome).toEqual({
      status: 'pass',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: true,
      reason: 'ok',
    })
    expect(transientGetDelete.server.counts).toEqual({
      put: 1,
      get: 3,
      delete: 2,
    })

    const putNoRetry = makeHarness(61, {
      maxRetries: 1,
      intercept: (op) =>
        op === 'put'
          ? jsonResponse({ ok: false, error: 'unavailable' }, 503)
          : null,
    })
    await expect(
      putNoRetry.port.put(putNoRetry.handle, putNoRetry.fixture.blobBytes, {
        ...putNoRetry.fixture.binding,
        sessionId: putNoRetry.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ name: 'HttpError', status: 503 })
    expect(putNoRetry.server.counts.put).toBe(1)

    let activeEpoch = 2
    const retrySessionDrift = makeHarness(62, {
      maxRetries: 1,
      getActiveIdentity: () => ({
        accountId: retrySessionDrift.fixture.accountId,
        keyEpoch: activeEpoch,
        keyGeneration: 3,
        protocolVersion: 2,
      }),
      intercept: (op, _call, attempt) => {
        if (op === 'get' && attempt === 1) {
          activeEpoch = 3
          return jsonResponse({ ok: false, error: 'unavailable' }, 503)
        }
        return null
      },
    })
    await expect(
      retrySessionDrift.port.get(retrySessionDrift.handle, {
        ...retrySessionDrift.fixture.binding,
        sessionId: retrySessionDrift.fixture.readSessionId,
        objectGeneration: 1,
      })
    ).rejects.toMatchObject({ code: 'epoch_mismatch' })
    expect(retrySessionDrift.server.counts.get).toBe(1)
  })

  it('supports orphan cleanup without objectGeneration and refuses present blobs on generationless GET', async () => {
    const h = makeHarness(70)
    await h.port.put(h.handle, h.fixture.blobBytes, {
      ...h.fixture.binding,
      sessionId: h.fixture.writeSessionId,
    })

    await expect(
      h.port.get(h.handle, {
        ...h.fixture.binding,
        sessionId: h.fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      code: 'unexpected_present',
      status: 200,
    })

    const cleaned = await cleanupOrphanedProbe(h.port, h.handle, {
      ...h.fixture.binding,
      sessionId: h.fixture.writeSessionId,
    })
    expect(cleaned).toBe('cleaned')
    expect(h.server.objects.size).toBe(0)

    const [putCall, genlessPresentGet, orphanDelete, orphanGet] = h.server.calls
    expect(putCall.parsedBody).not.toHaveProperty('objectGeneration')
    expect(genlessPresentGet.parsedBody).not.toHaveProperty('objectGeneration')
    expect(orphanDelete.parsedBody).not.toHaveProperty('objectGeneration')
    expect(orphanGet.parsedBody).not.toHaveProperty('objectGeneration')

    const stickyDelete = makeHarness(71, {
      intercept: (op) =>
        op === 'delete' ? jsonResponse({ ok: true, absent: true }) : null,
    })
    await stickyDelete.port.put(
      stickyDelete.handle,
      stickyDelete.fixture.blobBytes,
      {
        ...stickyDelete.fixture.binding,
        sessionId: stickyDelete.fixture.writeSessionId,
      }
    )
    expect(
      await cleanupOrphanedProbe(stickyDelete.port, stickyDelete.handle, {
        ...stickyDelete.fixture.binding,
        sessionId: stickyDelete.fixture.writeSessionId,
      })
    ).toBe('cleanup_failed')
  })

  it('snapshots put blob synchronously before async bearer resolution and validates constructor options', async () => {
    const fixture = createSyntheticContinuityProbeFixture(80)
    const mutableBlob = new Uint8Array(fixture.blobBytes)
    const { port, server, handle } = makeHarness(80)
    const pendingPut = port.put(handle, mutableBlob, {
      ...fixture.binding,
      sessionId: fixture.writeSessionId,
    })
    mutableBlob.fill(0)
    const result = await pendingPut
    expect(result).toEqual({ objectGeneration: 1 })
    expect(server.calls[0].parsedBody.blob).toBe(fixture.blob)

    expect(() =>
      createHttpContinuityProbePort({
        baseUrl: 'ftp://api.witnesswork.test',
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 3,
        getActiveIdentity: () => null,
        resolveSessionBearer: async () => null,
      })
    ).toThrow(ContinuityProbeClientError)

    expect(() =>
      createHttpContinuityProbePort({
        baseUrl: `${BASE_URL}?foo=bar`,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 3,
        getActiveIdentity: () => null,
        resolveSessionBearer: async () => null,
      })
    ).toThrow(ContinuityProbeClientError)

    expect(() =>
      createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 3,
        expectedProtocolVersion: 1 as unknown as 2,
        getActiveIdentity: () => null,
        resolveSessionBearer: async () => null,
      })
    ).toThrow(ContinuityProbeClientError)

    expect(() =>
      createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 3,
        timeoutMs: ACCOUNT_TIMEOUT_MS + 1,
        getActiveIdentity: () => null,
        resolveSessionBearer: async () => null,
      })
    ).toThrow(ContinuityProbeClientError)

    expect(() =>
      createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: 'A'.repeat(21) + 'B',
        expectedKeyEpoch: 0,
        expectedKeyGeneration: 3,
        getActiveIdentity: () => null,
        resolveSessionBearer: async () => null,
      })
    ).toThrow(ContinuityProbeClientError)
  })

  it('runs generationless cleanup when put fails in real runIsolatedProbeRoundtrip and rejects unexpected local metadata keys', async () => {
    const rand = createDeterministicRandom('http-probe-put-fail-cleanup')
    const accountKey = rand(32)
    const h = makeHarness(81, {
      intercept: (op) =>
        op === 'put'
          ? jsonResponse({ ok: false, error: 'unavailable' }, 503)
          : null,
    })

    const outcome = await runIsolatedProbeRoundtrip({
      port: h.port,
      accountId: h.fixture.accountId,
      attemptId: h.fixture.binding.attemptId,
      challenge: h.fixture.binding.challenge,
      probeObjectToken: h.fixture.binding.probeObjectToken,
      writeSessionId: h.fixture.writeSessionId,
      writeKey: accountKey,
      withReadKey: (run) =>
        run(new Uint8Array(accountKey), h.fixture.readSessionId),
      randomBytes: rand,
      now: () => 1_760_000_000_800,
    })

    expect(outcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: null,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'put_failed',
    })
    expect(h.server.counts).toEqual({ put: 1, get: 1, delete: 1 })
    expect(h.server.calls[1].parsedBody).not.toHaveProperty('objectGeneration')
    expect(h.server.calls[2].parsedBody).not.toHaveProperty('objectGeneration')

    await expect(
      h.port.put(h.handle, h.fixture.blobBytes, {
        ...h.fixture.binding,
        sessionId: h.fixture.writeSessionId,
        path: '/forbidden',
      } as Parameters<typeof h.port.put>[2])
    ).rejects.toMatchObject({ code: 'invalid_request' })

    await expect(
      h.port.get(h.handle, {
        ...h.fixture.binding,
        sessionId: h.fixture.readSessionId,
        objectGeneration: 1,
        accountId: h.fixture.accountId,
      } as Parameters<typeof h.port.get>[1])
    ).rejects.toMatchObject({ code: 'invalid_request' })
  })

  it('enforces timeoutMs, AbortSignal cancellation, and 426 thrown by bearer resolver', async () => {
    const fixture = createSyntheticContinuityProbeFixture(82)
    const handle = makeProbeHandle(
      fixture.binding.attemptId,
      fixture.binding.probeObjectToken
    )

    const getActiveIdentity = () => ({
      accountId: fixture.accountId,
      keyEpoch: 2,
      keyGeneration: 3,
      sessionAccepted: true,
      protocolVersion: 2,
    })
    const slowPort = createHttpContinuityProbePort({
      baseUrl: BASE_URL,
      getActiveIdentity,
      expectedAccountId: fixture.accountId,
      expectedKeyEpoch: 2,
      expectedKeyGeneration: 3,
      timeoutMs: 20,
      maxRetries: 0,
      resolveSessionBearer: async ({ sessionId }) => ({
        sessionId,
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        sessionAccepted: true,
        protocolVersion: 2,
        authorization: 'Bearer slow_test_token',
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
      slowPort.put(handle, fixture.blobBytes, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ name: 'HttpError', kind: 'timeout' })

    const controller = new AbortController()
    controller.abort()
    const abortedPort = createHttpContinuityProbePort({
      baseUrl: BASE_URL,
      getActiveIdentity,
      expectedAccountId: fixture.accountId,
      expectedKeyEpoch: 2,
      expectedKeyGeneration: 3,
      signal: controller.signal,
      resolveSessionBearer: async ({ sessionId }) => ({
        sessionId,
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        sessionAccepted: true,
        protocolVersion: 2,
        authorization: 'Bearer abort_test_token',
      }),
      fetchImpl: vi.fn(),
    })
    await expect(
      abortedPort.delete(handle, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
      })
    ).rejects.toMatchObject({ name: 'HttpError', kind: 'cancelled' })

    const onUpgradeRequired = vi.fn()
    const resolverUpgradePort = createHttpContinuityProbePort({
      baseUrl: BASE_URL,
      getActiveIdentity,
      expectedAccountId: fixture.accountId,
      expectedKeyEpoch: 2,
      expectedKeyGeneration: 3,
      onUpgradeRequired,
      resolveSessionBearer: async () => {
        throw new HttpError('client', 426, 'upgrade_required')
      },
      fetchImpl: vi.fn(),
    })
    await expect(
      resolverUpgradePort.put(handle, fixture.blobBytes, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
      })
    ).rejects.toMatchObject({
      name: 'AccountSessionError',
      failure: 'upgrade',
      status: 426,
    })
    expect(onUpgradeRequired).toHaveBeenCalledTimes(1)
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
        const request = h.port
          .put(h.handle, h.fixture.blobBytes, {
            ...h.fixture.binding,
            sessionId: h.fixture.writeSessionId,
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

  it('bounds never-settling resolveSessionBearer on timeout and abort while preserving session sharing, listener cleanup, and safe late rejects', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const fixture = createSyntheticContinuityProbeFixture(90)
      const handle = makeProbeHandle(
        fixture.binding.attemptId,
        fixture.binding.probeObjectToken
      )
      const getActiveIdentity = () => ({
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        sessionAccepted: true,
        protocolVersion: 2,
      })

      let lateRejectPut!: (error: Error) => void
      const putUpgrade = vi.fn()
      const putFetch = vi.fn()
      const putResolver = vi.fn(
        () =>
          new Promise<ResolvedProbeBearerSession | null>((_resolve, reject) => {
            lateRejectPut = reject
          })
      )
      const hungPutPort = createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 2,
        expectedKeyGeneration: 3,
        timeoutMs: 25,
        maxRetries: 2,
        retryBaseDelayMs: 0,
        retryMaxDelayMs: 0,
        getActiveIdentity,
        onUpgradeRequired: putUpgrade,
        resolveSessionBearer: putResolver,
        fetchImpl: putFetch,
      })
      await expect(
        hungPutPort.put(handle, fixture.blobBytes, {
          ...fixture.binding,
          sessionId: fixture.writeSessionId,
        })
      ).rejects.toMatchObject({
        name: 'HttpError',
        kind: 'timeout',
        status: null,
        serverCode: null,
      })
      expect(putResolver).toHaveBeenCalledTimes(1)
      expect(putFetch).not.toHaveBeenCalled()
      expect(putUpgrade).not.toHaveBeenCalled()
      lateRejectPut(new HttpError('client', 426, 'upgrade_required'))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(putFetch).not.toHaveBeenCalled()
      expect(putUpgrade).not.toHaveBeenCalled()

      let lateResolveDeleteTry1!: (session: ResolvedProbeBearerSession) => void
      let deleteResolverCalls = 0
      const deleteUpgrade = vi.fn()
      const deleteServer = createMockProbeServer({
        writeToken: 'syn_retry_delete_token',
        readToken: 'syn_retry_delete_read_token',
      })
      const retryDeletePort = createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 2,
        expectedKeyGeneration: 3,
        timeoutMs: 25,
        maxRetries: 1,
        retryBaseDelayMs: 0,
        retryMaxDelayMs: 0,
        getActiveIdentity,
        onUpgradeRequired: deleteUpgrade,
        resolveSessionBearer: ({ sessionId }) => {
          deleteResolverCalls += 1
          if (deleteResolverCalls === 1) {
            return new Promise((resolve) => {
              lateResolveDeleteTry1 = resolve
            })
          }
          return Promise.resolve({
            sessionId,
            accountId: fixture.accountId,
            keyEpoch: 2,
            keyGeneration: 3,
            protocolVersion: 2,
            sessionAccepted: true,
            authorization: 'Bearer syn_retry_delete_token',
          })
        },
        fetchImpl: deleteServer.fetchImpl,
      })
      await expect(
        retryDeletePort.delete(handle, {
          ...fixture.binding,
          sessionId: fixture.writeSessionId,
        })
      ).resolves.toBeUndefined()
      expect(deleteResolverCalls).toBe(2)
      expect(deleteServer.calls).toHaveLength(1)
      lateResolveDeleteTry1({
        sessionId: fixture.writeSessionId,
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
        authorization: 'Bearer syn_retry_delete_token',
      })
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(deleteServer.calls).toHaveLength(1)
      expect(deleteUpgrade).not.toHaveBeenCalled()

      const abortController = new AbortController()
      const addSpy = vi.spyOn(abortController.signal, 'addEventListener')
      const removeSpy = vi.spyOn(abortController.signal, 'removeEventListener')
      let started!: () => void
      const waitStarted = new Promise<void>((resolve) => {
        started = resolve
      })
      let lateRejectAbort!: (error: Error) => void
      const abortUpgrade = vi.fn()
      const abortFetch = vi.fn()
      const abortResolver = vi.fn(
        () =>
          new Promise<ResolvedProbeBearerSession | null>((_resolve, reject) => {
            lateRejectAbort = reject
            started()
          })
      )
      const abortPort = createHttpContinuityProbePort({
        baseUrl: BASE_URL,
        expectedAccountId: fixture.accountId,
        expectedKeyEpoch: 2,
        expectedKeyGeneration: 3,
        signal: abortController.signal,
        timeoutMs: 10_000,
        maxRetries: 2,
        retryBaseDelayMs: 0,
        retryMaxDelayMs: 0,
        getActiveIdentity,
        onUpgradeRequired: abortUpgrade,
        resolveSessionBearer: abortResolver,
        fetchImpl: abortFetch,
      })
      const abortRun = abortPort
        .delete(handle, {
          ...fixture.binding,
          sessionId: fixture.writeSessionId,
        })
        .catch((error: unknown) => error)
      await waitStarted
      abortController.abort()
      expect(await abortRun).toMatchObject({
        name: 'HttpError',
        kind: 'cancelled',
        status: null,
        serverCode: null,
      })
      expect(abortResolver).toHaveBeenCalledTimes(1)
      expect(abortFetch).not.toHaveBeenCalled()
      expect(abortUpgrade).not.toHaveBeenCalled()
      expect(addSpy).toHaveBeenCalledTimes(1)
      expect(removeSpy).toHaveBeenCalledTimes(1)
      lateRejectAbort(new HttpError('client', 426, 'upgrade_required'))
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(abortFetch).not.toHaveBeenCalled()
      expect(abortUpgrade).not.toHaveBeenCalled()

      let resolveShared!: (session: ResolvedProbeBearerSession) => void
      const sharedPromise = new Promise<ResolvedProbeBearerSession>(
        (resolve) => {
          resolveShared = resolve
        }
      )
      const sharedResolver = vi.fn(() => sharedPromise)
      const sharedServer = createMockProbeServer({
        writeToken: 'syn_shared_port_token',
        readToken: 'syn_shared_port_token',
      })
      const sharedController = new AbortController()
      const makeSharedPort = (signal?: AbortSignal) =>
        createHttpContinuityProbePort({
          baseUrl: BASE_URL,
          expectedAccountId: fixture.accountId,
          expectedKeyEpoch: 2,
          expectedKeyGeneration: 3,
          signal,
          timeoutMs: 10_000,
          maxRetries: 0,
          getActiveIdentity,
          resolveSessionBearer: sharedResolver,
          fetchImpl: sharedServer.fetchImpl,
        })
      const cancelledPort = makeSharedPort(sharedController.signal)
      const survivingPort = makeSharedPort()

      const cancelledOp = cancelledPort
        .delete(handle, {
          ...fixture.binding,
          sessionId: fixture.writeSessionId,
        })
        .catch((error: unknown) => error)
      const survivingOp = survivingPort.delete(handle, {
        ...fixture.binding,
        sessionId: fixture.writeSessionId,
      })

      await Promise.resolve()
      sharedController.abort()
      expect(await cancelledOp).toMatchObject({
        name: 'HttpError',
        kind: 'cancelled',
      })
      expect(sharedServer.calls).toHaveLength(0)

      resolveShared({
        sessionId: fixture.writeSessionId,
        accountId: fixture.accountId,
        keyEpoch: 2,
        keyGeneration: 3,
        protocolVersion: 2,
        sessionAccepted: true,
        authorization: 'Bearer syn_shared_port_token',
      })
      await expect(survivingOp).resolves.toBeUndefined()
      expect(sharedResolver).toHaveBeenCalledTimes(2)
      expect(sharedServer.calls).toHaveLength(1)

      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it.each(['identity', 'paused', 'abort'] as const)(
    'synchronously revalidates %s after bearer resolution before dispatch on initial and retry tries',
    async (kind) => {
      for (const onRetry of [false, true]) {
        const fixture = createSyntheticContinuityProbeFixture(onRetry ? 96 : 95)
        const handle = makeProbeHandle(
          fixture.binding.attemptId,
          fixture.binding.probeObjectToken
        )
        const abortController = new AbortController()
        let attemptSeen = 0
        let releaseBearer!: () => void
        let bearerPending!: () => void
        const waitForBearer = new Promise<void>((resolve) => {
          bearerPending = resolve
        })
        let alive = true
        const server = createMockProbeServer({
          writeToken: 'syn_sync_check_token',
          readToken: 'syn_sync_check_token',
          intercept: (_op, _call, count) =>
            onRetry && count === 1
              ? jsonResponse({ ok: false, error: 'unavailable' }, 503)
              : null,
        })
        const onUpgradeRequired = vi.fn()
        const port = createHttpContinuityProbePort({
          baseUrl: BASE_URL,
          expectedAccountId: fixture.accountId,
          expectedKeyEpoch: 2,
          expectedKeyGeneration: 3,
          maxRetries: onRetry ? 1 : 0,
          retryBaseDelayMs: 0,
          retryMaxDelayMs: 0,
          signal: kind === 'abort' ? abortController.signal : undefined,
          onUpgradeRequired,
          getActiveIdentity: () =>
            !alive && kind === 'identity'
              ? null
              : {
                  accountId: fixture.accountId,
                  keyEpoch: 2,
                  keyGeneration: 3,
                  protocolVersion: 2,
                  sessionAccepted: true,
                },
          paused: () => !alive && kind === 'paused',
          resolveSessionBearer: ({ sessionId }) => {
            attemptSeen += 1
            if (onRetry && attemptSeen === 1) {
              return Promise.resolve({
                sessionId,
                accountId: fixture.accountId,
                keyEpoch: 2,
                keyGeneration: 3,
                protocolVersion: 2,
                sessionAccepted: true,
                authorization: 'Bearer syn_sync_check_token',
              })
            }
            return new Promise((resolve) => {
              releaseBearer = () =>
                resolve({
                  sessionId,
                  accountId: fixture.accountId,
                  keyEpoch: 2,
                  keyGeneration: 3,
                  protocolVersion: 2,
                  sessionAccepted: true,
                  authorization: 'Bearer syn_sync_check_token',
                })
              bearerPending()
            })
          },
          fetchImpl: server.fetchImpl,
        })

        const run = port
          .delete(handle, {
            ...fixture.binding,
            sessionId: fixture.writeSessionId,
          })
          .catch((error: unknown) => error)

        await waitForBearer
        releaseBearer()
        queueMicrotask(() => {
          alive = false
          if (kind === 'abort') abortController.abort()
        })

        const caught = await run
        expect(server.calls).toHaveLength(onRetry ? 1 : 0)
        if (kind === 'identity') {
          expect(caught).toMatchObject({
            name: 'ContinuityProbeClientError',
            code: 'identity_mismatch',
          })
        } else if (kind === 'paused') {
          expect(caught).toBeInstanceOf(AccountSessionError)
          expect(caught).toMatchObject({
            failure: 'upgrade',
            status: 426,
            serverCode: 'upgrade_required',
          })
          expect(onUpgradeRequired).not.toHaveBeenCalled()
        } else {
          expect(caught).toMatchObject({
            name: 'HttpError',
            kind: 'cancelled',
          })
        }
      }
    }
  )

  it('does not retry 410 attempt_timed_out/gone or 409 stale_attempt and sanitizes error payloads', async () => {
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
        status: 410,
        code: 'internal_probe_gone_secret',
        expectedServerCode: null,
      },
      {
        status: 409,
        code: 'internal_probe_conflict_secret',
        expectedServerCode: null,
      },
    ]

    for (const [index, testCase] of cases.entries()) {
      const h = makeHarness(100 + index, {
        maxRetries: 2,
        intercept: () =>
          jsonResponse(
            {
              ok: false,
              error: testCase.code,
              code: testCase.code,
              detail: `sensitive_${h.fixture.accountId}_${h.writeToken}`,
            },
            testCase.status
          ),
      })

      const caught = await h.port
        .delete(h.handle, {
          ...h.fixture.binding,
          sessionId: h.fixture.writeSessionId,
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
      expect(serialized).not.toContain('internal_probe_gone_secret')
      expect(serialized).not.toContain('internal_probe_conflict_secret')
      expect(serialized).not.toContain(h.fixture.accountId)
      expect(serialized).not.toContain(h.fixture.writeSessionId)
      expect(serialized).not.toContain(h.writeToken)
    }
  })
})
