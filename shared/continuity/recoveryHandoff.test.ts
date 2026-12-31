import { describe, expect, it, vi } from 'vitest'
import type {
  ContinuityAttemptBinding as RunnerAttemptBinding,
  ContinuityRecoveryAuthorityDenialCode as RunnerDenialCode,
  ContinuityRecoveryHandoffAuthorityRequest as RunnerAuthorityRequest,
  ContinuityRecoveryHandoffAuthorization as RunnerAuthorization,
} from '@/lib/serverAccount/continuity/types'
import { encodeBase64Url } from '../pq/proofs'
import { CONTINUITY_PROBE_PATHS } from './probe'
import { createSyntheticContinuityProbeFixture } from './probeFixtures'
import {
  CONTINUITY_RECOVERY_AUTHORIZED_ATTEMPT_STATUSES,
  CONTINUITY_RECOVERY_AUTHORIZED_ROLLOUT_STATUSES,
  CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES,
  CONTINUITY_RECOVERY_HANDOFF_DEVICE_MODE,
  CONTINUITY_RECOVERY_HANDOFF_LIMITS,
  CONTINUITY_RECOVERY_HANDOFF_OPERATIONS,
  CONTINUITY_RECOVERY_HANDOFF_PATH,
  CONTINUITY_RECOVERY_HANDOFF_PATHS,
  CONTINUITY_RECOVERY_MIGRATION_VERSION,
  CONTINUITY_RECOVERY_ROUTE_PREFIX,
  CONTINUITY_RECOVERY_START_VERIFICATION_PATH,
  continuityRecoveryHandoffPath,
  continuityRecoveryStartVerificationPath,
  encodeContinuityRecoveryHandoffRequest,
  encodeContinuityRecoveryHandoffRequestJson,
  encodeContinuityRecoveryHandoffResponse,
  encodeContinuityRecoveryHandoffResponseJson,
  encodeContinuityRecoveryStartVerificationRequest,
  encodeContinuityRecoveryStartVerificationRequestJson,
  encodeContinuityRecoveryStartVerificationResponse,
  encodeContinuityRecoveryStartVerificationResponseJson,
  isContinuityRecoveryAccountId,
  isContinuityRecoveryAttemptId,
  isContinuityRecoveryAttemptStatus,
  isContinuityRecoveryChallenge,
  isContinuityRecoveryDeadlineAt,
  isContinuityRecoveryDenialCode,
  isContinuityRecoveryDeviceMode,
  isContinuityRecoveryKeyEpoch,
  isContinuityRecoveryKeyGeneration,
  isContinuityRecoveryProbeObjectToken,
  isContinuityRecoveryRolloutStatus,
  isContinuityRecoverySessionId,
  matchesContinuityRecoveryCrosscheck,
  parseContinuityRecoveryHandoffRequest,
  parseContinuityRecoveryHandoffRequestJson,
  parseContinuityRecoveryHandoffResponse,
  parseContinuityRecoveryHandoffResponseJson,
  parseContinuityRecoveryStartVerificationRequest,
  parseContinuityRecoveryStartVerificationRequestJson,
  parseContinuityRecoveryStartVerificationResponse,
  parseContinuityRecoveryStartVerificationResponseJson,
  type ContinuityRecoveryAttemptBinding,
  type ContinuityRecoveryHandoffAuthorizedWireResponse,
  type ContinuityRecoveryHandoffDenialCode,
  type ContinuityRecoveryHandoffRequestInput,
  type ContinuityRecoveryHandoffWireRequest,
  type ContinuityRecoveryHandoffWireResponse,
  type ContinuityRecoveryStartVerificationAuthorizedWireResponse,
  type ContinuityRecoveryStartVerificationWireResponse,
} from './recoveryHandoff'

type AssertAssignable<To, _From extends To> = true

type ApiAuthorityAttemptBinding = {
  attemptId: string
  challenge: string
  probeObjectToken: string
}

type ApiAuthorityRequest = {
  accountId: string
  migrationVersion: 2
  sessionId: string
  source: ApiAuthorityAttemptBinding
  destination: ApiAuthorityAttemptBinding
  deviceMode: 'clean_device_restore' | 'returning_device'
  targetKeyEpoch: number
  targetKeyGeneration: number
}

type ApiAuthorityDenialCode =
  | 'not_authorized'
  | 'not_recovery_attempt'
  | 'stale_attempt'
  | 'attempt_terminal'
  | 'attempt_expired'
  | 'binding_mismatch'
  | 'sticky_incident_blocked'
  | 'clean_device_disallowed'
  | 'build_below_minimum'
  | 'pre_existing_issue'
  | 'session_invalid'
  | 'authority_error'

type ApiAuthorityAuthorization =
  | {
      authorized: true
      accountId: string
      migrationVersion: 2
      sessionId: string
      source: ApiAuthorityAttemptBinding
      destination: ApiAuthorityAttemptBinding
      deviceMode: 'returning_device'
      targetKeyEpoch: number
      targetKeyGeneration: number
      isRecovery: true
      isCurrentAttempt: true
      attemptStatus: 'started' | 'verifying'
      deadlineAt: number
      rolloutStatus: 'active' | 'paused'
      verificationAndRecoveryOpen: true
      stickyIncidentPresent: boolean
      stickyIncidentCount: number
      unremediatedIncidentBlocking: false
    }
  | {
      authorized: false
      code: ApiAuthorityDenialCode
    }

const _typeInteropChecks: readonly true[] = [
  true as AssertAssignable<
    RunnerAttemptBinding,
    ContinuityRecoveryAttemptBinding
  >,
  true as AssertAssignable<
    ContinuityRecoveryAttemptBinding,
    RunnerAttemptBinding
  >,
  true as AssertAssignable<
    ApiAuthorityAttemptBinding,
    ContinuityRecoveryAttemptBinding
  >,
  true as AssertAssignable<
    RunnerAuthorityRequest,
    ContinuityRecoveryHandoffWireRequest
  >,
  true as AssertAssignable<
    ApiAuthorityRequest,
    ContinuityRecoveryHandoffWireRequest
  >,
  true as AssertAssignable<
    ContinuityRecoveryHandoffRequestInput,
    RunnerAuthorityRequest
  >,
  true as AssertAssignable<
    ContinuityRecoveryHandoffRequestInput,
    ApiAuthorityRequest
  >,
  true as AssertAssignable<
    RunnerDenialCode,
    ContinuityRecoveryHandoffDenialCode
  >,
  true as AssertAssignable<
    ContinuityRecoveryHandoffDenialCode,
    RunnerDenialCode
  >,
  true as AssertAssignable<
    ApiAuthorityDenialCode,
    ContinuityRecoveryHandoffDenialCode
  >,
  true as AssertAssignable<
    ContinuityRecoveryHandoffDenialCode,
    ApiAuthorityDenialCode
  >,
  true as AssertAssignable<
    RunnerAuthorization,
    ContinuityRecoveryHandoffWireResponse
  >,
  true as AssertAssignable<
    ApiAuthorityAuthorization,
    ContinuityRecoveryHandoffWireResponse
  >,
  true as AssertAssignable<
    RunnerAuthorization,
    ContinuityRecoveryStartVerificationWireResponse
  >,
  true as AssertAssignable<
    ApiAuthorityAuthorization,
    ContinuityRecoveryStartVerificationWireResponse
  >,
  true as AssertAssignable<
    ContinuityRecoveryHandoffWireResponse,
    ContinuityRecoveryStartVerificationWireResponse
  >,
]

const FIXED_NOW = Date.UTC(2026, 11, 1, 12, 0, 0)
const FIXED_DEADLINE = FIXED_NOW + 15 * 60 * 1000

function syntheticCanonicalBytes(length: number, seed: number): string {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 41 + i * 19 + 11) & 0xff
  }
  return encodeBase64Url(bytes)
}

function buildSyntheticFixture(seed = 21) {
  const sourceFixture = createSyntheticContinuityProbeFixture(seed)
  const destFixture = createSyntheticContinuityProbeFixture(seed + 13)
  const request: ContinuityRecoveryHandoffWireRequest = {
    accountId: sourceFixture.accountId,
    migrationVersion: CONTINUITY_RECOVERY_MIGRATION_VERSION,
    sessionId: destFixture.readSessionId,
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
    deviceMode: CONTINUITY_RECOVERY_HANDOFF_DEVICE_MODE,
    targetKeyEpoch: 3,
    targetKeyGeneration: 7,
  }
  const skippedAttemptIds = Array.from({ length: 8 }, (_, index) =>
    syntheticCanonicalBytes(16, seed + 100 + index)
  )
  const handoffAuthorized: ContinuityRecoveryHandoffAuthorizedWireResponse = {
    authorized: true,
    ...request,
    source: { ...request.source },
    destination: { ...request.destination },
    isRecovery: true,
    isCurrentAttempt: true,
    attemptStatus: 'started',
    deadlineAt: FIXED_DEADLINE,
    rolloutStatus: 'active',
    verificationAndRecoveryOpen: true,
    stickyIncidentPresent: false,
    stickyIncidentCount: 0,
    unremediatedIncidentBlocking: false,
    skippedAttemptIds: [],
    verificationStarted: false,
  }
  const startVerificationAuthorized: ContinuityRecoveryStartVerificationAuthorizedWireResponse =
    {
      ...handoffAuthorized,
      source: { ...request.source },
      destination: { ...request.destination },
      attemptStatus: 'verifying',
      rolloutStatus: 'paused',
      stickyIncidentPresent: true,
      stickyIncidentCount: 2,
      skippedAttemptIds: [skippedAttemptIds[2], skippedAttemptIds[0]],
      verificationStarted: true,
    }
  return {
    request,
    skippedAttemptIds,
    handoffAuthorized,
    startVerificationAuthorized,
  }
}

describe('shared continuity recovery handoff wire codec', () => {
  it('exposes exact versioned paths, limits, enums, predicates, and preserves probe paths', () => {
    expect(_typeInteropChecks.every(Boolean)).toBe(true)
    expect(CONTINUITY_RECOVERY_MIGRATION_VERSION).toBe(2)
    expect(CONTINUITY_RECOVERY_ROUTE_PREFIX).toBe(
      '/accounts/v1/continuity/recovery'
    )
    expect(CONTINUITY_RECOVERY_HANDOFF_PATH).toBe(
      '/accounts/v1/continuity/recovery/handoff'
    )
    expect(CONTINUITY_RECOVERY_START_VERIFICATION_PATH).toBe(
      '/accounts/v1/continuity/recovery/start-verification'
    )
    expect(CONTINUITY_RECOVERY_HANDOFF_OPERATIONS).toEqual([
      'handoff',
      'start_verification',
    ])
    expect(CONTINUITY_RECOVERY_HANDOFF_PATHS).toEqual({
      handoff: '/accounts/v1/continuity/recovery/handoff',
      start_verification: '/accounts/v1/continuity/recovery/start-verification',
    })
    expect(continuityRecoveryHandoffPath()).toBe(
      '/accounts/v1/continuity/recovery/handoff'
    )
    expect(continuityRecoveryHandoffPath('handoff')).toBe(
      '/accounts/v1/continuity/recovery/handoff'
    )
    expect(continuityRecoveryHandoffPath('start_verification')).toBe(
      '/accounts/v1/continuity/recovery/start-verification'
    )
    expect(continuityRecoveryStartVerificationPath()).toBe(
      '/accounts/v1/continuity/recovery/start-verification'
    )
    expect(CONTINUITY_PROBE_PATHS).toEqual({
      put: '/accounts/v1/continuity/probe/put',
      get: '/accounts/v1/continuity/probe/get',
      delete: '/accounts/v1/continuity/probe/delete',
    })
    expect(CONTINUITY_RECOVERY_HANDOFF_LIMITS).toEqual({
      accountIdBytes: 16,
      accountIdB64uChars: 22,
      sessionIdBytes: 16,
      sessionIdB64uChars: 22,
      attemptIdBytes: 16,
      attemptIdB64uChars: 22,
      challengeBytes: 24,
      challengeB64uChars: 32,
      probeObjectTokenBytes: 16,
      probeObjectTokenB64uChars: 22,
      maxSkippedAttemptIds: 8,
      maxKeyEpoch: Number.MAX_SAFE_INTEGER,
      maxKeyGeneration: Number.MAX_SAFE_INTEGER,
      maxStickyIncidentCount: Number.MAX_SAFE_INTEGER,
      maxDeadlineAtMs: 8_640_000_000_000_000,
      maxJsonDepth: 4,
      maxRequestJsonBytes: 1024,
      maxResponseJsonBytes: 2048,
    })
    expect(CONTINUITY_RECOVERY_AUTHORIZED_ATTEMPT_STATUSES).toEqual([
      'started',
      'verifying',
    ])
    expect(CONTINUITY_RECOVERY_AUTHORIZED_ROLLOUT_STATUSES).toEqual([
      'active',
      'paused',
    ])
    expect(CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES).toEqual([
      'not_authorized',
      'not_recovery_attempt',
      'stale_attempt',
      'attempt_terminal',
      'attempt_expired',
      'binding_mismatch',
      'sticky_incident_blocked',
      'clean_device_disallowed',
      'build_below_minimum',
      'pre_existing_issue',
      'session_invalid',
      'authority_error',
    ])

    const id16 = syntheticCanonicalBytes(16, 1)
    const id24 = syntheticCanonicalBytes(24, 2)
    const id12 = syntheticCanonicalBytes(12, 3)
    const id32 = syntheticCanonicalBytes(32, 4)
    const nonCanonical16 = 'A'.repeat(21) + 'B'

    expect(isContinuityRecoveryAccountId(id16)).toBe(true)
    expect(isContinuityRecoverySessionId(id16)).toBe(true)
    expect(isContinuityRecoveryAttemptId(id16)).toBe(true)
    expect(isContinuityRecoveryProbeObjectToken(id16)).toBe(true)
    expect(isContinuityRecoveryChallenge(id24)).toBe(true)

    for (const badId16 of [
      id12,
      id24,
      id32,
      nonCanonical16,
      'A'.repeat(20) + '==',
      'A'.repeat(20) + '+/',
      '',
      null,
      123,
    ]) {
      expect(isContinuityRecoveryAccountId(badId16)).toBe(false)
      expect(isContinuityRecoverySessionId(badId16)).toBe(false)
      expect(isContinuityRecoveryAttemptId(badId16)).toBe(false)
      expect(isContinuityRecoveryProbeObjectToken(badId16)).toBe(false)
    }

    for (const badChallenge of [
      id16,
      id12,
      id32,
      'A'.repeat(31) + '=',
      'A'.repeat(30) + '+/',
      'A'.repeat(31) + ' ',
      '',
      null,
      123,
    ]) {
      expect(isContinuityRecoveryChallenge(badChallenge)).toBe(false)
    }

    expect(isContinuityRecoveryDeviceMode('returning_device')).toBe(true)
    expect(isContinuityRecoveryDeviceMode('clean_device_restore')).toBe(false)
    expect(isContinuityRecoveryDeviceMode('')).toBe(false)

    expect(isContinuityRecoveryKeyEpoch(0)).toBe(true)
    expect(isContinuityRecoveryKeyEpoch(Number.MAX_SAFE_INTEGER)).toBe(true)
    expect(isContinuityRecoveryKeyEpoch(-0)).toBe(false)
    expect(isContinuityRecoveryKeyEpoch(-1)).toBe(false)
    expect(isContinuityRecoveryKeyEpoch(1.5)).toBe(false)
    expect(isContinuityRecoveryKeyEpoch(Number.MAX_SAFE_INTEGER + 1)).toBe(
      false
    )

    expect(isContinuityRecoveryKeyGeneration(1)).toBe(true)
    expect(isContinuityRecoveryKeyGeneration(Number.MAX_SAFE_INTEGER)).toBe(
      true
    )
    expect(isContinuityRecoveryKeyGeneration(0)).toBe(false)
    expect(isContinuityRecoveryKeyGeneration(-0)).toBe(false)
    expect(isContinuityRecoveryKeyGeneration(-1)).toBe(false)
    expect(isContinuityRecoveryKeyGeneration(1.5)).toBe(false)

    expect(isContinuityRecoveryDeadlineAt(1)).toBe(true)
    expect(isContinuityRecoveryDeadlineAt(FIXED_DEADLINE)).toBe(true)
    expect(isContinuityRecoveryDeadlineAt(8_640_000_000_000_000)).toBe(true)
    expect(isContinuityRecoveryDeadlineAt(0)).toBe(false)
    expect(isContinuityRecoveryDeadlineAt(-0)).toBe(false)
    expect(isContinuityRecoveryDeadlineAt(8_640_000_000_000_001)).toBe(false)
    expect(isContinuityRecoveryDeadlineAt(Number.MAX_SAFE_INTEGER)).toBe(false)

    expect(isContinuityRecoveryAttemptStatus('started')).toBe(true)
    expect(isContinuityRecoveryAttemptStatus('verifying')).toBe(true)
    expect(isContinuityRecoveryAttemptStatus('verified')).toBe(false)
    expect(isContinuityRecoveryRolloutStatus('active')).toBe(true)
    expect(isContinuityRecoveryRolloutStatus('paused')).toBe(true)
    expect(isContinuityRecoveryRolloutStatus('disabled')).toBe(false)

    for (const code of CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES) {
      expect(isContinuityRecoveryDenialCode(code)).toBe(true)
    }
    expect(isContinuityRecoveryDenialCode('ok')).toBe(false)
    expect(isContinuityRecoveryDenialCode('unknown')).toBe(false)
  })

  it('roundtrips positive requests and responses for both handoff and start-verification with synthetic fixtures', () => {
    const fixture = buildSyntheticFixture(25)

    for (const epoch of [0, 3, Number.MAX_SAFE_INTEGER]) {
      for (const generation of [1, 7, Number.MAX_SAFE_INTEGER]) {
        const req: ContinuityRecoveryHandoffWireRequest = {
          ...fixture.request,
          targetKeyEpoch: epoch,
          targetKeyGeneration: generation,
        }

        const encHandoff = encodeContinuityRecoveryHandoffRequest(req)
        expect(encHandoff).toEqual({ ok: true, request: req })
        const encHandoffJson = encodeContinuityRecoveryHandoffRequestJson(req)
        expect(encHandoffJson.ok).toBe(true)
        if (encHandoffJson.ok) {
          expect(
            parseContinuityRecoveryHandoffRequestJson(encHandoffJson.json)
          ).toEqual({ ok: true, request: req })
        }

        const encStart = encodeContinuityRecoveryStartVerificationRequest(req)
        expect(encStart).toEqual({ ok: true, request: req })
        const encStartJson =
          encodeContinuityRecoveryStartVerificationRequestJson(req)
        expect(encStartJson.ok).toBe(true)
        if (encStartJson.ok) {
          expect(
            parseContinuityRecoveryStartVerificationRequestJson(
              encStartJson.json
            )
          ).toEqual({ ok: true, request: req })
        }
      }
    }

    const encodedHandoffResp = encodeContinuityRecoveryHandoffResponseJson(
      fixture.handoffAuthorized,
      fixture.request,
      { now: FIXED_NOW }
    )
    expect(encodedHandoffResp.ok).toBe(true)
    if (encodedHandoffResp.ok) {
      const parsed = parseContinuityRecoveryHandoffResponseJson(
        encodedHandoffResp.json,
        fixture.request,
        { now: FIXED_NOW }
      )
      expect(parsed).toEqual({
        ok: true,
        response: fixture.handoffAuthorized,
      })
    }

    const serverOrderedEight = [
      fixture.skippedAttemptIds[7],
      fixture.skippedAttemptIds[1],
      fixture.skippedAttemptIds[5],
      fixture.skippedAttemptIds[0],
      fixture.skippedAttemptIds[6],
      fixture.skippedAttemptIds[2],
      fixture.skippedAttemptIds[4],
      fixture.skippedAttemptIds[3],
    ]
    const handoffWithEightSkipped: ContinuityRecoveryHandoffAuthorizedWireResponse =
      {
        ...fixture.handoffAuthorized,
        attemptStatus: 'verifying',
        rolloutStatus: 'paused',
        stickyIncidentPresent: true,
        stickyIncidentCount: Number.MAX_SAFE_INTEGER,
        skippedAttemptIds: serverOrderedEight,
        verificationStarted: true,
      }
    const encodedEight = encodeContinuityRecoveryHandoffResponseJson(
      handoffWithEightSkipped,
      fixture.request,
      { now: FIXED_NOW }
    )
    expect(encodedEight.ok).toBe(true)
    if (encodedEight.ok) {
      const parsed = parseContinuityRecoveryHandoffResponseJson(
        encodedEight.json,
        fixture.request,
        { now: FIXED_NOW }
      )
      expect(parsed.ok).toBe(true)
      if (parsed.ok && parsed.response.authorized) {
        expect(parsed.response.skippedAttemptIds).toEqual(serverOrderedEight)
        expect(parsed.response.verificationStarted).toBe(true)
      }
    }

    const encodedStartResp =
      encodeContinuityRecoveryStartVerificationResponseJson(
        {
          ...fixture.startVerificationAuthorized,
          skippedAttemptIds: serverOrderedEight,
        },
        fixture.request,
        { now: FIXED_NOW }
      )
    expect(encodedStartResp.ok).toBe(true)
    if (encodedStartResp.ok) {
      const parsed = parseContinuityRecoveryStartVerificationResponseJson(
        encodedStartResp.json,
        fixture.request,
        { now: FIXED_NOW }
      )
      expect(parsed).toEqual({
        ok: true,
        response: {
          ...fixture.startVerificationAuthorized,
          skippedAttemptIds: serverOrderedEight,
        },
      })
      if (parsed.ok) {
        const reencoded = encodeContinuityRecoveryStartVerificationResponseJson(
          parsed.response,
          fixture.request,
          { now: FIXED_NOW }
        )
        expect(reencoded).toEqual(encodedStartResp)
      }
    }

    for (const code of CONTINUITY_RECOVERY_HANDOFF_DENIAL_CODES) {
      const denied: ContinuityRecoveryHandoffWireResponse = {
        authorized: false,
        code,
      }
      const handoffDeniedJson = encodeContinuityRecoveryHandoffResponseJson(
        denied,
        fixture.request
      )
      expect(handoffDeniedJson.ok).toBe(true)
      if (handoffDeniedJson.ok) {
        expect(
          parseContinuityRecoveryHandoffResponseJson(
            handoffDeniedJson.json,
            fixture.request
          )
        ).toEqual({ ok: true, response: denied })
      }
      const startDeniedJson =
        encodeContinuityRecoveryStartVerificationResponseJson(
          denied,
          fixture.request
        )
      expect(startDeniedJson.ok).toBe(true)
      if (startDeniedJson.ok) {
        expect(
          parseContinuityRecoveryStartVerificationResponseJson(
            startDeniedJson.json,
            fixture.request
          )
        ).toEqual({ ok: true, response: denied })
      }
    }
  })

  it('treats accountId/sessionId as strict crosschecks and clones nested objects/arrays against mutation', () => {
    const fixture = buildSyntheticFixture(31)
    const mutableRequest: ContinuityRecoveryHandoffWireRequest = {
      ...fixture.request,
      source: { ...fixture.request.source },
      destination: { ...fixture.request.destination },
    }
    const encodedReq = encodeContinuityRecoveryHandoffRequest(mutableRequest)
    expect(encodedReq.ok).toBe(true)
    mutableRequest.source.attemptId = syntheticCanonicalBytes(16, 200)
    if (encodedReq.ok) {
      expect(encodedReq.request.source.attemptId).toBe(
        fixture.request.source.attemptId
      )
      expect(
        matchesContinuityRecoveryCrosscheck(encodedReq.request, {
          accountId: fixture.request.accountId,
          sessionId: fixture.request.sessionId,
        })
      ).toBe(true)
      expect(
        matchesContinuityRecoveryCrosscheck(encodedReq.request, {
          accountId: syntheticCanonicalBytes(16, 201),
          sessionId: fixture.request.sessionId,
        })
      ).toBe(false)
      expect(
        matchesContinuityRecoveryCrosscheck(encodedReq.request, {
          accountId: fixture.request.accountId,
          sessionId: syntheticCanonicalBytes(16, 202),
        })
      ).toBe(false)
      expect(
        matchesContinuityRecoveryCrosscheck(encodedReq.request, {
          accountId: 'invalid',
          sessionId: fixture.request.sessionId,
        })
      ).toBe(false)
    }

    const mutableSkipped = [fixture.skippedAttemptIds[0]]
    const mutableResp: ContinuityRecoveryHandoffAuthorizedWireResponse = {
      ...fixture.handoffAuthorized,
      source: { ...fixture.request.source },
      destination: { ...fixture.request.destination },
      skippedAttemptIds: mutableSkipped,
    }
    const encodedResp = encodeContinuityRecoveryHandoffResponse(
      mutableResp,
      fixture.request
    )
    expect(encodedResp.ok).toBe(true)
    mutableSkipped.push(fixture.skippedAttemptIds[1])
    mutableResp.destination.challenge = syntheticCanonicalBytes(24, 205)
    if (encodedResp.ok && encodedResp.response.authorized) {
      expect(encodedResp.response.skippedAttemptIds).toEqual([
        fixture.skippedAttemptIds[0],
      ])
      expect(encodedResp.response.destination.challenge).toBe(
        fixture.request.destination.challenge
      )
    }
  })

  it('rejects request tampering, clean_device_restore, duplicate source/destination bindings, non-production IDs, and forbidden fields', () => {
    const fixture = buildSyntheticFixture(41)
    const valid = fixture.request

    for (const badShape of [null, undefined, 'x', 42, [], new Date()]) {
      expect(parseContinuityRecoveryHandoffRequest(badShape)).toEqual({
        ok: false,
        reason: 'invalid_shape',
      })
    }

    const throwingProxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('boom')
        },
      }
    )
    expect(parseContinuityRecoveryHandoffRequest(throwingProxy)).toEqual({
      ok: false,
      reason: 'invalid_shape',
    })

    let epochReads = 0
    const singleReadRequest = {
      ...valid,
      get targetKeyEpoch() {
        epochReads += 1
        return epochReads === 1 ? valid.targetKeyEpoch : -1
      },
    }
    const singleReadResult =
      parseContinuityRecoveryHandoffRequest(singleReadRequest)
    expect(singleReadResult).toEqual({ ok: true, request: valid })
    expect(epochReads).toBe(1)

    for (const badVersion of [1, 3, 0, '2', null, undefined]) {
      expect(
        parseContinuityRecoveryHandoffRequest({
          ...valid,
          migrationVersion: badVersion,
        })
      ).toEqual({ ok: false, reason: 'unsupported_migration_version' })
    }

    const validProbe12Bytes = syntheticCanonicalBytes(12, 50)
    const validProbe48Bytes = syntheticCanonicalBytes(48, 51)
    const nonCanonical16 = 'A'.repeat(21) + 'B'

    for (const badId of [
      validProbe12Bytes,
      validProbe48Bytes,
      nonCanonical16,
    ]) {
      expect(
        parseContinuityRecoveryHandoffRequest({ ...valid, accountId: badId })
      ).toEqual({ ok: false, reason: 'invalid_account_id' })
      expect(
        parseContinuityRecoveryHandoffRequest({ ...valid, sessionId: badId })
      ).toEqual({ ok: false, reason: 'invalid_session_id' })
      expect(
        parseContinuityRecoveryHandoffRequest({
          ...valid,
          source: { ...valid.source, attemptId: badId },
        })
      ).toEqual({ ok: false, reason: 'invalid_source_binding' })
      expect(
        parseContinuityRecoveryHandoffRequest({
          ...valid,
          destination: { ...valid.destination, probeObjectToken: badId },
        })
      ).toEqual({ ok: false, reason: 'invalid_destination_binding' })
    }

    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        source: {
          ...valid.source,
          challenge: syntheticCanonicalBytes(18, 52),
        },
      })
    ).toEqual({ ok: false, reason: 'invalid_source_binding' })
    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        destination: {
          ...valid.destination,
          challenge: syntheticCanonicalBytes(16, 53),
        },
      })
    ).toEqual({ ok: false, reason: 'invalid_destination_binding' })

    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        destination: {
          ...valid.destination,
          attemptId: valid.source.attemptId,
        },
      })
    ).toEqual({ ok: false, reason: 'duplicate_binding_values' })
    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        destination: {
          ...valid.destination,
          challenge: valid.source.challenge,
        },
      })
    ).toEqual({ ok: false, reason: 'duplicate_binding_values' })
    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        destination: {
          ...valid.destination,
          probeObjectToken: valid.source.probeObjectToken,
        },
      })
    ).toEqual({ ok: false, reason: 'duplicate_binding_values' })

    expect(
      encodeContinuityRecoveryHandoffRequest({
        ...valid,
        deviceMode: 'clean_device_restore',
      })
    ).toEqual({ ok: false, reason: 'clean_device_disallowed' })
    expect(
      encodeContinuityRecoveryStartVerificationRequest({
        ...valid,
        deviceMode: 'clean_device_restore',
      })
    ).toEqual({ ok: false, reason: 'clean_device_disallowed' })
    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        deviceMode: 'RETURNING_DEVICE',
      })
    ).toEqual({ ok: false, reason: 'invalid_device_mode' })

    for (const badEpoch of [
      -1,
      -0,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '0',
      null,
    ]) {
      expect(
        parseContinuityRecoveryHandoffRequest({
          ...valid,
          targetKeyEpoch: badEpoch,
        })
      ).toEqual({ ok: false, reason: 'invalid_target_key_epoch' })
    }

    for (const badGen of [
      0,
      -0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
      null,
    ]) {
      expect(
        parseContinuityRecoveryHandoffRequest({
          ...valid,
          targetKeyGeneration: badGen,
        })
      ).toEqual({ ok: false, reason: 'invalid_target_key_generation' })
    }

    for (const forbidden of [
      { beforeBaselineSeal: 'seal' },
      { originBeforeBaselineSeal: 'seal' },
      { lineage: [] },
      { checkpoint: {} },
      { fingerprint: 'fp' },
      { contentDigest: 'dg' },
      { ciphertextDigest: 'ct' },
      { cohortId: 'cohort-1' },
      { activeCohortId: 'cohort-1' },
      { eligibleWithDataPopulation: 10 },
      { stickyIncidentTotal: 0 },
      { minAppBuild: '1.0.0' },
      { appBuild: '1.0.0' },
      { blob: 'AAAA' },
      { notes: 'secret' },
      { items: [] },
      { accountKey: 'secret' },
      { bearer: 'secret' },
      { skippedAttemptIds: [] },
      { verificationStarted: true },
    ]) {
      expect(
        parseContinuityRecoveryHandoffRequest({ ...valid, ...forbidden })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
      expect(
        parseContinuityRecoveryStartVerificationRequest({
          ...valid,
          ...forbidden,
        })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
    }

    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        source: { ...valid.source, extra: 1 },
      })
    ).toEqual({ ok: false, reason: 'invalid_source_binding' })
    expect(
      parseContinuityRecoveryHandoffRequest({
        ...valid,
        destination: { ...valid.destination, extra: 1 },
      })
    ).toEqual({ ok: false, reason: 'invalid_destination_binding' })
  })

  it('enforces echoed binding match, verificationStarted, skippedAttemptIds, sticky coherence, safe deadlines, and denies forbidden response fields', () => {
    const fixture = buildSyntheticFixture(61)
    const req = fixture.request
    const okResp = fixture.handoffAuthorized
    const startResp = fixture.startVerificationAuthorized

    expect(
      parseContinuityRecoveryHandoffResponse(okResp, {
        ...req,
        deviceMode:
          'clean_device_restore' as unknown as ContinuityRecoveryHandoffWireRequest['deviceMode'],
      })
    ).toEqual({ ok: false, reason: 'invalid_expected_request' })

    expect(
      parseContinuityRecoveryHandoffResponse(okResp, req, { now: 0 })
    ).toEqual({ ok: false, reason: 'invalid_options' })
    expect(
      parseContinuityRecoveryHandoffResponse(okResp, req, {
        now: 8_640_000_000_000_001,
      })
    ).toEqual({ ok: false, reason: 'invalid_options' })
    expect(
      parseContinuityRecoveryHandoffResponse(okResp, req, {
        now: FIXED_NOW,
        extra: true,
      } as unknown as { now?: number })
    ).toEqual({ ok: false, reason: 'invalid_options' })

    const bindingMutations: ContinuityRecoveryHandoffAuthorizedWireResponse[] =
      [
        { ...okResp, accountId: syntheticCanonicalBytes(16, 150) },
        { ...okResp, sessionId: syntheticCanonicalBytes(16, 151) },
        {
          ...okResp,
          source: {
            ...okResp.source,
            attemptId: syntheticCanonicalBytes(16, 152),
          },
        },
        {
          ...okResp,
          source: {
            ...okResp.source,
            challenge: syntheticCanonicalBytes(24, 153),
          },
        },
        {
          ...okResp,
          source: {
            ...okResp.source,
            probeObjectToken: syntheticCanonicalBytes(16, 154),
          },
        },
        {
          ...okResp,
          destination: {
            ...okResp.destination,
            attemptId: syntheticCanonicalBytes(16, 155),
          },
        },
        {
          ...okResp,
          destination: {
            ...okResp.destination,
            challenge: syntheticCanonicalBytes(24, 156),
          },
        },
        {
          ...okResp,
          destination: {
            ...okResp.destination,
            probeObjectToken: syntheticCanonicalBytes(16, 157),
          },
        },
        { ...okResp, targetKeyEpoch: req.targetKeyEpoch + 1 },
        { ...okResp, targetKeyGeneration: req.targetKeyGeneration + 1 },
        {
          ...okResp,
          source: { ...req.destination },
          destination: { ...req.source },
        },
      ]
    for (const mutated of bindingMutations) {
      expect(parseContinuityRecoveryHandoffResponse(mutated, req)).toEqual({
        ok: false,
        reason: 'binding_mismatch',
      })
      expect(
        parseContinuityRecoveryStartVerificationResponse(
          { ...mutated, verificationStarted: true },
          req
        )
      ).toEqual({
        ok: false,
        reason: 'binding_mismatch',
      })
    }

    expect(
      parseContinuityRecoveryStartVerificationResponse(
        { ...startResp, verificationStarted: false },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_verification_started' })
    expect(
      encodeContinuityRecoveryStartVerificationResponse(
        {
          ...startResp,
          verificationStarted: false as unknown as true,
        },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_verification_started' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, verificationStarted: 'true' },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_verification_started' })

    const { skippedAttemptIds: _s, ...missingSkipped } = okResp
    expect(parseContinuityRecoveryHandoffResponse(missingSkipped, req)).toEqual(
      { ok: false, reason: 'unexpected_fields' }
    )

    const { verificationStarted: _v, ...missingStarted } = okResp
    expect(parseContinuityRecoveryHandoffResponse(missingStarted, req)).toEqual(
      { ok: false, reason: 'unexpected_fields' }
    )

    expect(
      parseContinuityRecoveryHandoffResponse(
        {
          authorized: false,
          code: 'stale_attempt',
          skippedAttemptIds: [],
        },
        req
      )
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        {
          authorized: false,
          code: 'stale_attempt',
          verificationStarted: false,
        },
        req
      )
    ).toEqual({ ok: false, reason: 'unexpected_fields' })

    const sparseArray = new Array<string>(2)
    sparseArray[0] = fixture.skippedAttemptIds[0]
    const extraPropArray = [fixture.skippedAttemptIds[0]] as string[] & {
      extra?: boolean
    }
    extraPropArray.extra = true

    const badSkippedLists: unknown[] = [
      null,
      'not-an-array',
      {},
      sparseArray,
      extraPropArray,
      [...fixture.skippedAttemptIds, syntheticCanonicalBytes(16, 199)],
      [fixture.skippedAttemptIds[0], fixture.skippedAttemptIds[0]],
      [req.source.attemptId],
      [req.destination.attemptId],
      [req.source.probeObjectToken],
      [req.destination.probeObjectToken],
      [req.source.challenge],
      [syntheticCanonicalBytes(24, 198)],
      [
        {
          attemptId: fixture.skippedAttemptIds[0],
          challenge: req.source.challenge,
        },
      ],
      ['A'.repeat(21) + 'B'],
    ]
    for (const badSkipped of badSkippedLists) {
      expect(
        parseContinuityRecoveryHandoffResponse(
          { ...okResp, skippedAttemptIds: badSkipped },
          req
        )
      ).toEqual({ ok: false, reason: 'invalid_skipped_attempt_ids' })
    }

    for (const badSticky of [
      { stickyIncidentPresent: true, stickyIncidentCount: 0 },
      { stickyIncidentPresent: false, stickyIncidentCount: 1 },
      { stickyIncidentPresent: true, stickyIncidentCount: -1 },
      { stickyIncidentPresent: false, stickyIncidentCount: -0 },
      { stickyIncidentPresent: true, stickyIncidentCount: 1.5 },
      {
        stickyIncidentPresent: true,
        stickyIncidentCount: Number.MAX_SAFE_INTEGER + 1,
      },
      { stickyIncidentPresent: 'false', stickyIncidentCount: 0 },
    ]) {
      expect(
        parseContinuityRecoveryHandoffResponse({ ...okResp, ...badSticky }, req)
      ).toEqual({ ok: false, reason: 'invalid_sticky_incident' })
    }

    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, unremediatedIncidentBlocking: true },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_unremediated_incident_flag' })

    for (const badDeadline of [
      0,
      -0,
      -100,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      8_640_000_000_000_001,
      Number.MAX_SAFE_INTEGER,
      String(FIXED_DEADLINE),
      null,
    ]) {
      expect(
        parseContinuityRecoveryHandoffResponse(
          { ...okResp, deadlineAt: badDeadline },
          req
        )
      ).toEqual({ ok: false, reason: 'invalid_deadline' })
    }

    expect(
      parseContinuityRecoveryHandoffResponse(okResp, req, {
        now: FIXED_DEADLINE,
      })
    ).toEqual({ ok: false, reason: 'attempt_expired' })
    expect(
      parseContinuityRecoveryHandoffResponse(okResp, req, {
        now: FIXED_DEADLINE + 1,
      })
    ).toEqual({ ok: false, reason: 'attempt_expired' })

    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, isRecovery: false },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_recovery_flag' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, isCurrentAttempt: false },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_current_attempt_flag' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, verificationAndRecoveryOpen: false },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_verification_open_flag' })
    for (const badStatus of ['verified', 'failed', 'timed_out', 'superseded']) {
      expect(
        parseContinuityRecoveryHandoffResponse(
          { ...okResp, attemptStatus: badStatus },
          req
        )
      ).toEqual({ ok: false, reason: 'invalid_attempt_status' })
    }
    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, rolloutStatus: 'disabled' },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_rollout_status' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        { ...okResp, deviceMode: 'clean_device_restore' },
        req
      )
    ).toEqual({ ok: false, reason: 'clean_device_disallowed' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        { authorized: 'true', code: 'stale_attempt' },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_authorized_flag' })
    expect(
      parseContinuityRecoveryHandoffResponse(
        { authorized: false, code: 'verified' },
        req
      )
    ).toEqual({ ok: false, reason: 'invalid_denial_code' })

    for (const forbidden of [
      { skippedChallenges: [req.source.challenge] },
      { skippedBindings: [] },
      { beforeBaselineSeal: 'seal' },
      { fingerprint: 'fp' },
      { cohortId: 'cohort-1' },
      { activeCohortId: 'cohort-1' },
      { eligibleWithDataPopulation: 10 },
      { stickyIncidentTotal: 5 },
      { minAppBuild: '1.0.0' },
      { pauseReason: 'manual' },
      { assignmentId: 1 },
      { remediationWatermark: 1 },
      { blob: 'AAAA' },
      { content: 'secret' },
    ]) {
      expect(
        parseContinuityRecoveryHandoffResponse({ ...okResp, ...forbidden }, req)
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
      expect(
        parseContinuityRecoveryHandoffResponse(
          { authorized: false, code: 'stale_attempt', ...forbidden },
          req
        )
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
    }
  })

  it('enforces bounded strict canonical JSON parsing, rejecting duplicates, noncanonical encodings, prototype keys, and oversized payloads', () => {
    const fixture = buildSyntheticFixture(71)
    const req = fixture.request
    const validReqJson = JSON.stringify(req)
    const validMaxRespJson = JSON.stringify({
      ...fixture.startVerificationAuthorized,
      skippedAttemptIds: fixture.skippedAttemptIds,
    })

    const paddedReqAtLimit =
      ' '.repeat(
        CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxRequestJsonBytes -
          validReqJson.length
      ) + validReqJson
    expect(parseContinuityRecoveryHandoffRequestJson(paddedReqAtLimit)).toEqual(
      { ok: true, request: req }
    )
    expect(
      parseContinuityRecoveryHandoffRequestJson(' ' + paddedReqAtLimit)
    ).toEqual({ ok: false, reason: 'payload_too_large' })

    const paddedRespAtLimit =
      ' '.repeat(
        CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxResponseJsonBytes -
          validMaxRespJson.length
      ) + validMaxRespJson
    expect(
      parseContinuityRecoveryStartVerificationResponseJson(
        paddedRespAtLimit,
        req
      ).ok
    ).toBe(true)
    expect(
      parseContinuityRecoveryStartVerificationResponseJson(
        ' ' + paddedRespAtLimit,
        req
      )
    ).toEqual({ ok: false, reason: 'payload_too_large' })

    expect(parseContinuityRecoveryHandoffRequestJson('😀'.repeat(257))).toEqual(
      { ok: false, reason: 'payload_too_large' }
    )
    expect(
      parseContinuityRecoveryHandoffResponseJson('😀'.repeat(513), req)
    ).toEqual({ ok: false, reason: 'payload_too_large' })

    expect(
      parseContinuityRecoveryHandoffRequestJson(
        validReqJson.replace(
          '"targetKeyEpoch":3',
          '"targetKeyEpoch":1,"targetKeyEpoch":3'
        )
      )
    ).toEqual({ ok: false, reason: 'duplicate_json_key' })

    expect(
      parseContinuityRecoveryHandoffRequestJson(
        validReqJson.replace(
          `"attemptId":"${req.source.attemptId}"`,
          `"attemptId":"${syntheticCanonicalBytes(16, 222)}","attemptId":"${req.source.attemptId}"`
        )
      )
    ).toEqual({ ok: false, reason: 'duplicate_json_key' })

    expect(
      parseContinuityRecoveryHandoffResponseJson(
        '{"authorized":false,"code":"not_authorized","code":"stale_attempt"}',
        req
      )
    ).toEqual({ ok: false, reason: 'duplicate_json_key' })

    expect(
      parseContinuityRecoveryHandoffResponseJson(
        `{"authorized":false,"authorized":true,${validMaxRespJson.slice(19)}`,
        req
      )
    ).toEqual({ ok: false, reason: 'duplicate_json_key' })

    const nonCanonicalRequests = [
      validReqJson.replace('"accountId"', '"\\u0061ccountId"'),
      validReqJson.replace('"returning_device"', '"returning\\u005fdevice"'),
      validReqJson.replace('"migrationVersion":2', '"migrationVersion":2.0'),
      validReqJson.replace('"migrationVersion":2', '"migrationVersion":2e0'),
      validReqJson.replace(
        '"migrationVersion":2',
        '"migrationVersion":2.0000000000000001'
      ),
      validReqJson.replace('"targetKeyEpoch":3', '"targetKeyEpoch":-0'),
      validReqJson.replace('"targetKeyEpoch":3', '"targetKeyEpoch":0.0'),
      validReqJson.replace('"targetKeyEpoch":3', '"targetKeyEpoch":3E0'),
      validReqJson.replace(
        '"targetKeyGeneration":7',
        '"targetKeyGeneration":7e0'
      ),
      validReqJson.replace(
        '"targetKeyGeneration":7',
        '"targetKeyGeneration":1e2'
      ),
    ]
    for (const badJson of nonCanonicalRequests) {
      expect(parseContinuityRecoveryHandoffRequestJson(badJson)).toEqual({
        ok: false,
        reason: 'noncanonical_encoding',
      })
    }

    const nonCanonicalResponses = [
      '{"authorized":false,"\\u0063ode":"stale_attempt"}',
      '{"authorized":false,"code":"stale\\u005fattempt"}',
      validMaxRespJson.replace(
        `"deadlineAt":${FIXED_DEADLINE}`,
        `"deadlineAt":${FIXED_DEADLINE}.0`
      ),
      validMaxRespJson.replace(
        `"deadlineAt":${FIXED_DEADLINE}`,
        `"deadlineAt":1.7e12`
      ),
      validMaxRespJson.replace(
        '"stickyIncidentCount":2',
        '"stickyIncidentCount":-0'
      ),
    ]
    for (const badJson of nonCanonicalResponses) {
      expect(parseContinuityRecoveryHandoffResponseJson(badJson, req)).toEqual({
        ok: false,
        reason: 'noncanonical_encoding',
      })
    }

    expect(
      parseContinuityRecoveryHandoffRequestJson(
        validReqJson.replace(
          '"targetKeyEpoch":3',
          '"targetKeyEpoch":9007199254740993'
        )
      )
    ).toEqual({ ok: false, reason: 'invalid_target_key_epoch' })

    const protoPollutingRequest = `{"__proto__":{"polluted":true},${validReqJson.slice(1)}`
    expect(
      parseContinuityRecoveryHandoffRequestJson(protoPollutingRequest)
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()

    const protoPollutingResponse = `{"__proto__":{"polluted":true},"authorized":false,"code":"stale_attempt"}`
    expect(
      parseContinuityRecoveryHandoffResponseJson(protoPollutingResponse, req)
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()

    expect(
      parseContinuityRecoveryHandoffRequestJson(
        '{"a":{"b":{"c":{"d":{"e":{"f":1}}}}}}'
      )
    ).toEqual({ ok: false, reason: 'invalid_shape' })
    expect(parseContinuityRecoveryHandoffRequestJson('[[[[[[]]]]]]')).toEqual({
      ok: false,
      reason: 'invalid_shape',
    })

    for (const badJson of [
      '',
      '   ',
      '{',
      'not-json',
      `\uFEFF${validReqJson}`,
      `${validReqJson} {}`,
      '{"authorized":false,"code":"stale_attempt",}',
      '{"authorized":false,"code":"stale\nattempt"}',
      '{"targetKeyEpoch":01}',
      '{"targetKeyEpoch":+1}',
      '{"authorized":truefoo}',
      `{"a":"\uD800"}`,
      123,
      null,
    ]) {
      expect(parseContinuityRecoveryHandoffRequestJson(badJson)).toEqual({
        ok: false,
        reason: 'invalid_json',
      })
      expect(parseContinuityRecoveryHandoffResponseJson(badJson, req)).toEqual({
        ok: false,
        reason: 'invalid_json',
      })
    }
  })

  it('interoperates with authority and runner shapes and emits no sensitive data in errors or logs', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fixture = buildSyntheticFixture(83)
      const runnerReq: RunnerAuthorityRequest = fixture.request
      const apiReq: ApiAuthorityRequest = fixture.request

      const wireReq = encodeContinuityRecoveryHandoffRequestJson(runnerReq)
      expect(wireReq.ok).toBe(true)
      expect(encodeContinuityRecoveryStartVerificationRequest(apiReq).ok).toBe(
        true
      )

      const apiAuth: ApiAuthorityAuthorization = {
        authorized: true,
        accountId: fixture.request.accountId,
        migrationVersion: 2,
        sessionId: fixture.request.sessionId,
        source: { ...fixture.request.source },
        destination: { ...fixture.request.destination },
        deviceMode: 'returning_device',
        targetKeyEpoch: fixture.request.targetKeyEpoch,
        targetKeyGeneration: fixture.request.targetKeyGeneration,
        isRecovery: true,
        isCurrentAttempt: true,
        attemptStatus: 'verifying',
        deadlineAt: FIXED_DEADLINE,
        rolloutStatus: 'active',
        verificationAndRecoveryOpen: true,
        stickyIncidentPresent: true,
        stickyIncidentCount: 1,
        unremediatedIncidentBlocking: false,
      }
      const wireStartResp: ContinuityRecoveryStartVerificationWireResponse = {
        ...apiAuth,
        skippedAttemptIds: [fixture.skippedAttemptIds[0]],
        verificationStarted: true,
      }
      const encoded = encodeContinuityRecoveryStartVerificationResponseJson(
        wireStartResp,
        fixture.request,
        { now: FIXED_NOW }
      )
      expect(encoded.ok).toBe(true)
      if (encoded.ok) {
        const parsed = parseContinuityRecoveryStartVerificationResponseJson(
          encoded.json,
          fixture.request,
          { now: FIXED_NOW }
        )
        expect(parsed.ok).toBe(true)
        if (parsed.ok) {
          const runnerAuth: RunnerAuthorization = parsed.response
          const apiRoundtrip: ApiAuthorityAuthorization = parsed.response
          expect(runnerAuth.authorized).toBe(true)
          expect(apiRoundtrip.authorized).toBe(true)
        }
      }

      const sensitiveValues = [
        fixture.request.accountId,
        fixture.request.sessionId,
        fixture.request.source.attemptId,
        fixture.request.source.challenge,
        fixture.request.source.probeObjectToken,
        fixture.request.destination.attemptId,
        fixture.request.destination.challenge,
        fixture.request.destination.probeObjectToken,
        fixture.skippedAttemptIds[0],
      ]
      const failures = [
        parseContinuityRecoveryHandoffRequest({
          ...fixture.request,
          deviceMode: 'clean_device_restore',
        }),
        parseContinuityRecoveryHandoffRequestJson(
          `{"accountId":"${fixture.request.accountId}","accountId":"${fixture.request.accountId}"}`
        ),
        parseContinuityRecoveryHandoffResponse(
          {
            ...fixture.handoffAuthorized,
            source: {
              ...fixture.request.source,
              challenge: syntheticCanonicalBytes(24, 240),
            },
          },
          fixture.request
        ),
        parseContinuityRecoveryStartVerificationResponse(
          {
            ...fixture.startVerificationAuthorized,
            verificationStarted: false,
          },
          fixture.request
        ),
      ]
      for (const failure of failures) {
        expect(failure.ok).toBe(false)
        const serialized = JSON.stringify(failure)
        for (const secret of sensitiveValues) {
          expect(serialized).not.toContain(secret)
        }
      }

      expect(logSpy).not.toHaveBeenCalled()
      expect(warnSpy).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      logSpy.mockRestore()
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })
})
