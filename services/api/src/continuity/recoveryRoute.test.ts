import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES,
  CONTINUITY_RECOVERY_HANDOFF_LIMITS,
  CONTINUITY_RECOVERY_HANDOFF_PATH,
  CONTINUITY_RECOVERY_MIGRATION_VERSION,
  CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
  parseContinuityRecoveryHandoffResponseJson,
  parseContinuityRecoveryStartVerificationResponseJson,
  type ContinuityRecoveryHandoffAuthorizedWireResponse,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
  type ContinuityRecoveryStartVerificationAuthorizedWireResponse,
  type ContinuityRecoveryStartVerificationWireResponse,
} from '@shared/continuity/recoveryHandoff'
import { encodeBase64Url } from '@shared/pq/proofs'
import { accessTokenKeys, signAccessToken } from '../accounts/tokens'
import { app as realApp } from '../app'
import { bytesToBase64Url } from '../crypto'
import { failQueries, makeMemoryD1, type MemoryD1 } from '../test/memoryD1'
import { recordSentryEvents, type SentryRecorder } from '../test/sentry'
import type { AppEnv, Environment } from '../types'
import {
  createContinuityRecoveryHandlers,
  type ContinuityRecoveryAuthorizeHandler,
  type ContinuityRecoveryEnabledCheck,
  type ContinuityRecoveryStartVerificationHandler,
} from './recoveryRoute'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }))

const BASE_TIME = Date.UTC(2026, 11, 1, 12, 0, 0)
const BASE_URL = 'https://api.witnesswork.app'
const TOKEN_SECRET = 'synthetic-continuity-recovery-route-token-secret-0123456789'
const V2 = CONTINUITY_RECOVERY_MIGRATION_VERSION

interface LimiterState {
  putRemaining: number
  readRemaining: number
}

let d1: MemoryD1 & D1Database
let env: Environment
let limiterState: LimiterState
let recorder: SentryRecorder
let consoleErrors: string[]
let ipCounter = 0

const freshIp = () =>
  `198.18.${(++ipCounter >> 8) & 255}.${ipCounter & 255}`

const makeLimiter = (kind: 'put' | 'read'): RateLimit => ({
  limit: async () => {
    if (kind === 'put') {
      if (limiterState.putRemaining <= 0) return { success: false }
      limiterState.putRemaining -= 1
      return { success: true }
    }
    if (limiterState.readRemaining <= 0) return { success: false }
    limiterState.readRemaining -= 1
    return { success: true }
  },
})

const createTestEnv = (overrides: Partial<Environment> = {}): Environment =>
  ({
    APP_ATTEST_ENVIRONMENT: 'production',
    ACCOUNT_TOKEN_SECRET: TOKEN_SECRET,
    ACCOUNTS_DB: d1,
    BUDDIES_BLOB_PUT_LIMITER: makeLimiter('put'),
    BUDDIES_READ_LIMITER: makeLimiter('read'),
    BUDDIES_WRITE_LIMITER: makeLimiter('put'),
    BUDDIES_RATE_LIMITER: makeLimiter('read'),
    BUDDIES_REGISTER_LIMITER: makeLimiter('put'),
    BUDDIES_BLOB_GET_LIMITER: makeLimiter('read'),
    RATE_LIMITER: { limit: async () => ({ success: true }) },
    CF_VERSION_METADATA: {
      id: 'test',
      tag: '',
      timestamp: '2026-12-01T00:00:00Z',
    },
    ...overrides,
  }) as Environment

const syntheticBytes = (length: number, prefixByte: number, seed: number) => {
  const bytes = new Uint8Array(length)
  bytes[0] = prefixByte
  bytes[1] = (seed >> 8) & 0xff
  bytes[2] = seed & 0xff
  for (let i = 3; i < length; i++) {
    bytes[i] = (seed * 31 + i * 17 + prefixByte) & 0xff
  }
  return bytes
}

const syntheticId16 = (prefixByte: number, seed: number): string =>
  bytesToBase64Url(syntheticBytes(16, prefixByte, seed))

const syntheticChallenge24 = (seed: number): string =>
  bytesToBase64Url(syntheticBytes(24, 0xc4, seed))

const syntheticPubKey = (seed: number): string =>
  bytesToBase64Url(syntheticBytes(32, 0x73, seed))

const seedAccount = (params: {
  accountId: string
  seed: number
  status?: 'active' | 'suspended'
  keyEpoch?: number
  commitProof?: boolean
  minimumVersion?: number
  proofGeneration?: number
  proofKeyEpoch?: number
}) => {
  const keyEpoch = params.keyEpoch ?? 1
  d1.db
    .prepare(
      `INSERT INTO accounts (id, account_pub, status, created_at, key_epoch, created_via)
       VALUES (?, ?, ?, ?, ?, 'app')`
    )
    .run(
      params.accountId,
      syntheticPubKey(params.seed),
      params.status ?? 'active',
      BASE_TIME,
      keyEpoch
    )

  if (params.commitProof !== false) {
    d1.db.exec('DROP TRIGGER IF EXISTS account_proof_commit_window')
    d1.db
      .prepare(
        `INSERT INTO account_proofs (account_id, minimum_version, public_key, generation, key_epoch, committed_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.accountId,
        params.minimumVersion ?? 2,
        syntheticPubKey(params.seed + 10_000),
        params.proofGeneration ?? 1,
        params.proofKeyEpoch ?? keyEpoch,
        BASE_TIME
      )
  }
}

interface SeededSession {
  accountId: string
  sessionId: string
  platform: 'ios' | 'android' | 'web' | 'dev'
  keyEpoch: number
  proofVersion: 1 | 2
  accessToken: string
}

const seedSession = async (params: {
  accountId: string
  sessionId: string
  seed: number
  platform?: 'ios' | 'android' | 'web' | 'dev'
  proofVersion?: 1 | 2
  tokenProofVersion?: 1 | 2
  keyEpoch?: number
  tokenKeyEpoch?: number
  revokedAt?: number | null
  expiresAt?: number
  tokenNow?: number
  tokenSecretOverride?: string
}): Promise<SeededSession> => {
  const platform = params.platform ?? 'ios'
  const proofVersion = params.proofVersion ?? 2
  const keyEpoch = params.keyEpoch ?? 1
  const expiresAt = params.expiresAt ?? BASE_TIME + 90 * 24 * 60 * 60 * 1000
  d1.db
    .prepare(
      `INSERT INTO account_sessions
        (id, account_id, platform, refresh_hash, created_at, expires_at, revoked_at, method, key_epoch, proof_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'attestation', ?, ?)`
    )
    .run(
      params.sessionId,
      params.accountId,
      platform,
      syntheticPubKey(params.seed + 50_000),
      BASE_TIME,
      expiresAt,
      params.revokedAt ?? null,
      keyEpoch,
      proofVersion
    )

  const keys = await accessTokenKeys({
    ...env,
    ...(params.tokenSecretOverride !== undefined
      ? { ACCOUNT_TOKEN_SECRET: params.tokenSecretOverride }
      : {}),
  })
  if (!keys) throw new Error('missing test token keys')
  const tokenProofVersion = params.tokenProofVersion ?? proofVersion
  const { accessToken } = await signAccessToken(
    keys,
    {
      accountId: params.accountId,
      sessionId: params.sessionId,
      platform,
      keyEpoch: params.tokenKeyEpoch ?? keyEpoch,
      ...(tokenProofVersion === 2 ? { proofVersion: 2 as const } : {}),
    },
    params.tokenNow ?? BASE_TIME
  )

  return {
    accountId: params.accountId,
    sessionId: params.sessionId,
    platform,
    keyEpoch,
    proofVersion,
    accessToken,
  }
}

const makeWireRequest = (
  session: Pick<SeededSession, 'accountId' | 'sessionId' | 'keyEpoch'>,
  seed: number,
  overrides: Partial<ContinuityRecoveryHandoffWireRequest> = {}
): ContinuityRecoveryHandoffWireRequest => ({
  accountId: session.accountId,
  migrationVersion: V2,
  sessionId: session.sessionId,
  source: {
    attemptId: syntheticId16(0xa1, seed),
    challenge: syntheticChallenge24(seed),
    probeObjectToken: syntheticId16(0xb1, seed),
  },
  destination: {
    attemptId: syntheticId16(0xa2, seed + 100),
    challenge: syntheticChallenge24(seed + 100),
    probeObjectToken: syntheticId16(0xb2, seed + 100),
  },
  deviceMode: 'returning_device',
  targetKeyEpoch: session.keyEpoch,
  targetKeyGeneration: 1,
  ...overrides,
})

const makeAuthorizedHandoffResponse = (
  request: ContinuityRecoveryHandoffWireRequest,
  overrides: Partial<ContinuityRecoveryHandoffAuthorizedWireResponse> = {}
): ContinuityRecoveryHandoffAuthorizedWireResponse => ({
  authorized: true,
  accountId: request.accountId,
  migrationVersion: request.migrationVersion,
  sessionId: request.sessionId,
  source: { ...request.source },
  destination: { ...request.destination },
  deviceMode: request.deviceMode,
  targetKeyEpoch: request.targetKeyEpoch,
  targetKeyGeneration: request.targetKeyGeneration,
  isRecovery: true,
  isCurrentAttempt: true,
  attemptStatus: 'started',
  deadlineAt: BASE_TIME + 15 * 60 * 1000,
  rolloutStatus: 'active',
  verificationAndRecoveryOpen: true,
  stickyIncidentPresent: false,
  stickyIncidentCount: 0,
  unremediatedIncidentBlocking: false,
  skippedAttemptIds: [],
  verificationStarted: false,
  ...overrides,
})

const makeAuthorizedStartResponse = (
  request: ContinuityRecoveryHandoffWireRequest,
  overrides: Partial<ContinuityRecoveryStartVerificationAuthorizedWireResponse> = {}
): ContinuityRecoveryStartVerificationAuthorizedWireResponse => ({
  ...makeAuthorizedHandoffResponse(request, {
    attemptStatus: 'verifying',
    verificationStarted: true,
  }),
  ...overrides,
  verificationStarted: true,
})

const streamChunks = (
  chunks: Uint8Array[],
  hooks?: {
    onPull?: (index: number) => void
    onCancel?: () => void
  }
): ReadableStream<Uint8Array> => {
  let index = 0
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (index >= chunks.length) {
          controller.close()
          return
        }
        hooks?.onPull?.(index)
        controller.enqueue(chunks[index++])
      },
      cancel() {
        hooks?.onCancel?.()
      },
    },
    { highWaterMark: 0 }
  )
}

const mountTestApp = (options?: {
  enabled?: ContinuityRecoveryEnabledCheck
  authorize?: ContinuityRecoveryAuthorizeHandler
  startVerification?: ContinuityRecoveryStartVerificationHandler
}) => {
  const enabled = vi.fn<ContinuityRecoveryEnabledCheck>(
    options?.enabled ?? (() => true)
  )
  const authorize = vi.fn<ContinuityRecoveryAuthorizeHandler>(
    options?.authorize ??
      (async (_env, _auth, request) => makeAuthorizedHandoffResponse(request))
  )
  const startVerification = vi.fn<ContinuityRecoveryStartVerificationHandler>(
    options?.startVerification ??
      (async (_env, _auth, request) => makeAuthorizedStartResponse(request))
  )

  const handlers = createContinuityRecoveryHandlers({
    enabled,
    authorize,
    startVerification,
  })

  const mounted = new Hono<AppEnv>()
  mounted.post(CONTINUITY_RECOVERY_HANDOFF_PATH, handlers.handoff)
  mounted.post(
    CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    handlers.startVerification
  )

  return { app: mounted, handlers, enabled, authorize, startVerification }
}

const sendRequest = async (
  targetApp: Hono<AppEnv>,
  path: string,
  body: unknown,
  options: {
    method?: string
    token?: string
    headers?: Record<string, string | null>
    envOverride?: Environment
    rawBody?: BodyInit | null
    ip?: string
  } = {}
) => {
  const headers = new Headers()
  headers.set('cf-connecting-ip', options.ip ?? freshIp())
  if (options.token !== undefined) {
    headers.set('authorization', `Bearer ${options.token}`)
  }
  const hasRawBody = options.rawBody !== undefined
  const serialized =
    !hasRawBody && body !== undefined ? JSON.stringify(body) : undefined
  if (hasRawBody || serialized !== undefined) {
    headers.set('content-type', 'application/json')
  }
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    if (v === null) headers.delete(k)
    else headers.set(k, v)
  }

  const requestInit: RequestInit & { duplex?: 'half' } = {
    method: options.method ?? 'POST',
    headers,
  }
  if (hasRawBody) {
    if (options.rawBody !== null) {
      requestInit.body = options.rawBody
      if (options.rawBody instanceof ReadableStream) {
        requestInit.duplex = 'half'
      }
    }
  } else if (serialized !== undefined) {
    requestInit.body = serialized
  }

  const response = await targetApp.request(
    new Request(`${BASE_URL}${path}`, requestInit),
    undefined,
    options.envOverride ?? env
  )
  const rawText = await response.text()
  let parsed: unknown = null
  try {
    parsed = JSON.parse(rawText)
  } catch {
    parsed = null
  }
  return {
    status: response.status,
    headers: response.headers,
    body: parsed,
    rawText,
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(BASE_TIME)
  d1 = makeMemoryD1()
  limiterState = { putRemaining: 100, readRemaining: 100 }
  env = createTestEnv()
  recorder = recordSentryEvents()
  consoleErrors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    consoleErrors.push(args.map((arg) => String(arg)).join(' '))
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  recorder.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  d1.db.close()
})

describe('continuity recovery HTTP route handlers (dormant)', () => {
  it('requires explicit injected callbacks with no defaults, snapshots config, and remains unmounted on the main app', async () => {
    const validEnabled: ContinuityRecoveryEnabledCheck = () => true
    const validAuthorize: ContinuityRecoveryAuthorizeHandler = async (
      _e,
      _a,
      req
    ) => makeAuthorizedHandoffResponse(req)
    const validStart: ContinuityRecoveryStartVerificationHandler = async (
      _e,
      _a,
      req
    ) => makeAuthorizedStartResponse(req)

    expect(() =>
      createContinuityRecoveryHandlers(null as unknown as never)
    ).toThrow(TypeError)
    expect(() =>
      createContinuityRecoveryHandlers([] as unknown as never)
    ).toThrow(TypeError)
    expect(() =>
      createContinuityRecoveryHandlers({
        authorize: validAuthorize,
        startVerification: validStart,
      } as unknown as never)
    ).toThrow(TypeError)
    expect(() =>
      createContinuityRecoveryHandlers({
        enabled: validEnabled,
        startVerification: validStart,
      } as unknown as never)
    ).toThrow(TypeError)
    expect(() =>
      createContinuityRecoveryHandlers({
        enabled: validEnabled,
        authorize: validAuthorize,
      } as unknown as never)
    ).toThrow(TypeError)

    // Mutating options after factory construction cannot swap callbacks.
    const mutableOptions = {
      enabled: vi.fn(validEnabled),
      authorize: vi.fn(validAuthorize),
      startVerification: vi.fn(validStart),
    }
    const handlers = createContinuityRecoveryHandlers(mutableOptions)
    expect(Object.isFrozen(handlers)).toBe(true)

    const swappedAuthorize = vi.fn(validAuthorize)
    mutableOptions.authorize = swappedAuthorize
    const accountId = syntheticId16(0x10, 1)
    seedAccount({ accountId, seed: 1 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x20, 1),
      seed: 1,
    })
    const testApp = new Hono<AppEnv>()
    testApp.post(CONTINUITY_RECOVERY_HANDOFF_PATH, handlers.handoff)
    const res = await sendRequest(
      testApp,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      makeWireRequest(session, 1),
      { token: session.accessToken }
    )
    expect(res.status).toBe(200)
    expect(swappedAuthorize).not.toHaveBeenCalled()
    expect(mutableOptions.startVerification).not.toHaveBeenCalled()

    // Main Worker app does not mount either dormant recovery route.
    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      const unmounted = await sendRequest(
        realApp,
        path,
        makeWireRequest(session, 2),
        { token: session.accessToken }
      )
      expect(unmounted.status, path).toBe(404)
    }
  })

  it('enforces exact POST paths and rejects wrong HTTP methods or swapped handler mounts before invoking callbacks', async () => {
    const accountId = syntheticId16(0x11, 2)
    seedAccount({ accountId, seed: 2 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x21, 2),
      seed: 2,
    })
    const wireReq = makeWireRequest(session, 2)
    const { handlers, authorize, startVerification } = mountTestApp()

    const permissiveApp = new Hono<AppEnv>()
    permissiveApp.all(CONTINUITY_RECOVERY_HANDOFF_PATH, handlers.handoff)
    permissiveApp.all(
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      handlers.startVerification
    )
    // Intentionally swapped / wrong path mounts must fail closed.
    permissiveApp.post('/accounts/v1/continuity/recovery/wrong', handlers.handoff)
    permissiveApp.post(
      `${CONTINUITY_RECOVERY_HANDOFF_PATH}/extra`,
      handlers.handoff
    )
    const swappedApp = new Hono<AppEnv>()
    swappedApp.post(
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      handlers.startVerification
    )
    swappedApp.post(
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      handlers.handoff
    )

    for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
      for (const path of [
        CONTINUITY_RECOVERY_HANDOFF_PATH,
        CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      ]) {
        const res = await sendRequest(permissiveApp, path, undefined, {
          method,
          token: session.accessToken,
        })
        expect(res.status, `${method} ${path}`).toBe(405)
        expect(res.body).toEqual({
          ok: false,
          error: 'method_not_allowed',
          code: 'method_not_allowed',
        })
        expect(res.headers.get('allow')).toBe('POST')
        expect(res.headers.get('cache-control')).toBe('no-store')
      }
    }

    for (const wrongPath of [
      '/accounts/v1/continuity/recovery/wrong',
      `${CONTINUITY_RECOVERY_HANDOFF_PATH}/extra`,
    ]) {
      const res = await sendRequest(permissiveApp, wrongPath, wireReq, {
        token: session.accessToken,
      })
      expect(res.status, wrongPath).toBe(404)
      expect(res.body).toEqual({
        ok: false,
        error: 'not_found',
        code: 'not_found',
      })
      expect(res.headers.get('cache-control')).toBe('no-store')
    }

    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      const swappedRes = await sendRequest(swappedApp, path, wireReq, {
        token: session.accessToken,
      })
      expect(swappedRes.status, `swapped ${path}`).toBe(404)
      expect(swappedRes.body).toEqual({
        ok: false,
        error: 'not_found',
        code: 'not_found',
      })
      expect(swappedRes.headers.get('cache-control')).toBe('no-store')
    }

    expect(authorize).not.toHaveBeenCalled()
    expect(startVerification).not.toHaveBeenCalled()
  })

  it('fails closed with 503 disabled unless enabled(env) explicitly returns true and ACCOUNTS_DB is bound', async () => {
    const accountId = syntheticId16(0x12, 3)
    seedAccount({ accountId, seed: 3 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x22, 3),
      seed: 3,
    })
    const wireReq = makeWireRequest(session, 3)

    // Non-true returns from enabled(env) all fail closed with 503 disabled.
    const nonTrueReturns: unknown[] = [
      false,
      undefined,
      null,
      'true',
      1,
      {},
      [],
    ]
    for (const value of nonTrueReturns) {
      const { app, authorize, startVerification } = mountTestApp({
        enabled: (() => value) as ContinuityRecoveryEnabledCheck,
      })
      for (const path of [
        CONTINUITY_RECOVERY_HANDOFF_PATH,
        CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      ]) {
        const res = await sendRequest(app, path, wireReq, {
          token: session.accessToken,
        })
        expect(res.status, `${String(value)} ${path}`).toBe(503)
        expect(res.body).toEqual({
          ok: false,
          error: 'disabled',
          code: 'disabled',
          retryAfter: 60,
        })
        expect(res.headers.get('retry-after')).toBe('60')
        expect(res.headers.get('cache-control')).toBe('no-store')
      }
      expect(authorize).not.toHaveBeenCalled()
      expect(startVerification).not.toHaveBeenCalled()
    }

    // Throwing enabled(env) fails closed with 503 disabled and redacts secrets.
    const throwingSecret = `secret-gate-token-${session.accessToken}`
    const throwingHarness = mountTestApp({
      enabled: () => {
        throw new Error(`gate exploded: ${throwingSecret}`)
      },
    })
    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      const res = await sendRequest(throwingHarness.app, path, wireReq, {
        token: session.accessToken,
      })
      expect(res.status, path).toBe(503)
      expect(res.body).toEqual({
        ok: false,
        error: 'disabled',
        code: 'disabled',
        retryAfter: 60,
      })
      expect(res.rawText).not.toContain(throwingSecret)
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(throwingHarness.authorize).not.toHaveBeenCalled()
    expect(throwingHarness.startVerification).not.toHaveBeenCalled()
    const sentryEvents = await recorder.events()
    expect(JSON.stringify(sentryEvents)).not.toContain(throwingSecret)

    // Missing ACCOUNTS_DB fails closed even when enabled(env) returns true.
    const enabledTrue = mountTestApp({ enabled: () => true })
    const envWithoutDb = createTestEnv({ ACCOUNTS_DB: undefined })
    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      const res = await sendRequest(enabledTrue.app, path, wireReq, {
        token: session.accessToken,
        envOverride: envWithoutDb,
      })
      expect(res.status, `no db ${path}`).toBe(503)
      expect(res.body).toEqual({
        ok: false,
        error: 'disabled',
        code: 'disabled',
        retryAfter: 60,
      })
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
    expect(enabledTrue.enabled).not.toHaveBeenCalled()
    expect(enabledTrue.authorize).not.toHaveBeenCalled()
    expect(enabledTrue.startVerification).not.toHaveBeenCalled()
  })

  it('serves authorized handoff and start-verification responses as HTTP 200 JSON <= 2 KiB, keeps operations strictly separated, and allows suspended accounts', async () => {
    const accountId = syntheticId16(0x13, 10)
    seedAccount({ accountId, seed: 10, keyEpoch: 3, proofGeneration: 2 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x23, 10),
      seed: 10,
      keyEpoch: 3,
      platform: 'android',
    })

    const wireReq = makeWireRequest(session, 10, { targetKeyGeneration: 2 })
    const skippedAttemptIds = Array.from({ length: 8 }, (_, idx) =>
      syntheticId16(0xd0, 500 + idx)
    )

    let capturedAuth: unknown = null
    let capturedReq: unknown = null

    const { app, authorize, startVerification } = mountTestApp({
      authorize: async (receivedEnv, auth, request) => {
        expect(receivedEnv.ACCOUNTS_DB).toBe(d1)
        expect(Object.isFrozen(auth)).toBe(true)
        expect(Object.isFrozen(request)).toBe(true)
        expect(Object.isFrozen(request.source)).toBe(true)
        expect(Object.isFrozen(request.destination)).toBe(true)
        capturedAuth = auth
        capturedReq = request
        return makeAuthorizedHandoffResponse(request, {
          rolloutStatus: 'paused',
          stickyIncidentPresent: true,
          stickyIncidentCount: 2,
          skippedAttemptIds,
          verificationStarted: false,
        })
      },
      startVerification: async (receivedEnv, auth, request) => {
        expect(receivedEnv.ACCOUNTS_DB).toBe(d1)
        expect(Object.isFrozen(auth)).toBe(true)
        expect(Object.isFrozen(request)).toBe(true)
        return makeAuthorizedStartResponse(request, {
          rolloutStatus: 'paused',
          stickyIncidentPresent: true,
          stickyIncidentCount: 2,
          skippedAttemptIds,
        })
      },
    })

    // 1. Read-only handoff: invokes authorize only, never startVerification.
    const handoffRes = await sendRequest(
      app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(handoffRes.status).toBe(200)
    expect(handoffRes.headers.get('content-type')).toBe(
      'application/json; charset=UTF-8'
    )
    expect(handoffRes.headers.get('cache-control')).toBe('no-store')
    expect(
      new TextEncoder().encode(handoffRes.rawText).byteLength
    ).toBeLessThanOrEqual(
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes
    )
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(startVerification).not.toHaveBeenCalled()
    expect(capturedAuth).toEqual({
      accountId: session.accountId,
      sessionId: session.sessionId,
      platform: 'android',
      keyEpoch: 3,
      proofVersion: 2,
    })
    expect(capturedReq).toEqual(wireReq)

    const parsedHandoff = parseContinuityRecoveryHandoffResponseJson(
      handoffRes.rawText,
      wireReq,
      { now: BASE_TIME }
    )
    expect(parsedHandoff.ok).toBe(true)
    if (parsedHandoff.ok && parsedHandoff.response.authorized) {
      expect(parsedHandoff.response.verificationStarted).toBe(false)
      expect(parsedHandoff.response.skippedAttemptIds).toEqual(
        skippedAttemptIds
      )
      expect(parsedHandoff.response.stickyIncidentPresent).toBe(true)
      expect(parsedHandoff.response.stickyIncidentCount).toBe(2)
    }

    // 1b. Read-only handoff also accepts verificationStarted: true when attempt is already verifying.
    const verifyingHarness = mountTestApp({
      authorize: async (_env, _auth, request) =>
        makeAuthorizedHandoffResponse(request, {
          attemptStatus: 'verifying',
          verificationStarted: true,
        }),
    })
    const verifyingHandoffRes = await sendRequest(
      verifyingHarness.app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(verifyingHandoffRes.status).toBe(200)
    expect(verifyingHarness.startVerification).not.toHaveBeenCalled()
    const parsedVerifyingHandoff = parseContinuityRecoveryHandoffResponseJson(
      verifyingHandoffRes.rawText,
      wireReq,
      { now: BASE_TIME }
    )
    expect(parsedVerifyingHandoff.ok).toBe(true)
    if (parsedVerifyingHandoff.ok && parsedVerifyingHandoff.response.authorized) {
      expect(parsedVerifyingHandoff.response.verificationStarted).toBe(true)
      expect(parsedVerifyingHandoff.response.attemptStatus).toBe('verifying')
    }

    // 2. Start-verification: invokes startVerification only, never authorize.
    authorize.mockClear()
    const startRes = await sendRequest(
      app,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(startRes.status).toBe(200)
    expect(startRes.headers.get('content-type')).toBe(
      'application/json; charset=UTF-8'
    )
    expect(startRes.headers.get('cache-control')).toBe('no-store')
    expect(
      new TextEncoder().encode(startRes.rawText).byteLength
    ).toBeLessThanOrEqual(
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes
    )
    expect(startVerification).toHaveBeenCalledTimes(1)
    expect(authorize).not.toHaveBeenCalled()

    const parsedStart = parseContinuityRecoveryStartVerificationResponseJson(
      startRes.rawText,
      wireReq,
      { now: BASE_TIME }
    )
    expect(parsedStart.ok).toBe(true)
    if (parsedStart.ok && parsedStart.response.authorized) {
      expect(parsedStart.response.verificationStarted).toBe(true)
      expect(parsedStart.response.attemptStatus).toBe('verifying')
    }

    // 3. Suspended accounts retain access to continuity recovery routes.
    const suspendedId = syntheticId16(0x13, 11)
    seedAccount({ accountId: suspendedId, seed: 11, status: 'suspended' })
    const suspendedSession = await seedSession({
      accountId: suspendedId,
      sessionId: syntheticId16(0x23, 11),
      seed: 11,
    })
    const suspendedReq = makeWireRequest(suspendedSession, 11)
    const suspendedRes = await sendRequest(
      app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      suspendedReq,
      { token: suspendedSession.accessToken }
    )
    expect(suspendedRes.status).toBe(200)
  })

  it('returns every valid typed denial as HTTP 200 per client contract on both routes', async () => {
    const accountId = syntheticId16(0x14, 20)
    seedAccount({ accountId, seed: 20 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x24, 20),
      seed: 20,
    })
    const wireReq = makeWireRequest(session, 20)

    for (const code of CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES) {
      const denied: ContinuityRecoveryHandoffWireResponse = {
        authorized: false,
        code,
      }
      const { app } = mountTestApp({
        authorize: async () => denied,
        startVerification: async () => denied,
      })

      const handoffRes = await sendRequest(
        app,
        CONTINUITY_RECOVERY_HANDOFF_PATH,
        wireReq,
        { token: session.accessToken }
      )
      expect(handoffRes.status, `handoff ${code}`).toBe(200)
      expect(handoffRes.headers.get('cache-control')).toBe('no-store')
      expect(handoffRes.headers.get('content-type')).toBe(
        'application/json; charset=UTF-8'
      )
      expect(handoffRes.body).toEqual(denied)
      expect(
        parseContinuityRecoveryHandoffResponseJson(
          handoffRes.rawText,
          wireReq,
          { now: BASE_TIME }
        )
      ).toEqual({ ok: true, response: denied })

      const startRes = await sendRequest(
        app,
        CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
        wireReq,
        { token: session.accessToken }
      )
      expect(startRes.status, `start ${code}`).toBe(200)
      expect(startRes.headers.get('cache-control')).toBe('no-store')
      expect(startRes.body).toEqual(denied)
      expect(
        parseContinuityRecoveryStartVerificationResponseJson(
          startRes.rawText,
          wireReq,
          { now: BASE_TIME }
        )
      ).toEqual({ ok: true, response: denied })
    }
  })

  it('enforces live committed v2 sessions, preserves 426 upgrade_required on committed downgrade, and refuses uncommitted v1 or invalid tokens with 401', async () => {
    const { app, authorize, startVerification } = mountTestApp()

    const committedAccount = syntheticId16(0x15, 30)
    seedAccount({
      accountId: committedAccount,
      seed: 30,
      keyEpoch: 2,
      minimumVersion: 2,
      proofKeyEpoch: 2,
    })

    const liveV2 = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 30),
      seed: 30,
      proofVersion: 2,
      keyEpoch: 2,
    })
    const revokedV2 = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 31),
      seed: 31,
      proofVersion: 2,
      keyEpoch: 2,
      revokedAt: BASE_TIME - 1_000,
    })
    const expiredV2 = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 32),
      seed: 32,
      proofVersion: 2,
      keyEpoch: 2,
      expiresAt: BASE_TIME - 1_000,
    })
    const staleEpochV2 = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 33),
      seed: 33,
      proofVersion: 2,
      keyEpoch: 2,
      tokenKeyEpoch: 1,
    })
    const obsoleteV1OnCommitted = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 34),
      seed: 34,
      proofVersion: 1,
      keyEpoch: 2,
    })
    const mismatchedV2TokenOnV1Session = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 35),
      seed: 35,
      proofVersion: 1,
      tokenProofVersion: 2,
      keyEpoch: 2,
    })
    const wrongSecretV2 = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 36),
      seed: 36,
      proofVersion: 2,
      keyEpoch: 2,
      tokenSecretOverride: 'different-secret-012345678901234567890123456789',
    })
    const expiredAccessToken = await seedSession({
      accountId: committedAccount,
      sessionId: syntheticId16(0x25, 37),
      seed: 37,
      proofVersion: 2,
      keyEpoch: 2,
      tokenNow: BASE_TIME - 60 * 60 * 1000,
    })

    const uncommittedAccount = syntheticId16(0x15, 38)
    seedAccount({
      accountId: uncommittedAccount,
      seed: 38,
      commitProof: false,
      keyEpoch: 1,
    })
    const uncommittedV1 = await seedSession({
      accountId: uncommittedAccount,
      sessionId: syntheticId16(0x25, 38),
      seed: 38,
      proofVersion: 1,
      keyEpoch: 1,
    })
    const uncommittedV2Claim = await seedSession({
      accountId: uncommittedAccount,
      sessionId: syntheticId16(0x25, 39),
      seed: 39,
      proofVersion: 2,
      keyEpoch: 1,
    })

    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      // Missing token -> 401 with WWW-Authenticate.
      const noAuth = await sendRequest(app, path, makeWireRequest(liveV2, 30))
      expect(noAuth.status, `no auth ${path}`).toBe(401)
      expect(noAuth.headers.get('www-authenticate')).toBe(
        'Bearer error="invalid_token"'
      )
      expect(noAuth.headers.get('cache-control')).toBe('no-store')

      // Missing ACCOUNT_TOKEN_SECRET -> 503 disabled.
      const noSecret = await sendRequest(
        app,
        path,
        makeWireRequest(liveV2, 30),
        {
          token: liveV2.accessToken,
          envOverride: createTestEnv({ ACCOUNT_TOKEN_SECRET: undefined }),
        }
      )
      expect(noSecret.status, `no secret ${path}`).toBe(503)
      expect(noSecret.body).toMatchObject({ code: 'disabled' })

      // Revoked, expired DB session, wrong secret, expired token, mismatched version, uncommitted v1/v2 -> 401.
      for (const [label, sess] of [
        ['revoked', revokedV2],
        ['expired-db', expiredV2],
        ['wrong-secret', wrongSecretV2],
        ['expired-jwt', expiredAccessToken],
        ['mismatched-v2-on-v1', mismatchedV2TokenOnV1Session],
        ['uncommitted-v1', uncommittedV1],
        ['uncommitted-v2', uncommittedV2Claim],
      ] as const) {
        const res = await sendRequest(app, path, makeWireRequest(sess, 30), {
          token: sess.accessToken,
        })
        expect(res.status, `${label} ${path}`).toBe(401)
        expect(res.body).toEqual({
          ok: false,
          error: 'unauthorized',
          code: 'unauthorized',
        })
        expect(res.headers.get('www-authenticate')).toBe(
          'Bearer error="invalid_token"'
        )
        expect(res.headers.get('cache-control')).toBe('no-store')
      }

      // Stale keyEpoch -> 401 unauthorized with reason: key_changed.
      const staleEpochRes = await sendRequest(
        app,
        path,
        makeWireRequest(staleEpochV2, 30, { targetKeyEpoch: 1 }),
        { token: staleEpochV2.accessToken }
      )
      expect(staleEpochRes.status, `stale epoch ${path}`).toBe(401)
      expect(staleEpochRes.body).toEqual({
        ok: false,
        error: 'unauthorized',
        code: 'unauthorized',
        reason: 'key_changed',
      })
      expect(staleEpochRes.headers.get('cache-control')).toBe('no-store')

      // Committed v2 downgrade (v1 session below committed minimum 2) -> existing 426 upgrade_required flow.
      const downgradeRes = await sendRequest(
        app,
        path,
        makeWireRequest(obsoleteV1OnCommitted, 30),
        { token: obsoleteV1OnCommitted.accessToken }
      )
      expect(downgradeRes.status, `downgrade ${path}`).toBe(426)
      expect(downgradeRes.body).toEqual({
        ok: false,
        error: 'upgrade_required',
        code: 'upgrade_required',
      })
      expect(downgradeRes.headers.get('cache-control')).toBe('no-store')
    }

    expect(authorize).not.toHaveBeenCalled()
    expect(startVerification).not.toHaveBeenCalled()

    // D1 error during live-session auth -> sanitized 500 internal with DatabaseError.
    const failingD1 = failQueries(
      d1,
      /account_sessions/i,
      `D1_ERROR: auth read failed account=${committedAccount} session=${liveV2.sessionId}`
    )
    const authDbErr = await sendRequest(
      app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      makeWireRequest(liveV2, 30),
      { token: liveV2.accessToken }
    )
    failingD1.mockRestore()
    expect(authDbErr.status).toBe(500)
    expect(authDbErr.body).toEqual({
      ok: false,
      error: 'internal',
      code: 'internal',
    })
    expect(authDbErr.headers.get('cache-control')).toBe('no-store')
    const sentryText = JSON.stringify(await recorder.events())
    expect(sentryText).not.toContain(committedAccount)
    expect(sentryText).not.toContain(liveV2.sessionId)
    expect(authorize).not.toHaveBeenCalled()
  })

  it('enforces bounded streamed 1 KiB raw JSON, Content-Type, duplicate keys, canonical encoding, and exact shared codec fields', async () => {
    const accountId = syntheticId16(0x16, 40)
    seedAccount({ accountId, seed: 40 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x26, 40),
      seed: 40,
    })
    const wireReq = makeWireRequest(session, 40)
    const canonicalJson = JSON.stringify(wireReq)
    const { app, authorize, startVerification } = mountTestApp()

    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      // Missing / non-JSON Content-Type -> 400.
      expect(
        (
          await sendRequest(app, path, wireReq, {
            token: session.accessToken,
            headers: { 'content-type': 'text/plain' },
          })
        ).status
      ).toBe(400)
      expect(
        (
          await sendRequest(app, path, wireReq, {
            token: session.accessToken,
            headers: { 'content-type': null },
          })
        ).status
      ).toBe(400)

      // Declared Content-Length > 1024 -> 413 too_large; invalid Content-Length -> 400.
      for (const declared of [
        String(CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes + 1),
        '4096',
        '9007199254740992',
      ]) {
        const res = await sendRequest(app, path, wireReq, {
          token: session.accessToken,
          headers: { 'content-length': declared },
        })
        expect(res.status, `${path} cl=${declared}`).toBe(413)
        expect(res.body).toEqual({
          ok: false,
          error: 'too_large',
          code: 'too_large',
        })
        expect(res.headers.get('cache-control')).toBe('no-store')
      }
      for (const badLength of ['-1', 'abc', '10.5', '', '10, 10']) {
        const res = await sendRequest(app, path, wireReq, {
          token: session.accessToken,
          headers: { 'content-length': badLength },
        })
        expect(res.status, `${path} bad cl=${badLength}`).toBe(400)
      }

      // Streamed body > 1024 bytes WITHOUT Content-Length -> 413 and cancels stream early.
      const pulledChunks: number[] = []
      let cancelled = false
      const chunks = Array.from({ length: 10 }, () =>
        new Uint8Array(256).fill(0x20)
      )
      const streamedOver = await sendRequest(app, path, undefined, {
        token: session.accessToken,
        headers: { 'content-length': null },
        rawBody: streamChunks(chunks, {
          onPull: (i) => pulledChunks.push(i),
          onCancel: () => {
            cancelled = true
          },
        }),
      })
      expect(streamedOver.status, `stream over ${path}`).toBe(413)
      expect(streamedOver.body).toEqual({
        ok: false,
        error: 'too_large',
        code: 'too_large',
      })
      // 5 chunks * 256 = 1280 > 1024; stream must cancel before pulling remaining chunks.
      expect(cancelled).toBe(true)
      expect(pulledChunks.length).toBeLessThanOrEqual(5)

      // Multi-byte UTF-8 body whose char length <= 1024 but byte length > 1024 -> 413 too_large.
      const multiByteText = `"${'é'.repeat(513)}"`
      expect(multiByteText.length).toBeLessThanOrEqual(
        CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
      )
      const multiByteBytes = new TextEncoder().encode(multiByteText)
      expect(multiByteBytes.byteLength).toBeGreaterThan(
        CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
      )
      const multiByteRes = await sendRequest(app, path, undefined, {
        token: session.accessToken,
        headers: { 'content-length': null },
        rawBody: streamChunks([multiByteBytes]),
      })
      expect(multiByteRes.status, `multibyte ${path}`).toBe(413)

      // Lying small Content-Length with > 1024 streamed bytes -> 413 too_large.
      const padded1025 =
        ' '.repeat(
          CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes +
            1 -
            canonicalJson.length
        ) + canonicalJson
      const lyingLengthRes = await sendRequest(app, path, undefined, {
        token: session.accessToken,
        headers: { 'content-length': '64' },
        rawBody: streamChunks([
          new TextEncoder().encode(padded1025.slice(0, 512)),
          new TextEncoder().encode(padded1025.slice(512)),
        ]),
      })
      expect(lyingLengthRes.status, `lying cl ${path}`).toBe(413)

      // Invalid UTF-8 bytes -> 400 bad_request.
      const invalidUtf8 = await sendRequest(app, path, undefined, {
        token: session.accessToken,
        headers: { 'content-length': null },
        rawBody: streamChunks([new Uint8Array([0xff, 0xfe, 0xfd])]),
      })
      expect(invalidUtf8.status, `invalid utf8 ${path}`).toBe(400)

      // Empty body -> 400 bad_request.
      const emptyBody = await sendRequest(app, path, undefined, {
        token: session.accessToken,
        rawBody: '',
      })
      expect(emptyBody.status, `empty ${path}`).toBe(400)

      // Duplicate top-level key -> 400 bad_request.
      const dupTopKey = canonicalJson.replace(
        '"migrationVersion":2',
        '"migrationVersion":2,"migrationVersion":2'
      )
      expect(
        (
          await sendRequest(app, path, undefined, {
            token: session.accessToken,
            rawBody: dupTopKey,
          })
        ).status
      ).toBe(400)

      // Duplicate nested key inside source binding -> 400 bad_request.
      const dupNestedKey = canonicalJson.replace(
        `"attemptId":"${wireReq.source.attemptId}"`,
        `"attemptId":"${wireReq.source.attemptId}","attemptId":"${wireReq.source.attemptId}"`
      )
      expect(
        (
          await sendRequest(app, path, undefined, {
            token: session.accessToken,
            rawBody: dupNestedKey,
          })
        ).status
      ).toBe(400)

      // Non-canonical JSON encodings (escaped key/string, 2.0, 1e0, -0) -> 400.
      const nonCanonicalPayloads = [
        canonicalJson.replace('"deviceMode"', '"device\\u004dode"'),
        canonicalJson.replace('"migrationVersion":2', '"migrationVersion":2.0'),
        canonicalJson.replace('"targetKeyEpoch":1', '"targetKeyEpoch":1e0'),
        canonicalJson.replace(
          '"targetKeyGeneration":1',
          '"targetKeyGeneration":-0'
        ),
      ]
      for (const raw of nonCanonicalPayloads) {
        const res = await sendRequest(app, path, undefined, {
          token: session.accessToken,
          rawBody: raw,
        })
        expect(res.status, `non-canonical ${path}`).toBe(400)
      }

      // Invalid codec payloads: clean_device_restore, v1, extra fields, duplicate source/dest bindings, non-canonical base64url.
      const nonCanonicalAttemptId = `${wireReq.source.attemptId.slice(0, 21)}B`
      const short12 = encodeBase64Url(syntheticBytes(12, 0xaa, 1))
      const invalidPayloads: unknown[] = [
        { ...wireReq, deviceMode: 'clean_device_restore' },
        { ...wireReq, migrationVersion: 1 },
        { ...wireReq, verified: true },
        { ...wireReq, isRecovery: true },
        { ...wireReq, now: BASE_TIME },
        {
          ...wireReq,
          destination: {
            ...wireReq.destination,
            attemptId: wireReq.source.attemptId,
          },
        },
        {
          ...wireReq,
          destination: {
            ...wireReq.destination,
            challenge: wireReq.source.challenge,
          },
        },
        {
          ...wireReq,
          destination: {
            ...wireReq.destination,
            probeObjectToken: wireReq.source.probeObjectToken,
          },
        },
        {
          ...wireReq,
          source: { ...wireReq.source, attemptId: nonCanonicalAttemptId },
        },
        {
          ...wireReq,
          source: { ...wireReq.source, attemptId: short12 },
        },
        { ...wireReq, targetKeyGeneration: 0 },
        { ...wireReq, targetKeyEpoch: -1 },
      ]
      for (const bad of invalidPayloads) {
        const res = await sendRequest(app, path, bad, {
          token: session.accessToken,
        })
        expect(res.status, `${path} ${JSON.stringify(bad)}`).toBe(400)
      }
    }

    expect(authorize).not.toHaveBeenCalled()
    expect(startVerification).not.toHaveBeenCalled()

    // Exact 1024-byte streamed body without Content-Length and with charset parameter -> 200 OK.
    const exact1024 =
      ' '.repeat(
        CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes -
          canonicalJson.length
      ) + canonicalJson
    const exactBytes = new TextEncoder().encode(exact1024)
    expect(exactBytes.byteLength).toBe(
      CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes
    )

    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      const okStreamed = await sendRequest(app, path, undefined, {
        token: session.accessToken,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-length': null,
        },
        rawBody: streamChunks([
          exactBytes.subarray(0, 128),
          exactBytes.subarray(128, 512),
          exactBytes.subarray(512),
        ]),
      })
      expect(okStreamed.status, `exact 1024 ${path}`).toBe(200)
    }
    expect(authorize).toHaveBeenCalledTimes(1)
    expect(startVerification).toHaveBeenCalledTimes(1)
  })

  it('rejects accountId, sessionId, and targetKeyEpoch mismatches against authenticated session before invoking callbacks', async () => {
    const accountA = syntheticId16(0x17, 50)
    const accountB = syntheticId16(0x17, 51)
    seedAccount({ accountId: accountA, seed: 50, keyEpoch: 2 })
    seedAccount({ accountId: accountB, seed: 51, keyEpoch: 2 })
    const sessionA = await seedSession({
      accountId: accountA,
      sessionId: syntheticId16(0x27, 50),
      seed: 50,
      keyEpoch: 2,
    })
    const otherSessionA = await seedSession({
      accountId: accountA,
      sessionId: syntheticId16(0x27, 51),
      seed: 51,
      keyEpoch: 2,
    })

    const { app, authorize, startVerification } = mountTestApp()

    for (const path of [
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
    ]) {
      // Cross-account request -> 403 forbidden.
      const wrongAccount = await sendRequest(
        app,
        path,
        makeWireRequest(sessionA, 50, { accountId: accountB }),
        { token: sessionA.accessToken }
      )
      expect(wrongAccount.status, `wrong account ${path}`).toBe(403)
      expect(wrongAccount.body).toEqual({
        ok: false,
        error: 'forbidden',
        code: 'forbidden',
      })
      expect(wrongAccount.headers.get('cache-control')).toBe('no-store')

      // Cross-session request -> 403 forbidden.
      const wrongSession = await sendRequest(
        app,
        path,
        makeWireRequest(sessionA, 50, { sessionId: otherSessionA.sessionId }),
        { token: sessionA.accessToken }
      )
      expect(wrongSession.status, `wrong session ${path}`).toBe(403)
      expect(wrongSession.body).toEqual({
        ok: false,
        error: 'forbidden',
        code: 'forbidden',
      })
      expect(wrongSession.headers.get('cache-control')).toBe('no-store')

      // Epoch mismatch -> 409 conflict.
      const wrongEpoch = await sendRequest(
        app,
        path,
        makeWireRequest(sessionA, 50, { targetKeyEpoch: 1 }),
        { token: sessionA.accessToken }
      )
      expect(wrongEpoch.status, `wrong epoch ${path}`).toBe(409)
      expect(wrongEpoch.body).toEqual({
        ok: false,
        error: 'conflict',
        code: 'conflict',
      })
      expect(wrongEpoch.headers.get('cache-control')).toBe('no-store')
    }

    expect(authorize).not.toHaveBeenCalled()
    expect(startVerification).not.toHaveBeenCalled()
  })

  it('returns sanitized 500 internal (never 503 disabled) on uncertain start-verification throws and invalid/oversized/mismatched callback responses without retrying or leaking secrets', async () => {
    const accountId = syntheticId16(0x18, 60)
    seedAccount({ accountId, seed: 60 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x28, 60),
      seed: 60,
    })
    const wireReq = makeWireRequest(session, 60)

    const secrets = [
      accountId,
      session.sessionId,
      session.accessToken,
      wireReq.source.attemptId,
      wireReq.source.challenge,
      wireReq.source.probeObjectToken,
      wireReq.destination.attemptId,
      wireReq.destination.challenge,
      wireReq.destination.probeObjectToken,
      'TOP_SECRET_INTERNAL_DETAIL',
    ]

    // 1. Uncertain write throw on startVerification (even if error message says "disabled") -> 500 internal (NOT 503 disabled), no retry, zero leakage.
    const throwStart = mountTestApp({
      startVerification: async () => {
        throw new Error(
          `disabled D1 commit ambiguous: ${secrets.join(' ')}`
        )
      },
    })
    const startThrowRes = await sendRequest(
      throwStart.app,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(startThrowRes.status).toBe(500)
    expect(startThrowRes.body).toEqual({
      ok: false,
      error: 'internal',
      code: 'internal',
    })
    expect(startThrowRes.headers.get('cache-control')).toBe('no-store')
    expect(throwStart.startVerification).toHaveBeenCalledTimes(1)
    expect(throwStart.authorize).not.toHaveBeenCalled()

    // 2. Throw on authorize -> 500 internal (NOT 503 disabled), no retry, zero leakage.
    const throwAuth = mountTestApp({
      authorize: async () => {
        throw new Error(`authorize exploded: ${secrets.join(' ')}`)
      },
    })
    const authThrowRes = await sendRequest(
      throwAuth.app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(authThrowRes.status).toBe(500)
    expect(authThrowRes.body).toEqual({
      ok: false,
      error: 'internal',
      code: 'internal',
    })
    expect(authThrowRes.headers.get('cache-control')).toBe('no-store')
    expect(throwAuth.authorize).toHaveBeenCalledTimes(1)
    expect(throwAuth.startVerification).not.toHaveBeenCalled()

    const sentryEvents = await recorder.events()
    expect(
      sentryEvents.flatMap((event) => event.exception?.values ?? [])
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'OperationError',
          value: 'continuity/recovery/start-verification',
        }),
        expect.objectContaining({
          type: 'OperationError',
          value: 'continuity/recovery/handoff',
        }),
      ])
    )
    const serializedAudit = JSON.stringify({
      startResp: startThrowRes.rawText,
      authResp: authThrowRes.rawText,
      consoleErrors,
      sentryEvents,
    })
    for (const secret of secrets) {
      expect(serializedAudit).not.toContain(secret)
    }

    // 3. Invalid callback responses on startVerification (including verificationStarted: false,
    //    echoed binding mismatch, expired deadline, oversized payload, extra fields, unknown denial code, throwing Proxy)
    //    all become sanitized 500 internal (never 200 and never 503 disabled).
    const invalidStartResponses: unknown[] = [
      // verificationStarted: false violates start-verification wire contract
      {
        ...makeAuthorizedHandoffResponse(wireReq),
        verificationStarted: false,
      },
      // Echoed destination challenge mismatch
      makeAuthorizedStartResponse(wireReq, {
        destination: {
          ...wireReq.destination,
          challenge: syntheticChallenge24(999),
        },
      }),
      // Echoed accountId mismatch
      makeAuthorizedStartResponse(wireReq, {
        accountId: syntheticId16(0x18, 999),
      }),
      // Already-expired deadlineAt
      makeAuthorizedStartResponse(wireReq, {
        deadlineAt: BASE_TIME,
      }),
      // Extra privileged field / > 2 KiB oversized response
      {
        ...makeAuthorizedStartResponse(wireReq),
        leakedSecret: 'x'.repeat(3000),
      },
      // > 8 skippedAttemptIds
      makeAuthorizedStartResponse(wireReq, {
        skippedAttemptIds: Array.from({ length: 9 }, (_, i) =>
          syntheticId16(0xe0, i + 1)
        ),
      }),
      // Invalid denial code ("disabled" is not a wire denial code)
      { authorized: false, code: 'disabled' },
      // Extra field on denied response
      { authorized: false, code: 'not_authorized', detail: 'TOP_SECRET_INTERNAL_DETAIL' },
      // Non-object / null / throwing proxy
      null,
      'invalid',
      new Proxy(
        {},
        {
          get() {
            throw new Error(`proxy exploded: ${accountId}`)
          },
        }
      ),
    ]

    for (const badResponse of invalidStartResponses) {
      const harness = mountTestApp({
        startVerification: async () =>
          badResponse as ContinuityRecoveryStartVerificationWireResponse,
      })
      const res = await sendRequest(
        harness.app,
        CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
        wireReq,
        { token: session.accessToken }
      )
      expect(res.status).toBe(500)
      expect(res.body).toEqual({
        ok: false,
        error: 'internal',
        code: 'internal',
      })
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.rawText).not.toContain('TOP_SECRET_INTERNAL_DETAIL')
      expect(res.rawText).not.toContain(accountId)
      expect(harness.startVerification).toHaveBeenCalledTimes(1)
    }

    // Invalid response on handoff also returns sanitized 500 internal.
    const badHandoffHarness = mountTestApp({
      authorize: async () =>
        makeAuthorizedHandoffResponse(wireReq, {
          deadlineAt: BASE_TIME - 1,
        }),
    })
    const badHandoffRes = await sendRequest(
      badHandoffHarness.app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(badHandoffRes.status).toBe(500)
    expect(badHandoffRes.body).toEqual({
      ok: false,
      error: 'internal',
      code: 'internal',
    })
    expect(badHandoffRes.headers.get('cache-control')).toBe('no-store')
  })

  it('enforces edge rate limits on both routes with 429 Retry-After: 60 and Cache-Control: no-store', async () => {
    const accountId = syntheticId16(0x19, 70)
    seedAccount({ accountId, seed: 70 })
    const session = await seedSession({
      accountId,
      sessionId: syntheticId16(0x29, 70),
      seed: 70,
    })
    const wireReq = makeWireRequest(session, 70)
    const { app, authorize, startVerification } = mountTestApp()

    limiterState.readRemaining = 0
    const handoffLimited = await sendRequest(
      app,
      CONTINUITY_RECOVERY_HANDOFF_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(handoffLimited.status).toBe(429)
    expect(handoffLimited.body).toEqual({
      ok: false,
      error: 'rate_limited',
      code: 'rate_limited',
      retryAfter: 60,
    })
    expect(handoffLimited.headers.get('retry-after')).toBe('60')
    expect(handoffLimited.headers.get('cache-control')).toBe('no-store')

    limiterState.putRemaining = 0
    const startLimited = await sendRequest(
      app,
      CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
      wireReq,
      { token: session.accessToken }
    )
    expect(startLimited.status).toBe(429)
    expect(startLimited.body).toEqual({
      ok: false,
      error: 'rate_limited',
      code: 'rate_limited',
      retryAfter: 60,
    })
    expect(startLimited.headers.get('retry-after')).toBe('60')
    expect(startLimited.headers.get('cache-control')).toBe('no-store')

    expect(authorize).not.toHaveBeenCalled()
    expect(startVerification).not.toHaveBeenCalled()
  })
})
