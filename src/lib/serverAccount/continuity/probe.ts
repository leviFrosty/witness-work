import { fromUtf8, toB64u, utf8 } from '@/lib/bytes'
import {
  assertValidContinuityBinding,
  deriveProbeKey,
  openEnvelope,
  sealEnvelope,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import {
  CONTINUITY_MIGRATION_VERSION,
  type ContinuityProbeOutcome,
  type ContinuityProbePort,
  type ContinuityProbeSessionContext,
} from '@/lib/serverAccount/continuity/types'
import {
  sessionFailureFor,
  toAccountSessionError,
} from '@/lib/serverAccount/session'

const PROBE_AAD_PREFIX = 'ww-account/v1/continuity-probe\n'
const PROBE_PAYLOAD_VERSION = 1

export function isUpgradeRequiredError(error: unknown): boolean {
  return (
    sessionFailureFor(error) === 'updateRequired' ||
    toAccountSessionError(error).failure === 'upgrade'
  )
}

export class ProbeReadSessionRejectedError extends Error {
  constructor() {
    super('Probe read session rejected')
    this.name = 'ProbeReadSessionRejectedError'
  }
}

type ProbePlaintext = {
  v: typeof PROBE_PAYLOAD_VERSION
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  attemptId: string
  challenge: string
  probeObjectToken: string
  marker: string
  createdAt: number
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

const probeAad = (input: {
  accountId: string
  attemptId: string
  challenge: string
  probeObjectToken: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  handle: string
}) =>
  utf8(
    `${PROBE_AAD_PREFIX}${input.migrationVersion}\n${input.accountId}\n${input.attemptId}\n${input.challenge}\n${input.probeObjectToken}\n${input.handle}`
  )

export const makeProbeHandle = (attemptId: string, probeObjectToken: string) =>
  `pq-probe-${attemptId}-${probeObjectToken}`

export async function cleanupOrphanedProbe(
  port: ContinuityProbePort,
  handle: string,
  context?: ContinuityProbeSessionContext
): Promise<'cleaned' | 'cleanup_failed'> {
  try {
    await port.delete(handle, context)
    const remaining = await port.get(handle, context)
    return remaining === null ? 'cleaned' : 'cleanup_failed'
  } catch (error) {
    if (isUpgradeRequiredError(error)) throw error
    return 'cleanup_failed'
  }
}

export async function runIsolatedProbeRoundtrip(input: {
  port: ContinuityProbePort
  accountId: string
  attemptId: string
  challenge: string
  probeObjectToken: string
  migrationVersion?: typeof CONTINUITY_MIGRATION_VERSION
  writeSessionId?: string
  writeKey: Uint8Array
  withReadKey: <T>(
    run: (readKey: Uint8Array, sessionId: string) => Promise<T>
  ) => Promise<T>
  randomBytes: (length: number) => Uint8Array
  now: () => number
  onProbeCreated?: (handle: string) => Promise<void>
  onProbeFailureObserved?: (
    handle: string,
    outcome: ContinuityProbeOutcome
  ) => Promise<void>
  onProbeCleaned?: (
    handle: string,
    outcome: ContinuityProbeOutcome
  ) => Promise<void>
}): Promise<ContinuityProbeOutcome> {
  const migrationVersion =
    input.migrationVersion ?? CONTINUITY_MIGRATION_VERSION
  assertValidContinuityBinding({
    accountId: input.accountId,
    attemptId: input.attemptId,
    challenge: input.challenge,
    probeObjectToken: input.probeObjectToken,
    migrationVersion,
  })

  const handle = makeProbeHandle(input.attemptId, input.probeObjectToken)
  const baseWriteContext: ContinuityProbeSessionContext | undefined =
    input.writeSessionId
      ? {
          sessionId: input.writeSessionId,
          attemptId: input.attemptId,
          challenge: input.challenge,
          migrationVersion,
          probeObjectToken: input.probeObjectToken,
        }
      : undefined

  const payload: ProbePlaintext = {
    v: PROBE_PAYLOAD_VERSION,
    migrationVersion,
    attemptId: input.attemptId,
    challenge: input.challenge,
    probeObjectToken: input.probeObjectToken,
    marker: toB64u(input.randomBytes(24)),
    createdAt: input.now(),
  }
  const aad = probeAad({
    accountId: input.accountId,
    attemptId: input.attemptId,
    challenge: input.challenge,
    probeObjectToken: input.probeObjectToken,
    migrationVersion,
    handle,
  })

  let created = false
  let verifyStatus: 'pass' | 'fail' = 'fail'
  let verifyReason: ContinuityProbeOutcome['reason'] = 'put_failed'
  let cleanupStatus: ContinuityProbeOutcome['cleanup'] = 'not_created'
  let objectGeneration: number | null = null
  let checksumMatched = false
  let upgradeError: unknown = null

  const writeDerived = deriveProbeKey(input.writeKey)
  let sealed: Uint8Array
  try {
    sealed = sealEnvelope(
      writeDerived,
      utf8(JSON.stringify(payload)),
      aad,
      input.randomBytes(24)
    )
  } finally {
    zeroizeBytes(writeDerived)
  }

  try {
    await input.onProbeCreated?.(handle)
    created = true
    let putSucceeded = false
    try {
      const putResult = await input.port.put(handle, sealed, {
        attemptId: input.attemptId,
        challenge: input.challenge,
        migrationVersion,
        probeObjectToken: input.probeObjectToken,
        ...(input.writeSessionId && { sessionId: input.writeSessionId }),
      })
      if (putResult && isPositiveInt(putResult.objectGeneration)) {
        objectGeneration = putResult.objectGeneration
        putSucceeded = true
      } else {
        verifyStatus = 'fail'
        verifyReason = 'put_failed'
      }
    } catch (error) {
      if (isUpgradeRequiredError(error)) {
        upgradeError = error
        throw error
      }
      verifyStatus = 'fail'
      verifyReason = 'put_failed'
    }

    if (putSucceeded && objectGeneration !== null) {
      const writtenGeneration = objectGeneration
      let verified: {
        status: 'pass' | 'fail'
        reason: ContinuityProbeOutcome['reason']
        matched: boolean
      }
      try {
        verified = await input.withReadKey<{
          status: 'pass' | 'fail'
          reason: ContinuityProbeOutcome['reason']
          matched: boolean
        }>(async (readKey, sessionId) => {
          let fetched: Awaited<ReturnType<ContinuityProbePort['get']>>
          try {
            fetched = await input.port.get(handle, {
              sessionId,
              attemptId: input.attemptId,
              challenge: input.challenge,
              migrationVersion,
              probeObjectToken: input.probeObjectToken,
              objectGeneration: writtenGeneration,
            })
          } catch (error) {
            if (isUpgradeRequiredError(error)) throw error
            return { status: 'fail', reason: 'get_failed', matched: false }
          }
          if (!fetched) {
            return { status: 'fail', reason: 'not_found', matched: false }
          }
          if (
            !isPositiveInt(fetched.objectGeneration) ||
            fetched.objectGeneration !== writtenGeneration
          ) {
            return {
              status: 'fail',
              reason: 'generation_mismatch',
              matched: false,
            }
          }
          const readDerived = deriveProbeKey(readKey)
          try {
            const openedBytes = openEnvelope(readDerived, fetched.blob, aad)
            const parsed = JSON.parse(
              fromUtf8(openedBytes)
            ) as Partial<ProbePlaintext>
            if (
              parsed.v === payload.v &&
              parsed.migrationVersion === payload.migrationVersion &&
              parsed.attemptId === payload.attemptId &&
              parsed.challenge === payload.challenge &&
              parsed.probeObjectToken === payload.probeObjectToken &&
              parsed.marker === payload.marker &&
              parsed.createdAt === payload.createdAt
            ) {
              return { status: 'pass', reason: 'ok', matched: true }
            }
            return { status: 'fail', reason: 'mismatch', matched: false }
          } catch {
            return { status: 'fail', reason: 'decrypt_failed', matched: false }
          } finally {
            zeroizeBytes(readDerived)
          }
        })
      } catch (error) {
        if (isUpgradeRequiredError(error)) {
          upgradeError = error
          throw error
        }
        verified =
          error instanceof ProbeReadSessionRejectedError
            ? {
                status: 'fail',
                reason: 'read_reload_rejected',
                matched: false,
              }
            : { status: 'fail', reason: 'read_reload_failed', matched: false }
      }
      verifyStatus = verified.status
      verifyReason = verified.reason
      checksumMatched = verified.matched
    }

    if (verifyStatus === 'fail') {
      await input.onProbeFailureObserved?.(handle, {
        status: 'fail',
        cleanup: 'cleanup_failed',
        objectGeneration,
        checksumMatched,
        cleanupConfirmed: false,
        reason: verifyReason,
      })
    }
  } finally {
    if (created && upgradeError === null) {
      const cleanupContext = baseWriteContext
        ? {
            ...baseWriteContext,
            ...(objectGeneration !== null && { objectGeneration }),
          }
        : undefined
      cleanupStatus = await cleanupOrphanedProbe(
        input.port,
        handle,
        cleanupContext
      )
      if (cleanupStatus === 'cleaned') {
        await input.onProbeCleaned?.(handle, {
          status: verifyStatus,
          cleanup: cleanupStatus,
          objectGeneration,
          checksumMatched,
          cleanupConfirmed: true,
          reason: verifyReason,
        })
      }
    }
  }

  const cleanupConfirmed = cleanupStatus === 'cleaned'

  if (cleanupStatus === 'cleanup_failed') {
    return {
      status: 'fail',
      cleanup: 'cleanup_failed',
      objectGeneration,
      checksumMatched,
      cleanupConfirmed: false,
      reason: verifyStatus === 'pass' ? 'cleanup_failed' : verifyReason,
    }
  }

  return {
    status: verifyStatus,
    cleanup: cleanupStatus,
    objectGeneration,
    checksumMatched,
    cleanupConfirmed,
    reason: verifyReason,
  }
}

export function createMemoryProbePort(): ContinuityProbePort & {
  handles: () => string[]
} {
  let generationCounter = 0
  const store = new Map<
    string,
    { blob: Uint8Array; objectGeneration: number }
  >()
  return {
    put: async (handle, blob) => {
      generationCounter += 1
      const objectGeneration = generationCounter
      store.set(handle, {
        blob: new Uint8Array(blob),
        objectGeneration,
      })
      return { objectGeneration }
    },
    get: async (handle) => {
      const entry = store.get(handle)
      return entry
        ? {
            blob: new Uint8Array(entry.blob),
            objectGeneration: entry.objectGeneration,
          }
        : null
    },
    delete: async (handle) => {
      store.delete(handle)
    },
    handles: () => [...store.keys()],
  }
}
