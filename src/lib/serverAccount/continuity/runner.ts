import {
  checkpointStorageKey,
  computeBeforeBaselineSeal,
  ContinuityCheckpointError,
  createEncryptedCheckpointRepository,
  createInitialCheckpoint,
  defaultProbeRecovery,
  emptyDomainSnapshot,
  emptyPhaseSnapshots,
} from '@/lib/serverAccount/continuity/checkpoint'
import {
  compareInventories,
  type ComparisonSummary,
  emptyDomainCounts,
  evaluateFloorPreservation,
} from '@/lib/serverAccount/continuity/compare'
import {
  assertValidContinuityBinding,
  ContinuityBindingValidationError,
  localKeyIdentityDigest,
  localValueDigest,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import {
  cleanupOrphanedProbe,
  ProbeReadSessionRejectedError,
  runIsolatedProbeRoundtrip,
} from '@/lib/serverAccount/continuity/probe'
import {
  CONTINUITY_DOMAINS,
  CONTINUITY_MIGRATION_VERSION,
  type CheckpointStore,
  type ContinuityAuthoritativePhase,
  type ContinuityCheckpointState,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityDomainAdapter,
  type ContinuityInventoryItem,
  type ContinuityPhase,
  type ContinuityProbeOutcome,
  type ContinuityProbePort,
  type ContinuityProbeRecoveryState,
  type ContinuityProbeSessionContext,
  type ContinuityRecoveryMethod,
  type ContinuitySessionKeyLoader,
  type ContinuityVerdictReason,
  type DomainInventorySnapshot,
  type ExportedContinuityVerdict,
  type LoadedContinuitySession,
  REQUIRED_POSTCOMMIT_FLOOR,
  REQUIRED_POSTCOMMIT_PROTOCOL_VERSION,
  type SessionIdentityBinding,
  type SessionKeyProvenance,
} from '@/lib/serverAccount/continuity/types'
import { buildContinuityVerdict } from '@/lib/serverAccount/continuity/verdict'

export type ContinuityRunRequest = {
  accountId: string
  attemptId: string
  challenge: string
  probeObjectToken: string
  migrationVersion?: typeof CONTINUITY_MIGRATION_VERSION
  deviceMode: ContinuityDeviceMode
  expectedKeyEpoch?: number
  expectedKeyGeneration?: number
}

export type ContinuityResumeRequest = ContinuityRunRequest & {
  authoritativePhase: ContinuityAuthoritativePhase
}

export type ContinuityRunnerDeps = {
  loader: ContinuitySessionKeyLoader
  adapters: Record<ContinuityDomain, ContinuityDomainAdapter>
  checkpointStore: CheckpointStore
  probePort: ContinuityProbePort
  randomBytes: (length: number) => Uint8Array
  now: () => number
  maxPagesPerDomain?: number
}

export type ContinuityBeforeResult = {
  ready: boolean
  baselineComplete: boolean
  beforeCommitted: boolean
  preExistingUnreadableTotal: number
  preExistingUnreadableByDomain: Record<ContinuityDomain, number>
  stage: ContinuityCheckpointState['stage']
  completedDomains: ContinuityDomain[]
  incompleteDomains: ContinuityDomain[]
}

export type ContinuityVerificationResult = {
  verdict: ExportedContinuityVerdict
  localComparison: ComparisonSummary
  stage: ContinuityCheckpointState['stage']
  probeRecovery: ContinuityProbeRecoveryState
}

export type ContinuityResumeResult =
  | { phase: 'precommit'; before: ContinuityBeforeResult }
  | { phase: 'postcommit'; after: ContinuityVerificationResult }

const SUPPORTED_PROTOCOL_VERSIONS = new Set([1, 2])
const SUPPORTED_KEY_PROVENANCES = new Set<SessionKeyProvenance>([
  'fresh_recovery_key',
  'fresh_passkey_unwrap',
  'fresh_device_approval',
  'device_keystore',
  'cached',
])

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isSupportedVersionNumber(value: unknown): value is number {
  return typeof value === 'number' && SUPPORTED_PROTOCOL_VERSIONS.has(value)
}

function recoveryMethodFromProvenance(
  provenance: SessionKeyProvenance
): ContinuityRecoveryMethod | null {
  if (provenance === 'fresh_recovery_key') return 'recovery_key'
  if (provenance === 'fresh_passkey_unwrap') return 'passkey_prf'
  if (provenance === 'fresh_device_approval') return 'device_approval'
  return null
}

function validateLoadedSession(loaded: LoadedContinuitySession): boolean {
  if (typeof loaded !== 'object' || loaded === null) return false
  if (typeof loaded.accountId !== 'string' || loaded.accountId.length === 0)
    return false
  if (
    !(loaded.accountKey instanceof Uint8Array) ||
    loaded.accountKey.length !== 32
  )
    return false
  if (
    !isSafeNonNegativeInt(loaded.keyEpoch) ||
    !isPositiveInt(loaded.keyGeneration)
  )
    return false
  if (typeof loaded.sessionId !== 'string' || loaded.sessionId.length === 0)
    return false
  if (!isSupportedVersionNumber(loaded.sessionProtocolVersion)) return false
  if (
    typeof loaded.sessionAccepted !== 'boolean' ||
    typeof loaded.usedCachedKey !== 'boolean' ||
    typeof loaded.freshSessionReload !== 'boolean' ||
    typeof loaded.freshKeyReload !== 'boolean' ||
    typeof loaded.plaintextCacheBypassed !== 'boolean'
  )
    return false
  if (!SUPPORTED_KEY_PROVENANCES.has(loaded.keyProvenance)) return false
  const floor = loaded.floor
  if (typeof floor !== 'object' || floor === null) return false
  if (
    !isSafeNonNegativeInt(floor.keyEpoch) ||
    !isPositiveInt(floor.keyGeneration) ||
    !isSupportedVersionNumber(floor.protocolFloor) ||
    !isSupportedVersionNumber(floor.committedProtocolFloor) ||
    floor.committedProtocolFloor > floor.protocolFloor ||
    (floor.serverMode !== 'dual_or_current' && floor.serverMode !== 'old_only')
  )
    return false
  return true
}

function mergeInventoryItems(
  existing: readonly ContinuityInventoryItem[],
  incoming: readonly ContinuityInventoryItem[]
): ContinuityInventoryItem[] {
  const map = new Map<string, ContinuityInventoryItem>()
  for (const item of existing) map.set(item.itemId, item)
  for (const item of incoming) map.set(item.itemId, item)
  return [...map.values()].sort((a, b) =>
    a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0
  )
}

function cloneDomainSnapshot(
  snapshot: DomainInventorySnapshot
): DomainInventorySnapshot {
  return {
    ...snapshot,
    items: [...snapshot.items],
    ...(snapshot.credentialChecks && {
      credentialChecks: { ...snapshot.credentialChecks },
    }),
  }
}

function bindingFromSession(
  loaded: LoadedContinuitySession
): SessionIdentityBinding {
  return {
    accountId: loaded.accountId,
    keyEpoch: loaded.keyEpoch,
    keyGeneration: loaded.keyGeneration,
    keyIdentityDigest: localKeyIdentityDigest(loaded.accountKey),
    sessionProtocolVersion: loaded.sessionProtocolVersion,
    sessionAccepted: loaded.sessionAccepted,
    floor: { ...loaded.floor },
  }
}

function sameSessionIdentity(
  a: SessionIdentityBinding,
  b: SessionIdentityBinding
): boolean {
  return (
    a.accountId === b.accountId &&
    a.keyEpoch === b.keyEpoch &&
    a.keyGeneration === b.keyGeneration &&
    a.keyIdentityDigest === b.keyIdentityDigest
  )
}

function sameSessionIdentityAndFloor(
  a: SessionIdentityBinding,
  b: SessionIdentityBinding
): boolean {
  return (
    sameSessionIdentity(a, b) &&
    a.sessionProtocolVersion === b.sessionProtocolVersion &&
    a.sessionAccepted === b.sessionAccepted &&
    a.floor.keyEpoch === b.floor.keyEpoch &&
    a.floor.keyGeneration === b.floor.keyGeneration &&
    a.floor.protocolFloor === b.floor.protocolFloor &&
    a.floor.committedProtocolFloor === b.floor.committedProtocolFloor &&
    a.floor.serverMode === b.floor.serverMode
  )
}

function isFreshRecoveryProvenance(loaded: LoadedContinuitySession): boolean {
  return (
    recoveryMethodFromProvenance(loaded.keyProvenance) !== null &&
    !loaded.usedCachedKey &&
    loaded.freshKeyReload &&
    loaded.plaintextCacheBypassed
  )
}

function preExistingSummaryOf(
  snapshots: Record<ContinuityDomain, DomainInventorySnapshot>
): {
  total: number
  byDomain: Record<ContinuityDomain, number>
} {
  let total = 0
  const byDomain = {} as Record<ContinuityDomain, number>
  for (const domain of CONTINUITY_DOMAINS) {
    const count = snapshots[domain].items.filter(
      (item) => item.status === 'unreadable' || item.status === 'missing'
    ).length
    byDomain[domain] = count
    total += count
  }
  return { total, byDomain }
}

function beforeReadinessFrom(
  state: ContinuityCheckpointState
): ContinuityBeforeResult {
  const completedDomains = CONTINUITY_DOMAINS.filter(
    (domain) =>
      state.before[domain].status === 'complete' &&
      !state.before[domain].truncated
  )
  const incompleteDomains = CONTINUITY_DOMAINS.filter(
    (domain) => !completedDomains.includes(domain)
  )
  const preExisting = preExistingSummaryOf(state.before)
  const baselineComplete =
    incompleteDomains.length === 0 &&
    state.beforeCommitted &&
    state.beforeFloor !== null &&
    state.beforeBinding !== null &&
    state.beforeBinding.sessionAccepted &&
    state.beforeFloor.serverMode === 'dual_or_current'
  return {
    ready: baselineComplete && preExisting.total === 0,
    baselineComplete,
    beforeCommitted: state.beforeCommitted,
    preExistingUnreadableTotal: preExisting.total,
    preExistingUnreadableByDomain: preExisting.byDomain,
    stage: state.stage,
    completedDomains,
    incompleteDomains,
  }
}

function recordReloadAudit(
  state: ContinuityCheckpointState,
  phase: ContinuityPhase | 'probe',
  loaded: LoadedContinuitySession
): void {
  const audit = state.reloadAudit
  if (!loaded.plaintextCacheBypassed) {
    audit.anyPlaintextCacheDetected = true
  }
  if (loaded.usedCachedKey || loaded.keyProvenance === 'cached') {
    audit.anyCachedKeyDetected = true
  }
  if (!loaded.freshSessionReload) {
    audit.anyFreshSessionReloadFailed = true
  }
  if (!loaded.freshKeyReload) {
    audit.anyFreshKeyReloadFailed = true
  }

  const sessionReused = audit.seenSessionIds.includes(loaded.sessionId)
  if (sessionReused) {
    audit.anyFreshSessionReloadFailed = true
  } else {
    audit.seenSessionIds.push(loaded.sessionId)
  }

  if (phase === 'before') {
    audit.beforeReloadCount += 1
    audit.beforeSessionId = loaded.sessionId
    return
  }

  if (phase === 'after') {
    audit.afterReloadCount += 1
    audit.afterSessionId = loaded.sessionId
  } else {
    audit.probeReloadCount += 1
  }

  if (!loaded.sessionAccepted) {
    audit.anyPostcommitSessionUnaccepted = true
  }

  if (state.deviceMode === 'clean_device_restore') {
    const method = recoveryMethodFromProvenance(loaded.keyProvenance)
    if (phase === 'after') {
      if (method !== null && isFreshRecoveryProvenance(loaded)) {
        if (
          audit.cleanDeviceRecoveryMethod !== null &&
          audit.cleanDeviceRecoveryMethod !== method
        ) {
          audit.anyCleanDeviceKeyProvenanceInvalid = true
        } else {
          audit.cleanDeviceRecoveryMethod = method
          audit.cleanDeviceFreshRecoveryProven = true
        }
      } else {
        audit.anyCleanDeviceKeyProvenanceInvalid = true
      }
    } else {
      const validProbeCleanProvenance =
        (method !== null && isFreshRecoveryProvenance(loaded)) ||
        (loaded.keyProvenance === 'device_keystore' &&
          audit.cleanDeviceFreshRecoveryProven &&
          !loaded.usedCachedKey &&
          loaded.freshKeyReload &&
          loaded.plaintextCacheBypassed)
      if (!validProbeCleanProvenance) {
        audit.anyCleanDeviceKeyProvenanceInvalid = true
      }
    }
  }
}

function cleanDeviceFreshRecoveryVerifiedOf(
  state: ContinuityCheckpointState
): boolean | null {
  if (state.deviceMode !== 'clean_device_restore') return null
  const audit = state.reloadAudit
  return (
    audit.cleanDeviceFreshRecoveryProven &&
    audit.cleanDeviceRecoveryMethod !== null &&
    !audit.anyCleanDeviceKeyProvenanceInvalid &&
    !audit.anyCachedKeyDetected &&
    !audit.anyFreshKeyReloadFailed &&
    !audit.anyPlaintextCacheDetected
  )
}

function cloneProbeRecovery(
  recovery: ContinuityProbeRecoveryState
): ContinuityProbeRecoveryState {
  return {
    status: recovery.status,
    requiresFreshAttempt: recovery.requiresFreshAttempt,
    cleanedAt: recovery.cleanedAt,
  }
}

function effectiveProbeRecovery(
  state: ContinuityCheckpointState
): ContinuityProbeRecoveryState {
  if (state.pendingProbeHandle !== null) {
    return {
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    }
  }
  return cloneProbeRecovery(state.probeRecovery)
}

function hasPriorProbeVerificationFailure(
  outcome: ContinuityProbeOutcome | null
): boolean {
  return (
    outcome !== null &&
    outcome.status === 'fail' &&
    outcome.reason !== 'cleanup_failed'
  )
}

function probeOutcomeAfterOrphanCleaned(
  prior: ContinuityProbeOutcome | null
): ContinuityProbeOutcome {
  if (hasPriorProbeVerificationFailure(prior)) {
    return {
      ...prior!,
      cleanup: 'cleaned',
      cleanupConfirmed: true,
    }
  }
  return {
    status: 'incomplete',
    cleanup: 'cleaned',
    objectGeneration: prior?.objectGeneration ?? null,
    checksumMatched: prior?.checksumMatched ?? false,
    cleanupConfirmed: true,
    reason: 'recovery_attempt_required',
  }
}

function probeOutcomeAfterCleanupFailed(
  prior: ContinuityProbeOutcome | null
): ContinuityProbeOutcome {
  if (hasPriorProbeVerificationFailure(prior)) {
    return {
      ...prior!,
      status: 'fail',
      cleanup: 'cleanup_failed',
      cleanupConfirmed: false,
    }
  }
  return {
    status: 'fail',
    cleanup: 'cleanup_failed',
    objectGeneration: prior?.objectGeneration ?? null,
    checksumMatched: prior?.checksumMatched ?? false,
    cleanupConfirmed: false,
    reason: 'cleanup_failed',
  }
}

function appendLatchedFailureReasons(
  state: ContinuityCheckpointState,
  reasons: readonly ContinuityVerdictReason[]
): void {
  for (const reason of reasons) {
    if (!state.latchedFailureReasons.includes(reason)) {
      state.latchedFailureReasons.push(reason)
    }
  }
}

function refusedVerificationResult(input: {
  request: ContinuityRunRequest
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  completedAt: number
  loaded: LoadedContinuitySession | null
  beforeFloor: ContinuityCheckpointState['beforeFloor']
  afterBinding: SessionIdentityBinding | null
  extraReasons: ContinuityVerdictReason[]
  stage: ContinuityCheckpointState['stage']
  existingComparison?: ComparisonSummary
  probe?: ContinuityProbeOutcome | null
  probeRecovery?: ContinuityProbeRecoveryState
  freshSessionReloadVerified?: boolean
  freshKeyReloadVerified?: boolean
  plaintextCacheBypassed?: boolean
  cachedKeyDetected?: boolean
  cleanDeviceFreshRecoveryVerified?: boolean | null
  cleanDeviceRecoveryMethod?: ContinuityRecoveryMethod | null
  reconcileOnly?: boolean
}): ContinuityVerificationResult {
  const comparison: ComparisonSummary = input.existingComparison
    ? {
        ...input.existingComparison,
        reasons: [
          ...new Set([
            ...input.existingComparison.reasons,
            ...input.extraReasons,
          ]),
        ],
      }
    : (() => {
        const domains = Object.fromEntries(
          CONTINUITY_DOMAINS.map((domain) => [
            domain,
            {
              ...emptyDomainCounts(),
              ...(input.reconcileOnly && {
                status: 'pending_reconcile' as const,
              }),
            },
          ])
        ) as Record<ContinuityDomain, ReturnType<typeof emptyDomainCounts>>

        const floorCheck =
          input.loaded && input.afterBinding
            ? evaluateFloorPreservation(
                input.beforeFloor,
                input.loaded.floor,
                input.afterBinding
              )
            : {
                keyFloorPreserved: false,
                protocolFloorPreserved: false,
                postcommitProtocolVerified: false,
                postcommitFloorCommitted: false,
                serverFloorCompatible: false,
                reasons: [] as ContinuityVerdictReason[],
              }

        return {
          items: [],
          domains,
          reasons: [...new Set([...floorCheck.reasons, ...input.extraReasons])],
          keyFloorPreserved: floorCheck.keyFloorPreserved,
          protocolFloorPreserved: floorCheck.protocolFloorPreserved,
          postcommitProtocolVerified: floorCheck.postcommitProtocolVerified,
          postcommitFloorCommitted: floorCheck.postcommitFloorCommitted,
          serverFloorCompatible: floorCheck.serverFloorCompatible,
        }
      })()

  const verdict = buildContinuityVerdict({
    attemptId: input.request.attemptId,
    challenge: input.request.challenge,
    migrationVersion: input.migrationVersion,
    deviceMode: input.request.deviceMode,
    completedAt: input.completedAt,
    keyEpoch: input.afterBinding?.keyEpoch ?? null,
    keyGeneration: input.afterBinding?.keyGeneration ?? null,
    comparison,
    probe: input.probe ?? null,
    recovery: undefined,
    cleanDeviceFreshRecoveryVerified:
      input.cleanDeviceFreshRecoveryVerified !== undefined
        ? input.cleanDeviceFreshRecoveryVerified
        : input.request.deviceMode === 'clean_device_restore'
          ? false
          : null,
    cleanDeviceRecoveryMethod:
      input.cleanDeviceRecoveryMethod !== undefined
        ? input.cleanDeviceRecoveryMethod
        : null,
    freshSessionReloadVerified:
      input.freshSessionReloadVerified ??
      input.loaded?.freshSessionReload === true,
    freshKeyReloadVerified:
      input.freshKeyReloadVerified ?? input.loaded?.freshKeyReload === true,
    plaintextCacheBypassed:
      input.plaintextCacheBypassed ??
      input.loaded?.plaintextCacheBypassed === true,
    cachedKeyDetected:
      input.cachedKeyDetected ??
      (input.loaded
        ? input.loaded.usedCachedKey || input.loaded.keyProvenance === 'cached'
        : false),
    extraReasons: input.extraReasons,
  })
  return {
    verdict,
    localComparison: comparison,
    stage: input.stage,
    probeRecovery: input.probeRecovery
      ? cloneProbeRecovery(input.probeRecovery)
      : defaultProbeRecovery(),
  }
}

export function createContinuityRunner(deps: ContinuityRunnerDeps) {
  const maxPagesPerDomain = deps.maxPagesPerDomain ?? 100
  const checkpoints = createEncryptedCheckpointRepository({
    store: deps.checkpointStore,
    randomBytes: deps.randomBytes,
  })
  const attemptLocks = new Map<string, Promise<void>>()
  let reloadSequence = 0

  async function withAttemptLock<T>(
    accountId: string,
    attemptId: string,
    run: () => Promise<T>
  ): Promise<T> {
    const lockKey = checkpointStorageKey(accountId, attemptId)
    const previous = attemptLocks.get(lockKey) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    attemptLocks.set(lockKey, tail)
    await previous
    try {
      return await run()
    } finally {
      release()
      if (attemptLocks.get(lockKey) === tail) {
        attemptLocks.delete(lockKey)
      }
    }
  }

  function validateRequest(
    request: ContinuityRunRequest
  ): typeof CONTINUITY_MIGRATION_VERSION {
    const migrationVersion =
      request.migrationVersion ?? CONTINUITY_MIGRATION_VERSION
    assertValidContinuityBinding({
      attemptId: request.attemptId,
      challenge: request.challenge,
      probeObjectToken: request.probeObjectToken,
      migrationVersion,
    })
    if (
      request.expectedKeyEpoch !== undefined &&
      !isSafeNonNegativeInt(request.expectedKeyEpoch)
    ) {
      throw new ContinuityBindingValidationError(
        'Invalid expected key epoch format'
      )
    }
    if (
      request.expectedKeyGeneration !== undefined &&
      !isPositiveInt(request.expectedKeyGeneration)
    ) {
      throw new ContinuityBindingValidationError(
        'Invalid expected key generation format'
      )
    }
    return migrationVersion
  }

  async function withFreshSession<T>(
    request: ContinuityRunRequest,
    migrationVersion: typeof CONTINUITY_MIGRATION_VERSION,
    phase: ContinuityPhase | 'probe' | 'resume',
    run: (loaded: LoadedContinuitySession) => Promise<T>
  ): Promise<T> {
    reloadSequence += 1
    const loaded = await deps.loader.loadFresh({
      accountId: request.accountId,
      attemptId: request.attemptId,
      challenge: request.challenge,
      migrationVersion,
      phase,
      reloadSequence,
    })
    const keyCopy =
      loaded?.accountKey instanceof Uint8Array
        ? new Uint8Array(loaded.accountKey)
        : new Uint8Array(0)
    const scopedLoaded: LoadedContinuitySession = {
      ...loaded,
      accountKey: keyCopy,
    }
    try {
      return await run(scopedLoaded)
    } finally {
      zeroizeBytes(keyCopy)
      loaded?.dispose?.()
    }
  }

  async function capturePhase(
    state: ContinuityCheckpointState,
    phase: ContinuityPhase,
    loaded: LoadedContinuitySession,
    pinnedBinding: SessionIdentityBinding
  ): Promise<void> {
    const bucket = phase === 'before' ? state.before : state.after

    for (const domain of CONTINUITY_DOMAINS) {
      const previous = bucket[domain]
      const current =
        previous.cursor === null && previous.status !== 'complete'
          ? emptyDomainSnapshot(domain)
          : cloneDomainSnapshot(previous)
      if (current.status === 'complete' && !current.truncated) continue

      current.status = 'in_progress'
      current.truncated = false
      current.errorCode = null
      bucket[domain] = current
      state.updatedAt = deps.now()
      await checkpoints.save(loaded.accountKey, state)

      const adapter = deps.adapters[domain]
      let pages = 0
      try {
        while (pages < maxPagesPerDomain) {
          if (
            loaded.accountId !== pinnedBinding.accountId ||
            loaded.keyEpoch !== pinnedBinding.keyEpoch ||
            loaded.keyGeneration !== pinnedBinding.keyGeneration
          ) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Session binding drifted across pages'
            )
          }
          pages += 1
          const page = await adapter.capture({
            accountId: loaded.accountId,
            accountKey: loaded.accountKey,
            keyEpoch: loaded.keyEpoch,
            keyHistory: loaded.keyHistory,
            phase,
            deviceMode: state.deviceMode,
            cursor: current.cursor,
            existingItems: current.items,
          })
          current.items = mergeInventoryItems(current.items, page.items)
          if (page.credentialChecks) {
            current.credentialChecks = page.credentialChecks
          }
          current.cursor = page.nextCursor

          if (page.done) {
            current.status = 'complete'
            current.truncated = false
            current.completedAt = deps.now()
            bucket[domain] = cloneDomainSnapshot(current)
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
            break
          }

          if (page.nextCursor === 'truncated' || page.nextCursor === null) {
            current.status = 'in_progress'
            current.truncated = true
            current.cursor = null
            bucket[domain] = cloneDomainSnapshot(current)
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
            break
          }

          bucket[domain] = cloneDomainSnapshot(current)
          state.updatedAt = deps.now()
          await checkpoints.save(loaded.accountKey, state)
        }

        if (current.status !== 'complete') {
          current.truncated = true
          current.status = 'in_progress'
          bucket[domain] = cloneDomainSnapshot(current)
          state.updatedAt = deps.now()
          await checkpoints.save(loaded.accountKey, state)
        }
      } catch (error) {
        current.status = 'failed'
        current.errorCode =
          error instanceof Error ? error.name : 'capture_failed'
        bucket[domain] = cloneDomainSnapshot(current)
        state.updatedAt = deps.now()
        await checkpoints.save(loaded.accountKey, state)
        throw error
      }
    }
  }

  async function captureBefore(
    request: ContinuityRunRequest
  ): Promise<ContinuityBeforeResult> {
    const migrationVersion = validateRequest(request)
    return withAttemptLock(request.accountId, request.attemptId, () =>
      withFreshSession(request, migrationVersion, 'before', async (loaded) => {
        if (!validateLoadedSession(loaded)) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Invalid precommit session metadata'
          )
        }
        if (loaded.accountId !== request.accountId) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Loaded session account mismatch'
          )
        }
        if (!loaded.sessionAccepted) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Precommit session is not accepted'
          )
        }
        if (loaded.floor.serverMode !== 'dual_or_current') {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Precommit server mode is incompatible'
          )
        }
        if (
          !loaded.freshSessionReload ||
          !loaded.freshKeyReload ||
          !loaded.plaintextCacheBypassed ||
          loaded.usedCachedKey ||
          loaded.keyProvenance === 'cached'
        ) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Precommit session or key reload is not fresh'
          )
        }
        if (
          loaded.keyEpoch !== loaded.floor.keyEpoch ||
          loaded.keyGeneration !== loaded.floor.keyGeneration ||
          (request.expectedKeyEpoch !== undefined &&
            loaded.keyEpoch !== request.expectedKeyEpoch) ||
          (request.expectedKeyGeneration !== undefined &&
            loaded.keyGeneration !== request.expectedKeyGeneration)
        ) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Loaded session key generation mismatch'
          )
        }

        const currentBinding = bindingFromSession(loaded)
        const existing = await checkpoints.load(loaded.accountKey, {
          accountId: request.accountId,
          attemptId: request.attemptId,
          challenge: request.challenge,
          probeObjectToken: request.probeObjectToken,
          migrationVersion,
        })

        if (existing) {
          if (existing.deviceMode !== request.deviceMode) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Checkpoint deviceMode mismatch'
            )
          }
          if (existing.beforeCommitted) {
            const expectedSeal = computeBeforeBaselineSeal(existing)
            if (existing.beforeBaselineSeal !== expectedSeal) {
              throw new ContinuityCheckpointError(
                'binding_mismatch',
                'Committed baseline seal mismatch'
              )
            }
            if (
              !existing.beforeBinding ||
              !existing.beforeFloor ||
              !existing.beforeBinding.sessionAccepted ||
              existing.beforeFloor.serverMode !== 'dual_or_current' ||
              !sameSessionIdentity(existing.beforeBinding, currentBinding)
            ) {
              throw new ContinuityCheckpointError(
                'binding_mismatch',
                'Committed baseline identity mismatch'
              )
            }
            return beforeReadinessFrom(existing)
          }
          if (
            existing.pendingProbeHandle !== null ||
            existing.probeRecovery.status !== 'none' ||
            existing.probeOutcome !== null ||
            existing.latchedFailureReasons.length > 0
          ) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Attempt already recorded verification evidence'
            )
          }
          if (
            existing.reloadAudit.anyFreshSessionReloadFailed ||
            existing.reloadAudit.anyFreshKeyReloadFailed ||
            existing.reloadAudit.anyPlaintextCacheDetected ||
            existing.reloadAudit.anyCachedKeyDetected
          ) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Precommit baseline reload audit already failed'
            )
          }
          if (
            existing.beforeBinding &&
            !sameSessionIdentity(existing.beforeBinding, currentBinding)
          ) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Before baseline identity drifted during retry'
            )
          }
        }

        const state =
          existing ??
          createInitialCheckpoint({
            accountId: request.accountId,
            attemptId: request.attemptId,
            challenge: request.challenge,
            probeObjectToken: request.probeObjectToken,
            migrationVersion,
            deviceMode: request.deviceMode,
            now: deps.now(),
          })

        state.beforeBinding = currentBinding
        state.beforeFloor = { ...loaded.floor }
        recordReloadAudit(state, 'before', loaded)
        state.updatedAt = deps.now()
        await checkpoints.save(loaded.accountKey, state)

        if (state.reloadAudit.anyFreshSessionReloadFailed) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Precommit session was reused'
          )
        }
        await capturePhase(state, 'before', loaded, currentBinding)

        const allBeforeComplete =
          CONTINUITY_DOMAINS.every(
            (domain) =>
              state.before[domain].status === 'complete' &&
              !state.before[domain].truncated
          ) &&
          !state.reloadAudit.anyFreshSessionReloadFailed &&
          !state.reloadAudit.anyFreshKeyReloadFailed &&
          !state.reloadAudit.anyPlaintextCacheDetected &&
          !state.reloadAudit.anyCachedKeyDetected

        if (allBeforeComplete) {
          state.beforeCommitted = true
          state.beforeBaselineSeal = computeBeforeBaselineSeal(state)
          state.stage = 'after'
          state.updatedAt = deps.now()
          await checkpoints.save(loaded.accountKey, state)
        }

        return beforeReadinessFrom(state)
      })
    )
  }

  function rejectionKey(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ) {
    return (
      checkpointStorageKey(binding.accountId, binding.attemptId) + ':rejected'
    )
  }

  async function verifyAfter(
    request: ContinuityRunRequest,
    options: { runProbe?: boolean } = {}
  ): Promise<ContinuityVerificationResult> {
    const migrationVersion = validateRequest(request)
    const runProbe = options.runProbe ?? true

    return withAttemptLock(request.accountId, request.attemptId, () =>
      withFreshSession(request, migrationVersion, 'after', async (loaded) => {
        const key = rejectionKey(request)
        const binding = localValueDigest('continuity:rejected', [
          migrationVersion,
          request.challenge,
          request.probeObjectToken,
        ])
        const rejected =
          (await deps.checkpointStore.read(key))?.split(' ') ?? []
        const rejectBinding = async () => {
          if (!rejected.includes(binding))
            await deps.checkpointStore.write(
              key,
              [...rejected, binding].join(' ')
            )
        }
        if (rejected.includes(binding) || !validateLoadedSession(loaded)) {
          await rejectBinding()
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded: null,
            beforeFloor: null,
            afterBinding: null,
            extraReasons: ['invalid_session_metadata'],
            stage: 'before',
          })
        }

        if (loaded.accountId !== request.accountId) {
          await rejectBinding()
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: null,
            afterBinding: null,
            extraReasons: ['account_binding_mismatch'],
            stage: 'before',
          })
        }

        const currentBinding = bindingFromSession(loaded)

        let state: ContinuityCheckpointState | null = null
        try {
          state = await checkpoints.load(loaded.accountKey, {
            accountId: request.accountId,
            attemptId: request.attemptId,
            challenge: request.challenge,
            probeObjectToken: request.probeObjectToken,
            migrationVersion,
          })
        } catch (error) {
          if (error instanceof ContinuityCheckpointError) {
            await rejectBinding()
            return refusedVerificationResult({
              request,
              migrationVersion,
              completedAt: deps.now(),
              loaded,
              beforeFloor: null,
              afterBinding: currentBinding,
              extraReasons: ['checkpoint_binding_mismatch'],
              stage: 'before',
            })
          }
          throw error
        }

        if (!state) {
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: null,
            afterBinding: currentBinding,
            extraReasons: ['missing_before_baseline'],
            stage: 'before',
          })
        }

        if (state.deviceMode !== request.deviceMode) {
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: state.beforeFloor,
            afterBinding: currentBinding,
            extraReasons: ['checkpoint_binding_mismatch'],
            stage: state.stage,
          })
        }

        const beforeComplete =
          state.beforeCommitted &&
          state.beforeFloor !== null &&
          state.beforeBinding !== null &&
          state.beforeBinding.sessionAccepted &&
          state.beforeFloor.serverMode === 'dual_or_current' &&
          CONTINUITY_DOMAINS.every(
            (domain) =>
              state!.before[domain].status === 'complete' &&
              !state!.before[domain].truncated
          )

        if (!beforeComplete) {
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: state.beforeFloor,
            afterBinding: currentBinding,
            extraReasons: ['incomplete_before_baseline'],
            stage: 'before',
          })
        }

        if (state.beforeBaselineSeal !== computeBeforeBaselineSeal(state)) {
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: state.beforeFloor,
            afterBinding: currentBinding,
            extraReasons: ['baseline_tampered'],
            stage: state.stage,
            probeRecovery: effectiveProbeRecovery(state),
          })
        }

        const currentSessionPreActionReasons: ContinuityVerdictReason[] = []
        let invalidateCachedAfter = false

        if (state.beforeBinding!.accountId !== currentBinding.accountId) {
          currentSessionPreActionReasons.push('account_binding_mismatch')
        }
        if (
          loaded.keyEpoch !== loaded.floor.keyEpoch ||
          loaded.keyGeneration !== loaded.floor.keyGeneration ||
          (request.expectedKeyEpoch !== undefined &&
            loaded.keyEpoch !== request.expectedKeyEpoch) ||
          (request.expectedKeyGeneration !== undefined &&
            loaded.keyGeneration !== request.expectedKeyGeneration)
        ) {
          currentSessionPreActionReasons.push('key_generation_mismatch')
        }

        if (state.afterBinding) {
          if (!sameSessionIdentity(state.afterBinding, currentBinding)) {
            state.reloadAudit.anyAfterIdentityDriftDetected = true
            currentSessionPreActionReasons.push('key_generation_mismatch')
          } else if (
            !sameSessionIdentityAndFloor(state.afterBinding, currentBinding)
          ) {
            invalidateCachedAfter = true
          }
        }

        const completedProbe = state.probeOutcome?.status === 'pass'
        if (
          completedProbe &&
          (!state.probeBinding ||
            !state.afterBinding ||
            !sameSessionIdentityAndFloor(state.probeBinding, currentBinding) ||
            invalidateCachedAfter)
        ) {
          currentSessionPreActionReasons.push('checkpoint_binding_mismatch')
        }

        const floorEval = evaluateFloorPreservation(
          state.beforeFloor,
          loaded.floor,
          currentBinding
        )
        for (const reason of floorEval.reasons) {
          if (!currentSessionPreActionReasons.includes(reason)) {
            currentSessionPreActionReasons.push(reason)
          }
        }

        const beforeBind = state.beforeBinding!
        const epochIncreased = currentBinding.keyEpoch > beforeBind.keyEpoch
        const genIncreased =
          currentBinding.keyGeneration > beforeBind.keyGeneration
        const identityChanged =
          currentBinding.keyIdentityDigest !== beforeBind.keyIdentityDigest

        let unauthorizedAdvance = false
        if (
          currentBinding.keyEpoch === beforeBind.keyEpoch &&
          currentBinding.keyGeneration === beforeBind.keyGeneration &&
          identityChanged
        ) {
          currentSessionPreActionReasons.push('key_generation_mismatch')
        } else if (epochIncreased || genIncreased) {
          const explicitlyAuthorized =
            request.expectedKeyEpoch === currentBinding.keyEpoch &&
            request.expectedKeyGeneration === currentBinding.keyGeneration
          if (!explicitlyAuthorized) {
            unauthorizedAdvance = true
          }
        }

        const priorDriftLatched =
          state.reloadAudit.anyAfterIdentityDriftDetected
        const currentSessionReused = state.reloadAudit.seenSessionIds.includes(
          loaded.sessionId
        )
        const priorCleanRecoveryMethod =
          state.reloadAudit.cleanDeviceRecoveryMethod
        const currentRecoveryMethod = recoveryMethodFromProvenance(
          loaded.keyProvenance
        )

        if (!loaded.freshSessionReload || currentSessionReused) {
          currentSessionPreActionReasons.push('fresh_session_reload_unverified')
        }
        if (!loaded.freshKeyReload) {
          currentSessionPreActionReasons.push('fresh_key_reload_unverified')
        }
        if (!loaded.plaintextCacheBypassed) {
          currentSessionPreActionReasons.push('plaintext_cache_detected')
        }
        if (loaded.usedCachedKey || loaded.keyProvenance === 'cached') {
          currentSessionPreActionReasons.push('cached_key_detected')
        }
        if (!loaded.sessionAccepted) {
          currentSessionPreActionReasons.push('postcommit_session_unaccepted')
        }
        if (state.deviceMode === 'clean_device_restore') {
          const currentCleanRecoveryValid =
            currentRecoveryMethod !== null &&
            isFreshRecoveryProvenance(loaded) &&
            (priorCleanRecoveryMethod === null ||
              priorCleanRecoveryMethod === currentRecoveryMethod)
          if (!currentCleanRecoveryValid) {
            currentSessionPreActionReasons.push(
              'clean_device_recovery_unverified'
            )
          }
        }

        const identityOrFloorFailures = currentSessionPreActionReasons.filter(
          (reason) =>
            reason === 'account_binding_mismatch' ||
            reason === 'key_generation_mismatch' ||
            reason === 'checkpoint_binding_mismatch' ||
            reason === 'epoch_floor_reduced' ||
            reason === 'protocol_floor_reduced' ||
            reason === 'old_only_server_forbidden' ||
            reason === 'postcommit_session_unaccepted' ||
            reason === 'postcommit_protocol_not_v2' ||
            reason === 'postcommit_floor_not_committed'
        )
        if (identityOrFloorFailures.length > 0) {
          appendLatchedFailureReasons(state, identityOrFloorFailures)
          state.reloadAudit.anyAfterIdentityDriftDetected = true
        }
        recordReloadAudit(state, 'after', loaded)
        state.updatedAt = deps.now()
        await checkpoints.save(loaded.accountKey, state)

        const freshSessionReloadVerified =
          state.reloadAudit.afterReloadCount > 0 &&
          !state.reloadAudit.anyFreshSessionReloadFailed
        const freshKeyReloadVerified =
          state.reloadAudit.afterReloadCount > 0 &&
          !state.reloadAudit.anyFreshKeyReloadFailed
        const plaintextCacheBypassed =
          !state.reloadAudit.anyPlaintextCacheDetected
        const cachedKeyDetected = state.reloadAudit.anyCachedKeyDetected
        const cleanDeviceFreshRecoveryVerified =
          cleanDeviceFreshRecoveryVerifiedOf(state)

        const historicalAuditReasons: ContinuityVerdictReason[] = [
          ...state.latchedFailureReasons,
        ]
        if (priorDriftLatched) {
          historicalAuditReasons.push('key_generation_mismatch')
        }
        if (!freshSessionReloadVerified) {
          historicalAuditReasons.push('fresh_session_reload_unverified')
        }
        if (!freshKeyReloadVerified) {
          historicalAuditReasons.push('fresh_key_reload_unverified')
        }
        if (!plaintextCacheBypassed) {
          historicalAuditReasons.push('plaintext_cache_detected')
        }
        if (cachedKeyDetected) {
          historicalAuditReasons.push('cached_key_detected')
        }
        if (state.reloadAudit.anyPostcommitSessionUnaccepted) {
          historicalAuditReasons.push('postcommit_session_unaccepted')
        }
        if (
          state.deviceMode === 'clean_device_restore' &&
          cleanDeviceFreshRecoveryVerified !== true
        ) {
          historicalAuditReasons.push('clean_device_recovery_unverified')
        }

        const dedupedCurrentReasons = [
          ...new Set(currentSessionPreActionReasons),
        ]
        const dedupedPreActionReasons = [
          ...new Set([...dedupedCurrentReasons, ...historicalAuditReasons]),
        ]
        const currentSessionAuthorizedForCleanup =
          dedupedCurrentReasons.length === 0 && !unauthorizedAdvance

        const priorComparison = (): ComparisonSummary | undefined => {
          if (
            !CONTINUITY_DOMAINS.some(
              (domain) => state!.after[domain].status !== 'pending'
            )
          )
            return undefined
          const prior = compareInventories({
            deviceMode: state.deviceMode,
            before: state.before,
            after: state.after,
            beforeFloor: state.beforeFloor,
            afterFloor: state.afterFloor ?? loaded.floor,
            afterBinding: state.afterBinding ?? currentBinding,
            cleanDeviceFreshRecoveryVerified,
            cleanDeviceRecoveryMethod:
              state.reloadAudit.cleanDeviceRecoveryMethod,
          })
          if (
            !currentSessionAuthorizedForCleanup &&
            !CONTINUITY_DOMAINS.some(
              (domain) => prior.domains[domain].status === 'fail'
            )
          )
            return undefined
          return {
            ...prior,
            keyFloorPreserved:
              prior.keyFloorPreserved && floorEval.keyFloorPreserved,
            protocolFloorPreserved:
              prior.protocolFloorPreserved && floorEval.protocolFloorPreserved,
            postcommitProtocolVerified:
              prior.postcommitProtocolVerified &&
              floorEval.postcommitProtocolVerified,
            postcommitFloorCommitted:
              prior.postcommitFloorCommitted &&
              floorEval.postcommitFloorCommitted,
            serverFloorCompatible:
              prior.serverFloorCompatible && floorEval.serverFloorCompatible,
          }
        }

        if (dedupedPreActionReasons.length > 0) {
          if (
            currentSessionAuthorizedForCleanup &&
            state.pendingProbeHandle !== null
          ) {
            const cleanupSessionContext: ContinuityProbeSessionContext = {
              sessionId: loaded.sessionId,
              attemptId: request.attemptId,
              challenge: request.challenge,
              migrationVersion,
              probeObjectToken: request.probeObjectToken,
            }
            const cleaned = await cleanupOrphanedProbe(
              deps.probePort,
              state.pendingProbeHandle,
              cleanupSessionContext
            )
            if (cleaned === 'cleaned') {
              state.pendingProbeHandle = null
              state.probeRecovery = {
                status: 'fresh_recovery_attempt_required',
                requiresFreshAttempt: true,
                cleanedAt: deps.now(),
              }
              state.probeOutcome = probeOutcomeAfterOrphanCleaned(
                state.probeOutcome
              )
              state.probeBinding = null
            } else {
              state.probeRecovery = {
                status: 'cleanup_pending',
                requiresFreshAttempt: false,
                cleanedAt: null,
              }
              state.probeOutcome = probeOutcomeAfterCleanupFailed(
                state.probeOutcome
              )
              state.probeBinding = null
              dedupedPreActionReasons.push('probe_cleanup_failed')
              if (hasPriorProbeVerificationFailure(state.probeOutcome)) {
                dedupedPreActionReasons.push('probe_failed')
              }
            }
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
          }
          const preservedProbe =
            state.probeRecovery.status !== 'none' ||
            state.pendingProbeHandle !== null ||
            state.probeOutcome?.status === 'fail'
              ? state.probeOutcome
              : null
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: state.beforeFloor,
            afterBinding: currentBinding,
            extraReasons: [...new Set(dedupedPreActionReasons)],
            stage: state.stage,
            existingComparison: priorComparison(),
            probe: preservedProbe,
            probeRecovery: effectiveProbeRecovery(state),
            freshSessionReloadVerified,
            freshKeyReloadVerified,
            plaintextCacheBypassed,
            cachedKeyDetected,
            cleanDeviceFreshRecoveryVerified,
            cleanDeviceRecoveryMethod:
              state.reloadAudit.cleanDeviceRecoveryMethod,
          })
        }

        if (unauthorizedAdvance) {
          const advanceReasons: ContinuityVerdictReason[] = [
            'concurrent_change_pending',
            'unexpected_key_generation_advance',
          ]
          const priorHardProbe =
            state.probeOutcome?.status === 'fail' ? state.probeOutcome : null
          if (
            priorHardProbe &&
            priorHardProbe.cleanup === 'cleanup_failed' &&
            hasPriorProbeVerificationFailure(priorHardProbe)
          ) {
            advanceReasons.push('probe_failed')
          }
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: state.beforeFloor,
            afterBinding: currentBinding,
            extraReasons: [...new Set(advanceReasons)],
            stage: state.stage,
            existingComparison: priorComparison(),
            probe: priorHardProbe,
            probeRecovery: effectiveProbeRecovery(state),
            freshSessionReloadVerified,
            freshKeyReloadVerified,
            plaintextCacheBypassed,
            cachedKeyDetected,
            cleanDeviceFreshRecoveryVerified,
            cleanDeviceRecoveryMethod:
              state.reloadAudit.cleanDeviceRecoveryMethod,
            reconcileOnly: true,
          })
        }

        if (
          state.pendingProbeHandle === null &&
          state.probeRecovery.status === 'none' &&
          (state.stage === 'complete' ||
            invalidateCachedAfter ||
            (completedProbe &&
              CONTINUITY_DOMAINS.every(
                (domain) =>
                  state!.after[domain].status === 'complete' &&
                  !state!.after[domain].truncated
              )))
        ) {
          state.after = emptyPhaseSnapshots()
          state.stage = 'after'
        }

        state.afterBinding = currentBinding
        state.afterFloor = { ...loaded.floor }
        state.updatedAt = deps.now()
        await checkpoints.save(loaded.accountKey, state)

        const extraReasons: ContinuityVerdictReason[] = [
          ...state.latchedFailureReasons,
        ]
        const writeSessionContext: ContinuityProbeSessionContext = {
          sessionId: loaded.sessionId,
          attemptId: request.attemptId,
          challenge: request.challenge,
          migrationVersion,
          probeObjectToken: request.probeObjectToken,
        }

        let orphanCleanupFailed = false
        if (state.pendingProbeHandle) {
          const cleaned = await cleanupOrphanedProbe(
            deps.probePort,
            state.pendingProbeHandle,
            writeSessionContext
          )
          if (cleaned === 'cleaned') {
            state.pendingProbeHandle = null
            state.probeRecovery = {
              status: 'fresh_recovery_attempt_required',
              requiresFreshAttempt: true,
              cleanedAt: deps.now(),
            }
            state.probeOutcome = probeOutcomeAfterOrphanCleaned(
              state.probeOutcome
            )
            state.probeBinding = null
            state.stage = 'probe'
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
          } else {
            orphanCleanupFailed = true
            extraReasons.push('probe_cleanup_failed')
            state.probeRecovery = {
              status: 'cleanup_pending',
              requiresFreshAttempt: false,
              cleanedAt: null,
            }
            state.probeOutcome = probeOutcomeAfterCleanupFailed(
              state.probeOutcome
            )
            if (hasPriorProbeVerificationFailure(state.probeOutcome)) {
              extraReasons.push('probe_failed')
            }
            state.probeBinding = null
            state.stage = 'probe'
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
          }
        } else if (
          state.probeRecovery.status === 'fresh_recovery_attempt_required'
        ) {
          if (state.probeOutcome === null) {
            state.probeOutcome = probeOutcomeAfterOrphanCleaned(null)
            state.probeBinding = null
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
          }
        }

        await capturePhase(state, 'after', loaded, currentBinding)

        const afterComplete = CONTINUITY_DOMAINS.every(
          (domain) =>
            state!.after[domain].status === 'complete' &&
            !state!.after[domain].truncated
        )
        const probeAttemptSpent =
          state.probeRecovery.status === 'fresh_recovery_attempt_required'
        if (
          runProbe &&
          afterComplete &&
          !orphanCleanupFailed &&
          !completedProbe &&
          !probeAttemptSpent
        ) {
          state.probeOutcome = null
          state.probeBinding = null
          state.stage = 'probe'
          state.updatedAt = deps.now()
          await checkpoints.save(loaded.accountKey, state)

          const outcome = await runIsolatedProbeRoundtrip({
            port: deps.probePort,
            accountId: loaded.accountId,
            attemptId: request.attemptId,
            challenge: request.challenge,
            probeObjectToken: request.probeObjectToken,
            migrationVersion,
            writeSessionId: loaded.sessionId,
            writeKey: loaded.accountKey,
            withReadKey: (run) =>
              withFreshSession(
                request,
                migrationVersion,
                'probe',
                async (probeLoaded) => {
                  if (!validateLoadedSession(probeLoaded)) {
                    state!.reloadAudit.anyAfterIdentityDriftDetected = true
                    appendLatchedFailureReasons(state!, [
                      'invalid_session_metadata',
                    ])
                    state!.updatedAt = deps.now()
                    await checkpoints.save(loaded.accountKey, state!)
                    extraReasons.push('invalid_session_metadata')
                    throw new ProbeReadSessionRejectedError()
                  }

                  recordReloadAudit(state!, 'probe', probeLoaded)
                  const probeBinding = bindingFromSession(probeLoaded)
                  const probeRejectReasons: ContinuityVerdictReason[] = []

                  if (probeLoaded.accountId !== request.accountId) {
                    probeRejectReasons.push('account_binding_mismatch')
                  } else if (
                    !sameSessionIdentity(probeBinding, currentBinding) ||
                    probeLoaded.keyEpoch !== probeLoaded.floor.keyEpoch ||
                    probeLoaded.keyGeneration !==
                      probeLoaded.floor.keyGeneration
                  ) {
                    probeRejectReasons.push('key_generation_mismatch')
                  }
                  if (!probeLoaded.sessionAccepted) {
                    probeRejectReasons.push('postcommit_session_unaccepted')
                  }
                  if (
                    probeLoaded.sessionProtocolVersion <
                    REQUIRED_POSTCOMMIT_PROTOCOL_VERSION
                  ) {
                    probeRejectReasons.push('postcommit_protocol_not_v2')
                  }
                  if (
                    probeLoaded.floor.protocolFloor <
                      REQUIRED_POSTCOMMIT_FLOOR ||
                    probeLoaded.floor.committedProtocolFloor <
                      REQUIRED_POSTCOMMIT_FLOOR
                  ) {
                    probeRejectReasons.push('postcommit_floor_not_committed')
                  }
                  if (probeLoaded.floor.serverMode === 'old_only') {
                    probeRejectReasons.push('old_only_server_forbidden')
                  }
                  if (state!.reloadAudit.anyFreshSessionReloadFailed) {
                    probeRejectReasons.push('fresh_session_reload_unverified')
                  }
                  if (state!.reloadAudit.anyFreshKeyReloadFailed) {
                    probeRejectReasons.push('fresh_key_reload_unverified')
                  }
                  if (state!.reloadAudit.anyPlaintextCacheDetected) {
                    probeRejectReasons.push('plaintext_cache_detected')
                  }
                  if (state!.reloadAudit.anyCachedKeyDetected) {
                    probeRejectReasons.push('cached_key_detected')
                  }
                  if (
                    state!.deviceMode === 'clean_device_restore' &&
                    cleanDeviceFreshRecoveryVerifiedOf(state!) !== true
                  ) {
                    probeRejectReasons.push('clean_device_recovery_unverified')
                  }

                  if (probeRejectReasons.length > 0) {
                    state!.reloadAudit.anyAfterIdentityDriftDetected = true
                    appendLatchedFailureReasons(state!, probeRejectReasons)
                  }
                  state!.updatedAt = deps.now()
                  await checkpoints.save(loaded.accountKey, state!)

                  if (probeRejectReasons.length > 0) {
                    for (const reason of probeRejectReasons) {
                      extraReasons.push(reason)
                    }
                    throw new ProbeReadSessionRejectedError()
                  }

                  return run(probeLoaded.accountKey, probeLoaded.sessionId)
                }
              ),
            randomBytes: deps.randomBytes,
            now: deps.now,
            onProbeCreated: async (handle) => {
              state!.pendingProbeHandle = handle
              state!.probeRecovery = {
                status: 'cleanup_pending',
                requiresFreshAttempt: false,
                cleanedAt: null,
              }
              state!.updatedAt = deps.now()
              await checkpoints.save(loaded.accountKey, state!)
            },
            onProbeFailureObserved: async (_handle, failedOutcome) => {
              state!.probeOutcome = failedOutcome
              state!.probeBinding = null
              state!.updatedAt = deps.now()
              await checkpoints.save(loaded.accountKey, state!)
            },
            onProbeCleaned: async (_handle, cleanedOutcome) => {
              state!.pendingProbeHandle = null
              state!.probeRecovery = {
                status: 'fresh_recovery_attempt_required',
                requiresFreshAttempt: true,
                cleanedAt: deps.now(),
              }
              state!.probeOutcome =
                cleanedOutcome.status === 'fail'
                  ? cleanedOutcome
                  : {
                      status: 'incomplete',
                      cleanup: 'cleaned',
                      objectGeneration: cleanedOutcome.objectGeneration,
                      checksumMatched: cleanedOutcome.checksumMatched,
                      cleanupConfirmed: true,
                      reason: 'recovery_attempt_required',
                    }
              state!.updatedAt = deps.now()
              await checkpoints.save(loaded.accountKey, state!)
            },
          })

          state.probeOutcome = outcome
          if (outcome.status === 'pass') {
            state.probeBinding = currentBinding
            state.probeRecovery = defaultProbeRecovery()
          } else if (outcome.cleanup === 'cleanup_failed') {
            state.probeBinding = null
            state.probeRecovery = {
              status: 'cleanup_pending',
              requiresFreshAttempt: false,
              cleanedAt: null,
            }
            if (hasPriorProbeVerificationFailure(outcome)) {
              extraReasons.push('probe_failed')
            }
          } else {
            state.probeBinding = null
            if (
              state.probeRecovery.status !== 'fresh_recovery_attempt_required'
            ) {
              state.probeRecovery = {
                status: 'fresh_recovery_attempt_required',
                requiresFreshAttempt: true,
                cleanedAt: deps.now(),
              }
            }
          }
        }

        const finalCleanRecovery = cleanDeviceFreshRecoveryVerifiedOf(state)

        const comparison = compareInventories({
          deviceMode: state.deviceMode,
          before: state.before,
          after: state.after,
          beforeFloor: state.beforeFloor,
          afterFloor: state.afterFloor,
          afterBinding: state.afterBinding,
          cleanDeviceFreshRecoveryVerified: finalCleanRecovery,
          cleanDeviceRecoveryMethod:
            state.reloadAudit.cleanDeviceRecoveryMethod,
        })

        if (state.reloadAudit.anyPostcommitSessionUnaccepted) {
          extraReasons.push('postcommit_session_unaccepted')
        }

        const verdict = buildContinuityVerdict({
          attemptId: request.attemptId,
          challenge: request.challenge,
          migrationVersion,
          deviceMode: state.deviceMode,
          completedAt: deps.now(),
          keyEpoch: currentBinding.keyEpoch,
          keyGeneration: currentBinding.keyGeneration,
          comparison,
          probe: !runProbe && completedProbe ? null : state.probeOutcome,
          recovery: state.after.recovery.credentialChecks,
          cleanDeviceFreshRecoveryVerified: finalCleanRecovery,
          cleanDeviceRecoveryMethod:
            state.reloadAudit.cleanDeviceRecoveryMethod,
          freshSessionReloadVerified:
            state.reloadAudit.afterReloadCount > 0 &&
            !state.reloadAudit.anyFreshSessionReloadFailed,
          freshKeyReloadVerified:
            state.reloadAudit.afterReloadCount > 0 &&
            !state.reloadAudit.anyFreshKeyReloadFailed,
          plaintextCacheBypassed: !state.reloadAudit.anyPlaintextCacheDetected,
          cachedKeyDetected: state.reloadAudit.anyCachedKeyDetected,
          extraReasons,
        })

        state.stage =
          state.pendingProbeHandle !== null
            ? 'probe'
            : verdict.verdict === 'incomplete'
              ? state.stage
              : 'complete'
        state.updatedAt = deps.now()
        await checkpoints.save(loaded.accountKey, state)

        return {
          verdict,
          localComparison: comparison,
          stage: state.stage,
          probeRecovery: effectiveProbeRecovery(state),
        }
      })
    )
  }

  async function resume(
    request: ContinuityResumeRequest,
    options: { runProbe?: boolean } = {}
  ): Promise<ContinuityResumeResult> {
    validateRequest(request)
    if (request.authoritativePhase === 'precommit') {
      const before = await captureBefore(request)
      return { phase: 'precommit', before }
    }
    const after = await verifyAfter(request, options)
    return { phase: 'postcommit', after }
  }

  async function clearCheckpoint(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ): Promise<void> {
    return withAttemptLock(binding.accountId, binding.attemptId, async () => {
      await checkpoints.clear(binding)
      await deps.checkpointStore.remove(rejectionKey(binding))
    })
  }

  return {
    captureBefore,
    verifyAfter,
    resume,
    clearCheckpoint,
  }
}

export type ContinuityRunner = ReturnType<typeof createContinuityRunner>
