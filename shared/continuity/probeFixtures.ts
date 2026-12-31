import { encodeBase64Url } from '../pq/proofs'
import {
  CONTINUITY_PROBE_MIGRATION_VERSION,
  CONTINUITY_PROBE_PRODUCTION_ID_BYTES,
  type ContinuityProbeWireBinding,
  type ContinuityProbePutWireRequest,
  type ContinuityProbeGetWireRequest,
  type ContinuityProbeDeleteWireRequest,
  type ContinuityProbePutWireResponse,
  type ContinuityProbeGetPresentWireResponse,
  type ContinuityProbeGetAbsentWireResponse,
  type ContinuityProbeDeleteWireResponse,
} from './probe'

function deterministicBytes(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    bytes[i] = (seed * 31 + i * 17 + 7) & 0xff
  }
  return bytes
}

export type SyntheticContinuityProbeFixture = {
  binding: ContinuityProbeWireBinding
  accountId: string
  writeSessionId: string
  readSessionId: string
  blobBytes: Uint8Array
  blob: string
  objectGeneration: number
  requests: {
    put: ContinuityProbePutWireRequest
    getWithGeneration: ContinuityProbeGetWireRequest
    getCleanupCheck: ContinuityProbeGetWireRequest
    deleteWithGeneration: ContinuityProbeDeleteWireRequest
    deleteWithoutGeneration: ContinuityProbeDeleteWireRequest
  }
  responses: {
    put: ContinuityProbePutWireResponse
    getPresent: ContinuityProbeGetPresentWireResponse
    getAbsent: ContinuityProbeGetAbsentWireResponse
    delete: ContinuityProbeDeleteWireResponse
  }
}

export function createSyntheticContinuityProbeFixture(
  seed = 1
): SyntheticContinuityProbeFixture {
  const normalizedSeed = Number.isSafeInteger(seed) ? Math.abs(seed) % 251 : 1
  const attemptId = encodeBase64Url(
    deterministicBytes(
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.attemptId,
      normalizedSeed + 1
    )
  )
  const challenge = encodeBase64Url(
    deterministicBytes(
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.challenge,
      normalizedSeed + 2
    )
  )
  const probeObjectToken = encodeBase64Url(
    deterministicBytes(
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.probeObjectToken,
      normalizedSeed + 3
    )
  )
  const accountId = encodeBase64Url(
    deterministicBytes(
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.accountId,
      normalizedSeed + 4
    )
  )
  const writeSessionId = encodeBase64Url(
    deterministicBytes(
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.sessionId,
      normalizedSeed + 5
    )
  )
  const readSessionId = encodeBase64Url(
    deterministicBytes(
      CONTINUITY_PROBE_PRODUCTION_ID_BYTES.sessionId,
      normalizedSeed + 6
    )
  )
  const blobBytes = deterministicBytes(96, normalizedSeed + 7)
  const blob = encodeBase64Url(blobBytes)
  const objectGeneration = 1
  const binding: ContinuityProbeWireBinding = {
    migrationVersion: CONTINUITY_PROBE_MIGRATION_VERSION,
    attemptId,
    challenge,
    probeObjectToken,
  }
  return {
    binding,
    accountId,
    writeSessionId,
    readSessionId,
    blobBytes,
    blob,
    objectGeneration,
    requests: {
      put: { ...binding, blob },
      getWithGeneration: { ...binding, objectGeneration },
      getCleanupCheck: { ...binding },
      deleteWithGeneration: { ...binding, objectGeneration },
      deleteWithoutGeneration: { ...binding },
    },
    responses: {
      put: { ok: true, objectGeneration },
      getPresent: { ok: true, objectGeneration, blob },
      getAbsent: { ok: true, absent: true },
      delete: { ok: true, absent: true },
    },
  }
}

export const SYNTHETIC_CONTINUITY_PROBE_FIXTURE: Readonly<SyntheticContinuityProbeFixture> =
  (() => {
    const fixture = createSyntheticContinuityProbeFixture(1)
    Object.freeze(fixture.binding)
    Object.freeze(fixture.requests.put)
    Object.freeze(fixture.requests.getWithGeneration)
    Object.freeze(fixture.requests.getCleanupCheck)
    Object.freeze(fixture.requests.deleteWithGeneration)
    Object.freeze(fixture.requests.deleteWithoutGeneration)
    Object.freeze(fixture.requests)
    Object.freeze(fixture.responses.put)
    Object.freeze(fixture.responses.getPresent)
    Object.freeze(fixture.responses.getAbsent)
    Object.freeze(fixture.responses.delete)
    Object.freeze(fixture.responses)
    return Object.freeze(fixture)
  })()
