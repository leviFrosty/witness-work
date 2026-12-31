import { describe, expect, it } from 'vitest'
import { encodeBase64Url } from '../pq/proofs'
import {
  CONTINUITY_PROBE_LIMITS,
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_PATHS,
  CONTINUITY_PROBE_PRODUCTION_ID_BYTES,
  continuityProbePath,
  decodeContinuityProbeBlob,
  encodeContinuityProbeBlob,
  encodeContinuityProbeDeleteRequest,
  encodeContinuityProbeGetRequest,
  encodeContinuityProbePutRequest,
  isContinuityProbeAttemptId,
  isContinuityProbeCanonicalId16,
  isContinuityProbeChallenge,
  isContinuityProbeGeneration,
  isContinuityProbeObjectToken,
  parseContinuityProbeDeleteRequest,
  parseContinuityProbeDeleteResponse,
  parseContinuityProbeGetRequest,
  parseContinuityProbeGetResponse,
  parseContinuityProbePutRequest,
  parseContinuityProbePutResponse,
} from './probe'
import {
  SYNTHETIC_CONTINUITY_PROBE_FIXTURE,
  createSyntheticContinuityProbeFixture,
} from './probeFixtures'

describe('shared continuity probe wire codec', () => {
  it('exposes exact versioned route paths and production limits', () => {
    expect(CONTINUITY_PROBE_MIGRATION_VERSION).toBe(2)
    expect(CONTINUITY_PROBE_PATHS).toEqual({
      put: '/accounts/v1/continuity/probe/put',
      get: '/accounts/v1/continuity/probe/get',
      delete: '/accounts/v1/continuity/probe/delete',
    })
    expect(continuityProbePath('put')).toBe('/accounts/v1/continuity/probe/put')
    expect(continuityProbePath('get')).toBe('/accounts/v1/continuity/probe/get')
    expect(continuityProbePath('delete')).toBe(
      '/accounts/v1/continuity/probe/delete'
    )
    expect(CONTINUITY_PROBE_PRODUCTION_ID_BYTES).toEqual({
      attemptId: 16,
      challenge: 24,
      probeObjectToken: 16,
      accountId: 16,
      sessionId: 16,
    })
    expect(CONTINUITY_PROBE_LIMITS.maxBlobBytes).toBe(4096)
    expect(CONTINUITY_PROBE_LIMITS.maxBlobB64uChars).toBe(5462)
  })

  it('roundtrips synthetic fixtures matching guard.ts production issuer shapes', () => {
    const fixture = createSyntheticContinuityProbeFixture(7)
    expect(fixture.binding.attemptId.length).toBe(22)
    expect(fixture.binding.challenge.length).toBe(32)
    expect(fixture.binding.probeObjectToken.length).toBe(22)
    expect(fixture.accountId.length).toBe(22)
    expect(fixture.writeSessionId.length).toBe(22)
    expect(fixture.readSessionId.length).toBe(22)
    expect(fixture.writeSessionId).not.toBe(fixture.readSessionId)
    expect(isContinuityProbeCanonicalId16(fixture.accountId)).toBe(true)
    expect(isContinuityProbeCanonicalId16(fixture.writeSessionId)).toBe(true)
    expect(isContinuityProbeCanonicalId16(fixture.readSessionId)).toBe(true)

    const encodedPut = encodeContinuityProbePutRequest({
      ...fixture.binding,
      blob: fixture.blobBytes,
    })
    expect(encodedPut).toEqual({ ok: true, request: fixture.requests.put })
    if (encodedPut.ok) {
      const parsedPut = parseContinuityProbePutRequest(encodedPut.request)
      expect(parsedPut.ok).toBe(true)
      if (parsedPut.ok) {
        expect(parsedPut.request).toEqual(fixture.requests.put)
        expect(parsedPut.blobBytes).toEqual(fixture.blobBytes)
      }
    }

    const encodedGetGen = encodeContinuityProbeGetRequest({
      ...fixture.binding,
      objectGeneration: fixture.objectGeneration,
    })
    expect(encodedGetGen).toEqual({
      ok: true,
      request: fixture.requests.getWithGeneration,
    })
    if (encodedGetGen.ok) {
      expect(parseContinuityProbeGetRequest(encodedGetGen.request)).toEqual({
        ok: true,
        request: fixture.requests.getWithGeneration,
      })
    }

    const encodedGetCleanup = encodeContinuityProbeGetRequest({
      ...fixture.binding,
      objectGeneration: undefined,
    })
    expect(encodedGetCleanup).toEqual({
      ok: true,
      request: fixture.requests.getCleanupCheck,
    })
    if (encodedGetCleanup.ok) {
      expect(
        Object.prototype.hasOwnProperty.call(
          encodedGetCleanup.request,
          'objectGeneration'
        )
      ).toBe(false)
      expect(parseContinuityProbeGetRequest(encodedGetCleanup.request)).toEqual(
        {
          ok: true,
          request: fixture.requests.getCleanupCheck,
        }
      )
    }

    const encodedDeleteGen = encodeContinuityProbeDeleteRequest({
      ...fixture.binding,
      objectGeneration: fixture.objectGeneration,
    })
    expect(encodedDeleteGen).toEqual({
      ok: true,
      request: fixture.requests.deleteWithGeneration,
    })
    if (encodedDeleteGen.ok) {
      expect(
        parseContinuityProbeDeleteRequest(encodedDeleteGen.request)
      ).toEqual({
        ok: true,
        request: fixture.requests.deleteWithGeneration,
      })
    }

    const encodedDeleteNoGen = encodeContinuityProbeDeleteRequest({
      ...fixture.binding,
    })
    expect(encodedDeleteNoGen).toEqual({
      ok: true,
      request: fixture.requests.deleteWithoutGeneration,
    })
    if (encodedDeleteNoGen.ok) {
      expect(
        parseContinuityProbeDeleteRequest(encodedDeleteNoGen.request)
      ).toEqual({
        ok: true,
        request: fixture.requests.deleteWithoutGeneration,
      })
    }

    expect(parseContinuityProbePutResponse(fixture.responses.put)).toEqual({
      ok: true,
      response: fixture.responses.put,
    })
    const parsedGetPresent = parseContinuityProbeGetResponse(
      fixture.responses.getPresent
    )
    expect(parsedGetPresent.ok).toBe(true)
    if (parsedGetPresent.ok && parsedGetPresent.present) {
      expect(parsedGetPresent.response).toEqual(fixture.responses.getPresent)
      expect(parsedGetPresent.blobBytes).toEqual(fixture.blobBytes)
    }
    expect(
      parseContinuityProbeGetResponse(fixture.responses.getAbsent)
    ).toEqual({
      ok: true,
      present: false,
      response: fixture.responses.getAbsent,
    })
    expect(
      parseContinuityProbeDeleteResponse(fixture.responses.delete)
    ).toEqual({
      ok: true,
      response: fixture.responses.delete,
    })

    expect(
      parseContinuityProbePutRequest(
        SYNTHETIC_CONTINUITY_PROBE_FIXTURE.requests.put
      ).ok
    ).toBe(true)
  })

  it('enforces API contracts.ts lengths and canonical unpadded base64url IDs', () => {
    expect(
      isContinuityProbeAttemptId(encodeBase64Url(new Uint8Array(12).fill(1)))
    ).toBe(true)
    expect(
      isContinuityProbeAttemptId(encodeBase64Url(new Uint8Array(16).fill(2)))
    ).toBe(true)
    expect(
      isContinuityProbeAttemptId(encodeBase64Url(new Uint8Array(48).fill(3)))
    ).toBe(true)
    expect(
      isContinuityProbeAttemptId(encodeBase64Url(new Uint8Array(11).fill(1)))
    ).toBe(false)
    expect(
      isContinuityProbeAttemptId(encodeBase64Url(new Uint8Array(49).fill(1)))
    ).toBe(false)

    expect(
      isContinuityProbeChallenge(encodeBase64Url(new Uint8Array(18).fill(4)))
    ).toBe(true)
    expect(
      isContinuityProbeChallenge(encodeBase64Url(new Uint8Array(24).fill(5)))
    ).toBe(true)
    expect(
      isContinuityProbeChallenge(encodeBase64Url(new Uint8Array(72).fill(6)))
    ).toBe(true)
    expect(
      isContinuityProbeChallenge(encodeBase64Url(new Uint8Array(17).fill(4)))
    ).toBe(false)
    expect(
      isContinuityProbeChallenge(encodeBase64Url(new Uint8Array(73).fill(4)))
    ).toBe(false)

    expect(
      isContinuityProbeObjectToken(encodeBase64Url(new Uint8Array(12).fill(7)))
    ).toBe(true)
    expect(
      isContinuityProbeObjectToken(encodeBase64Url(new Uint8Array(16).fill(8)))
    ).toBe(true)
    expect(
      isContinuityProbeObjectToken(encodeBase64Url(new Uint8Array(48).fill(9)))
    ).toBe(true)
    expect(
      isContinuityProbeObjectToken(encodeBase64Url(new Uint8Array(49).fill(9)))
    ).toBe(false)
    expect(
      isContinuityProbeObjectToken(encodeBase64Url(new Uint8Array(96).fill(9)))
    ).toBe(false)

    const nonCanonical16 = 'A'.repeat(21) + 'B'
    expect(isContinuityProbeAttemptId(nonCanonical16)).toBe(false)
    expect(isContinuityProbeObjectToken(nonCanonical16)).toBe(false)
    expect(isContinuityProbeCanonicalId16(nonCanonical16)).toBe(false)
    expect(isContinuityProbeAttemptId('A'.repeat(17))).toBe(false)
    expect(isContinuityProbeChallenge('A'.repeat(25))).toBe(false)
    expect(isContinuityProbeAttemptId('A'.repeat(20) + '==')).toBe(false)
    expect(isContinuityProbeAttemptId('A'.repeat(20) + '+/')).toBe(false)
    expect(isContinuityProbeAttemptId('A'.repeat(20) + ' \n')).toBe(false)
    expect(isContinuityProbeChallenge('A'.repeat(30) + 'B=')).toBe(false)
  })

  it('enforces exact blob boundaries and canonical unpadded base64url encoding', () => {
    const minBytes = new Uint8Array([0x01])
    const maxBytes = new Uint8Array(4096).fill(0xab)
    const oversizeBytes = new Uint8Array(4097).fill(0xcd)

    const minEncoded = encodeContinuityProbeBlob(minBytes)
    expect(minEncoded).toEqual({ ok: true, blob: 'AQ' })
    if (minEncoded.ok) {
      const decoded = decodeContinuityProbeBlob(minEncoded.blob)
      expect(decoded.ok).toBe(true)
      if (decoded.ok) expect(decoded.bytes).toEqual(minBytes)
    }

    const maxEncoded = encodeContinuityProbeBlob(maxBytes)
    expect(maxEncoded.ok).toBe(true)
    if (maxEncoded.ok) {
      expect(maxEncoded.blob.length).toBe(5462)
      const decoded = decodeContinuityProbeBlob(maxEncoded.blob)
      expect(decoded.ok).toBe(true)
      if (decoded.ok) expect(decoded.bytes).toEqual(maxBytes)
    }

    expect(encodeContinuityProbeBlob(new Uint8Array(0))).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(encodeContinuityProbeBlob(oversizeBytes)).toEqual({
      ok: false,
      reason: 'blob_too_large',
    })
    expect(decodeContinuityProbeBlob('')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(decodeContinuityProbeBlob(encodeBase64Url(oversizeBytes))).toEqual({
      ok: false,
      reason: 'blob_too_large',
    })
    expect(decodeContinuityProbeBlob('AQ==')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(decodeContinuityProbeBlob('AB')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(decodeContinuityProbeBlob('AAB')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(decodeContinuityProbeBlob('ab+c')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(decodeContinuityProbeBlob('ab/c')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
    expect(decodeContinuityProbeBlob('abc\n')).toEqual({
      ok: false,
      reason: 'invalid_blob',
    })
  })

  it('rejects missing, unknown, forbidden wire fields, and invalid generations', () => {
    const fixture = createSyntheticContinuityProbeFixture(2)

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
      expect(isContinuityProbeGeneration(badGen)).toBe(false)
      expect(
        parseContinuityProbeGetRequest({
          ...fixture.binding,
          objectGeneration: badGen,
        })
      ).toEqual({ ok: false, reason: 'invalid_object_generation' })
      expect(
        parseContinuityProbeDeleteRequest({
          ...fixture.binding,
          objectGeneration: badGen,
        })
      ).toEqual({ ok: false, reason: 'invalid_object_generation' })
      expect(
        parseContinuityProbePutResponse({
          ok: true,
          objectGeneration: badGen,
        })
      ).toEqual({ ok: false, reason: 'invalid_object_generation' })
    }

    expect(
      parseContinuityProbeGetRequest({
        ...fixture.binding,
        objectGeneration: undefined,
      })
    ).toEqual({ ok: false, reason: 'invalid_object_generation' })

    for (const forbidden of [
      { path: '/custom/path' },
      { key: 'custom-key' },
      {
        handle: `pq-probe-${fixture.binding.attemptId}-${fixture.binding.probeObjectToken}`,
      },
      { accountId: fixture.accountId },
      { sessionId: fixture.writeSessionId },
      { objectGeneration: 1 },
    ]) {
      expect(
        parseContinuityProbePutRequest({
          ...fixture.requests.put,
          ...forbidden,
        })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
      expect(
        encodeContinuityProbePutRequest({
          ...fixture.binding,
          blob: fixture.blobBytes,
          ...forbidden,
        } as Parameters<typeof encodeContinuityProbePutRequest>[0])
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
    }

    for (const forbidden of [
      { path: '/custom/path' },
      { key: 'custom-key' },
      {
        handle: `pq-probe-${fixture.binding.attemptId}-${fixture.binding.probeObjectToken}`,
      },
      { accountId: fixture.accountId },
      { sessionId: fixture.writeSessionId },
      { blob: fixture.blob },
    ]) {
      expect(
        parseContinuityProbeGetRequest({
          ...fixture.requests.getWithGeneration,
          ...forbidden,
        })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
      expect(
        parseContinuityProbeDeleteRequest({
          ...fixture.requests.deleteWithGeneration,
          ...forbidden,
        })
      ).toEqual({ ok: false, reason: 'unexpected_fields' })
    }

    for (const badVersion of [1, 3, '2', null, undefined]) {
      expect(
        parseContinuityProbePutRequest({
          ...fixture.requests.put,
          migrationVersion: badVersion,
        })
      ).toEqual({ ok: false, reason: 'unsupported_migration_version' })
      expect(
        parseContinuityProbeGetRequest({
          ...fixture.requests.getCleanupCheck,
          migrationVersion: badVersion,
        })
      ).toEqual({ ok: false, reason: 'unsupported_migration_version' })
    }

    expect(
      parseContinuityProbePutRequest(
        JSON.parse(
          `{"__proto__":{"polluted":true},"migrationVersion":2,"attemptId":"${fixture.binding.attemptId}","challenge":"${fixture.binding.challenge}","probeObjectToken":"${fixture.binding.probeObjectToken}","blob":"${fixture.blob}"}`
        )
      )
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
  })

  it('rejects malformed, mixed, or server-claimed plaintext success responses', () => {
    const fixture = createSyntheticContinuityProbeFixture(3)

    expect(parseContinuityProbePutResponse(null)).toEqual({
      ok: false,
      reason: 'invalid_shape',
    })
    expect(
      parseContinuityProbePutResponse({ ok: false, objectGeneration: 1 })
    ).toEqual({ ok: false, reason: 'invalid_ok_flag' })
    expect(
      parseContinuityProbePutResponse({
        ok: true,
        objectGeneration: 1,
        plaintextVerified: true,
      })
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(
      parseContinuityProbePutResponse({
        ok: true,
        objectGeneration: 1,
        etag: 'abc',
      })
    ).toEqual({ ok: false, reason: 'unexpected_fields' })

    expect(parseContinuityProbeGetResponse({ ok: true })).toEqual({
      ok: false,
      reason: 'unexpected_fields',
    })
    expect(
      parseContinuityProbeGetResponse({ ok: true, absent: false })
    ).toEqual({ ok: false, reason: 'invalid_absent_flag' })
    expect(
      parseContinuityProbeGetResponse({
        ok: true,
        absent: true,
        objectGeneration: 1,
        blob: fixture.blob,
      })
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(
      parseContinuityProbeGetResponse({
        ok: true,
        objectGeneration: 1,
        blob: fixture.blob,
        checksumMatched: true,
      })
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(
      parseContinuityProbeGetResponse({
        ok: true,
        objectGeneration: 1,
        blob: 'AQ==',
      })
    ).toEqual({ ok: false, reason: 'invalid_blob' })
    expect(
      parseContinuityProbeGetResponse({
        ok: true,
        objectGeneration: 1,
        blob: encodeBase64Url(new Uint8Array(4097).fill(5)),
      })
    ).toEqual({ ok: false, reason: 'blob_too_large' })

    expect(parseContinuityProbeDeleteResponse({ ok: true })).toEqual({
      ok: false,
      reason: 'unexpected_fields',
    })
    expect(
      parseContinuityProbeDeleteResponse({ ok: true, absent: false })
    ).toEqual({ ok: false, reason: 'invalid_absent_flag' })
    expect(
      parseContinuityProbeDeleteResponse({ ok: false, absent: true })
    ).toEqual({ ok: false, reason: 'invalid_ok_flag' })
    expect(
      parseContinuityProbeDeleteResponse({
        ok: true,
        absent: true,
        deleted: true,
      })
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
    expect(
      parseContinuityProbeDeleteResponse(
        JSON.parse('{"__proto__":{"x":1},"ok":true,"absent":true}')
      )
    ).toEqual({ ok: false, reason: 'unexpected_fields' })
  })
})
