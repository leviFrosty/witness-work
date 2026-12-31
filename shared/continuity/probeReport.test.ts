import { describe, expect, it } from 'vitest'
import { encodeBase64Url } from '../pq/proofs'
import { CONTINUITY_PROBE_PATHS } from './probe'
import { createSyntheticContinuityProbeFixture } from './probeFixtures'
import {
  CONTINUITY_PROBE_REPORT_LIMITS,
  CONTINUITY_PROBE_REPORT_LOCAL_COMPARISONS,
  CONTINUITY_PROBE_REPORT_OUTCOMES,
  CONTINUITY_PROBE_REPORT_PATH,
  continuityProbeReportPath,
  encodeContinuityProbeReportRequest,
  encodeContinuityProbeReportRequestJson,
  encodeContinuityProbeReportResponse,
  encodeContinuityProbeReportResponseJson,
  isContinuityProbeReportLocalComparison,
  isContinuityProbeReportOutcome,
  parseContinuityProbeReportRequest,
  parseContinuityProbeReportRequestJson,
  parseContinuityProbeReportResponse,
  parseContinuityProbeReportResponseJson,
} from './probeReport'

describe('shared continuity probe report wire codec', () => {
  it('exposes exact versioned report path, limits, enums, and preserves put/get/delete paths', () => {
    expect(CONTINUITY_PROBE_REPORT_PATH).toBe(
      '/accounts/v1/continuity/probe/report'
    )
    expect(continuityProbeReportPath()).toBe(
      '/accounts/v1/continuity/probe/report'
    )
    expect(CONTINUITY_PROBE_PATHS).toEqual({
      put: '/accounts/v1/continuity/probe/put',
      get: '/accounts/v1/continuity/probe/get',
      delete: '/accounts/v1/continuity/probe/delete',
    })
    expect(CONTINUITY_PROBE_REPORT_LIMITS).toEqual({
      maxRequestJsonBytes: 1024,
      maxResponseJsonBytes: 1024,
    })
    expect(CONTINUITY_PROBE_REPORT_LOCAL_COMPARISONS).toEqual([
      'matched',
      'mismatch',
      'incomplete',
    ])
    expect(CONTINUITY_PROBE_REPORT_OUTCOMES).toEqual([
      'passed',
      'incident_recorded',
    ])
    expect(isContinuityProbeReportLocalComparison('matched')).toBe(true)
    expect(isContinuityProbeReportLocalComparison('mismatch')).toBe(true)
    expect(isContinuityProbeReportLocalComparison('incomplete')).toBe(true)
    expect(isContinuityProbeReportLocalComparison('passed')).toBe(false)
    expect(isContinuityProbeReportLocalComparison('')).toBe(false)
    expect(isContinuityProbeReportOutcome('passed')).toBe(true)
    expect(isContinuityProbeReportOutcome('incident_recorded')).toBe(true)
    expect(isContinuityProbeReportOutcome('verified')).toBe(false)
    expect(isContinuityProbeReportOutcome('failed')).toBe(false)
  })

  it('roundtrips matched, mismatch, and incomplete requests with and without optional generation', () => {
    const fixture = createSyntheticContinuityProbeFixture(14)

    const matchedInput = {
      ...fixture.binding,
      localComparison: 'matched' as const,
      objectGeneration: fixture.objectGeneration,
    }
    const encodedMatched = encodeContinuityProbeReportRequest(matchedInput)
    expect(encodedMatched).toEqual({ ok: true, request: matchedInput })
    if (encodedMatched.ok) {
      expect(parseContinuityProbeReportRequest(encodedMatched.request)).toEqual(
        {
          ok: true,
          request: matchedInput,
        }
      )
    }

    const encodedMatchedJson =
      encodeContinuityProbeReportRequestJson(matchedInput)
    expect(encodedMatchedJson.ok).toBe(true)
    if (encodedMatchedJson.ok) {
      expect(encodedMatchedJson.request).toEqual(matchedInput)
      expect(
        parseContinuityProbeReportRequestJson(encodedMatchedJson.json)
      ).toEqual({
        ok: true,
        request: matchedInput,
      })
    }

    const mismatchInput = {
      ...fixture.binding,
      localComparison: 'mismatch' as const,
      objectGeneration: 2,
    }
    const encodedMismatch = encodeContinuityProbeReportRequest(mismatchInput)
    expect(encodedMismatch).toEqual({ ok: true, request: mismatchInput })
    if (encodedMismatch.ok) {
      expect(
        parseContinuityProbeReportRequest(encodedMismatch.request)
      ).toEqual({
        ok: true,
        request: mismatchInput,
      })
    }

    const incompleteWithoutGen = encodeContinuityProbeReportRequest({
      ...fixture.binding,
      localComparison: 'incomplete',
      objectGeneration: undefined,
    })
    expect(incompleteWithoutGen).toEqual({
      ok: true,
      request: {
        ...fixture.binding,
        localComparison: 'incomplete',
      },
    })
    if (incompleteWithoutGen.ok) {
      expect(
        Object.prototype.hasOwnProperty.call(
          incompleteWithoutGen.request,
          'objectGeneration'
        )
      ).toBe(false)
      expect(
        parseContinuityProbeReportRequest(incompleteWithoutGen.request)
      ).toEqual({
        ok: true,
        request: {
          ...fixture.binding,
          localComparison: 'incomplete',
        },
      })
    }

    const incompleteWithGen = encodeContinuityProbeReportRequest({
      ...fixture.binding,
      localComparison: 'incomplete',
      objectGeneration: Number.MAX_SAFE_INTEGER,
    })
    expect(incompleteWithGen).toEqual({
      ok: true,
      request: {
        ...fixture.binding,
        localComparison: 'incomplete',
        objectGeneration: Number.MAX_SAFE_INTEGER,
      },
    })
    if (incompleteWithGen.ok) {
      expect(
        parseContinuityProbeReportRequest(incompleteWithGen.request)
      ).toEqual({
        ok: true,
        request: {
          ...fixture.binding,
          localComparison: 'incomplete',
          objectGeneration: Number.MAX_SAFE_INTEGER,
        },
      })
    }
  })

  it('requires positive safe objectGeneration for matched and mismatch and rejects invalid generations everywhere', () => {
    const fixture = createSyntheticContinuityProbeFixture(15)

    for (const comparison of ['matched', 'mismatch'] as const) {
      expect(
        parseContinuityProbeReportRequest({
          ...fixture.binding,
          localComparison: comparison,
        })
      ).toEqual({ ok: false, reason: 'invalid_object_generation' })

      expect(
        encodeContinuityProbeReportRequest({
          ...fixture.binding,
          localComparison: comparison,
          objectGeneration: undefined as unknown as number,
        })
      ).toEqual({ ok: false, reason: 'invalid_object_generation' })
    }

    expect(
      parseContinuityProbeReportRequest({
        ...fixture.binding,
        localComparison: 'incomplete',
        objectGeneration: undefined,
      })
    ).toEqual({ ok: false, reason: 'invalid_object_generation' })

    for (const badGen of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '1',
      null,
      true,
    ]) {
      for (const comparison of CONTINUITY_PROBE_REPORT_LOCAL_COMPARISONS) {
        expect(
          parseContinuityProbeReportRequest({
            ...fixture.binding,
            localComparison: comparison,
            objectGeneration: badGen,
          })
        ).toEqual({ ok: false, reason: 'invalid_object_generation' })
      }
      expect(
        parseContinuityProbeReportResponse({
          ok: true,
          objectGeneration: badGen,
          outcome: 'passed',
          deduplicated: false,
        })
      ).toEqual({ ok: false, reason: 'invalid_object_generation' })
    }
  })

  it('rejects bad shapes, canonical token violations, bad comparisons, and unknown or privileged fields in requests', () => {
    const fixture = createSyntheticContinuityProbeFixture(16)
    const valid = {
      ...fixture.binding,
      localComparison: 'matched' as const,
      objectGeneration: 1,
    }

    for (const badShape of [null, undefined, 'x', 42, [], new Date()]) {
      expect(parseContinuityProbeReportRequest(badShape)).toEqual({
        ok: false,
        reason: 'invalid_shape',
      })
    }

    for (const badVersion of [1, 3, 0, '2', null, undefined]) {
      expect(
        parseContinuityProbeReportRequest({
          ...valid,
          migrationVersion: badVersion,
        })
      ).toEqual({ ok: false, reason: 'unsupported_migration_version' })
    }

    const nonCanonical16 = 'A'.repeat(21) + 'B'
    expect(
      parseContinuityProbeReportRequest({
        ...valid,
        attemptId: nonCanonical16,
      })
    ).toEqual({ ok: false, reason: 'invalid_attempt_id' })
    expect(
      parseContinuityProbeReportRequest({
        ...valid,
        attemptId: encodeBase64Url(new Uint8Array(11).fill(1)),
      })
    ).toEqual({ ok: false, reason: 'invalid_attempt_id' })
    expect(
      parseContinuityProbeReportRequest({
        ...valid,
        challenge: 'A'.repeat(30) + 'B=',
      })
    ).toEqual({ ok: false, reason: 'invalid_challenge' })
    expect(
      parseContinuityProbeReportRequest({
        ...valid,
        probeObjectToken: nonCanonical16,
      })
    ).toEqual({ ok: false, reason: 'invalid_probe_object_token' })

    for (const badComparison of [
      'passed',
      'failed',
      'verified',
      'MATCHED',
      '',
      null,
      true,
    ]) {
      expect(
        parseContinuityProbeReportRequest({
          ...valid,
          localComparison: badComparison,
        })
      ).toEqual({ ok: false, reason: 'invalid_local_comparison' })
    }

    for (const extra of [
      { accountId: fixture.accountId },
      { sessionId: fixture.writeSessionId },
      { verified: true },
      { probePassed: true },
      { checksumMatched: true },
      { cleanupConfirmed: true },
      { distinctSessionReadObserved: true },
      { blob: fixture.blob },
      { now: 1700000000000 },
      { reason: 'none' },
    ]) {
      expect(
        parseContinuityProbeReportRequest({
          ...valid,
          ...extra,
        })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
      expect(
        encodeContinuityProbeReportRequest({
          ...valid,
          ...extra,
        } as Parameters<typeof encodeContinuityProbeReportRequest>[0])
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
    }

    expect(
      parseContinuityProbeReportRequest(
        JSON.parse(
          `{"__proto__":{"polluted":true},"migrationVersion":2,"attemptId":"${fixture.binding.attemptId}","challenge":"${fixture.binding.challenge}","probeObjectToken":"${fixture.binding.probeObjectToken}","localComparison":"matched","objectGeneration":1}`
        )
      )
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
  })

  it('roundtrips exact success responses and rejects account-verification or privileged fields', () => {
    for (const outcome of CONTINUITY_PROBE_REPORT_OUTCOMES) {
      for (const deduplicated of [false, true]) {
        const wire = {
          ok: true as const,
          objectGeneration: 2,
          outcome,
          deduplicated,
        }
        const encoded = encodeContinuityProbeReportResponse(wire)
        expect(encoded).toEqual({ ok: true, response: wire })
        const encodedJson = encodeContinuityProbeReportResponseJson(wire)
        expect(encodedJson.ok).toBe(true)
        if (encodedJson.ok) {
          expect(
            parseContinuityProbeReportResponseJson(encodedJson.json)
          ).toEqual({
            ok: true,
            response: wire,
          })
        }
      }
    }

    expect(parseContinuityProbeReportResponse(null)).toEqual({
      ok: false,
      reason: 'invalid_shape',
    })
    expect(
      parseContinuityProbeReportResponse({
        ok: false,
        objectGeneration: 1,
        outcome: 'passed',
        deduplicated: false,
      })
    ).toEqual({ ok: false, reason: 'invalid_ok_flag' })
    expect(
      parseContinuityProbeReportResponse({
        ok: true,
        objectGeneration: 1,
        outcome: 'verified',
        deduplicated: false,
      })
    ).toEqual({ ok: false, reason: 'invalid_outcome' })
    expect(
      parseContinuityProbeReportResponse({
        ok: true,
        objectGeneration: 1,
        outcome: 'passed',
        deduplicated: 'false',
      })
    ).toEqual({ ok: false, reason: 'invalid_deduplicated_flag' })

    for (const forbidden of [
      { verified: true },
      { accountVerified: true },
      { probePassed: true },
      { attemptStatus: 'verified' },
      { assignmentOutcome: 'verified' },
      { incidentTriggered: true },
      { rolloutPaused: true },
      { verificationAndRecoveryOpen: true },
      { accountId: 'x' },
      { sessionId: 'y' },
    ]) {
      expect(
        parseContinuityProbeReportResponse({
          ok: true,
          objectGeneration: 1,
          outcome: 'passed',
          deduplicated: false,
          ...forbidden,
        })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
    }

    expect(
      parseContinuityProbeReportResponse(
        JSON.parse(
          '{"__proto__":{"x":1},"ok":true,"objectGeneration":1,"outcome":"passed","deduplicated":false}'
        )
      )
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
  })

  it('enforces strict UTF-8 JSON byte bounds for request and response parsers', () => {
    const fixture = createSyntheticContinuityProbeFixture(17)
    const validRequestJson = JSON.stringify({
      ...fixture.binding,
      localComparison: 'matched',
      objectGeneration: 1,
    })
    const validResponseJson = JSON.stringify({
      ok: true,
      objectGeneration: 1,
      outcome: 'passed',
      deduplicated: false,
    })

    const paddedRequestAtLimit =
      ' '.repeat(
        CONTINUITY_PROBE_REPORT_LIMITS.maxRequestJsonBytes -
          validRequestJson.length
      ) + validRequestJson
    expect(parseContinuityProbeReportRequestJson(paddedRequestAtLimit).ok).toBe(
      true
    )

    const paddedRequestOverLimit = ' ' + paddedRequestAtLimit
    expect(
      parseContinuityProbeReportRequestJson(paddedRequestOverLimit)
    ).toEqual({ ok: false, reason: 'payload_too_large' })

    const multibyteOverLimit = '😀'.repeat(257)
    expect(parseContinuityProbeReportRequestJson(multibyteOverLimit)).toEqual({
      ok: false,
      reason: 'payload_too_large',
    })
    expect(parseContinuityProbeReportResponseJson(multibyteOverLimit)).toEqual({
      ok: false,
      reason: 'payload_too_large',
    })

    const paddedResponseAtLimit =
      ' '.repeat(
        CONTINUITY_PROBE_REPORT_LIMITS.maxResponseJsonBytes -
          validResponseJson.length
      ) + validResponseJson
    expect(
      parseContinuityProbeReportResponseJson(paddedResponseAtLimit).ok
    ).toBe(true)
    expect(
      parseContinuityProbeReportResponseJson(' ' + paddedResponseAtLimit)
    ).toEqual({ ok: false, reason: 'payload_too_large' })

    for (const badJson of ['', '{', 'not-json', 123, null]) {
      expect(parseContinuityProbeReportRequestJson(badJson)).toEqual({
        ok: false,
        reason: 'invalid_json',
      })
      expect(parseContinuityProbeReportResponseJson(badJson)).toEqual({
        ok: false,
        reason: 'invalid_json',
      })
    }
  })
})
