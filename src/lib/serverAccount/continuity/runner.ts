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
  isValidAttemptId,
  isValidChallenge,
  isValidProbeObjectToken,
  localKeyIdentityDigest,
  localValueDigest,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import {
  cleanupOrphanedProbe,
  isUpgradeRequiredError,
  ProbeReadSessionRejectedError,
  runIsolatedProbeRoundtrip,
} from '@/lib/serverAccount/continuity/probe'
import {
  CONTINUITY_DOMAINS,
  CONTINUITY_MIGRATION_VERSION,
  type CheckpointStore,
  type ContinuityAttemptBinding,
  type ContinuityAuthoritativePhase,
  type ContinuityBaselineHandoffMetadata,
  type ContinuityCheckpointState,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityDomainAdapter,
  type ContinuityHandoffLineageEntry,
  type ContinuityInventoryItem,
  type ContinuityPhase,
  type ContinuityProbeOutcome,
  type ContinuityProbePort,
  type ContinuityProbeRecoveryState,
  type ContinuityProbeSessionContext,
  type ContinuityRecoveryAuthorityDenialCode,
  type ContinuityRecoveryHandoffAuthorityPort,
  type ContinuityRecoveryHandoffAuthorityRequest,
  type ContinuityRecoveryHandoffAuthorization,
  type ContinuityRecoveryMethod,
  type ContinuitySessionKeyLoader,
  type ContinuityVerdictReason,
  type DomainInventorySnapshot,
  type ExportedContinuityVerdict,
  type LoadedContinuitySession,
  MAX_HANDOFF_LINEAGE_DEPTH,
  type PermissionSummary,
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
  recoveryHandoffAuthority?: ContinuityRecoveryHandoffAuthorityPort
  randomBytes: (length: number) => Uint8Array
  now: () => number
  maxPagesPerDomain?: number
}

export type ContinuityRecoveryBaselineHandoffRequest = {
  accountId: string
  migrationVersion?: typeof CONTINUITY_MIGRATION_VERSION
  source: ContinuityAttemptBinding
  destination: ContinuityAttemptBinding & {
    deviceMode: ContinuityDeviceMode
  }
  targetKeyEpoch: number
  targetKeyGeneration: number
}

export type ContinuityRecoveryBaselineHandoffBlockCode =
  | 'invalid_binding'
  | 'non_distinct_attempt'
  | 'handoff_lineage_exceeded'
  | 'authority_unavailable'
  | 'invalid_session'
  | 'clean_device_disallowed'
  | 'source_baseline_missing'
  | 'source_baseline_invalid'
  | 'source_identity_or_floor_failure'
  | 'session_reused'
  | 'destination_conflict'
  | 'authority_denied'

export type ContinuityRecoveryBaselineHandoffResult =
  | {
      ok: true
      deduplicated: boolean
      accountId: string
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      sourceAttemptId: string
      originAttemptId: string
      destinationAttemptId: string
      deviceMode: ContinuityDeviceMode
      targetKeyEpoch: number
      targetKeyGeneration: number
      stickyIncidentPresent: boolean
      stickyIncidentCount: number
      preExistingUnreadableTotal: number
      preExistingUnreadableByDomain: Record<ContinuityDomain, number>
      stage: ContinuityCheckpointState['stage']
    }
  | {
      ok: false
      code: ContinuityRecoveryBaselineHandoffBlockCode
      authorityCode?: ContinuityRecoveryAuthorityDenialCode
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
const SUPPORTED_DEVICE_MODES = new Set<ContinuityDeviceMode>([
  'clean_device_restore',
  'returning_device',
])
const SUPPORTED_ROLLOUT_STATUSES = new Set(['active', 'paused'])
const ALLOWED_AUTHORITY_DENIAL_CODES =
  new Set<ContinuityRecoveryAuthorityDenialCode>([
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
const IDENTITY_OR_FLOOR_FAILURE_REASONS = new Set<ContinuityVerdictReason>([
  'account_binding_mismatch',
  'key_generation_mismatch',
  'checkpoint_binding_mismatch',
  'epoch_floor_reduced',
  'protocol_floor_reduced',
  'old_only_server_forbidden',
  'postcommit_session_unaccepted',
  'postcommit_protocol_not_v2',
  'postcommit_floor_not_committed',
  'invalid_session_metadata',
  'baseline_tampered',
])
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

function clonePermissionSummary(summary: PermissionSummary): PermissionSummary {
  return {
    ownerId: summary.ownerId,
    selfMemberId: summary.selfMemberId,
    selfRole: summary.selfRole,
    selfScopes: summary.selfScopes ? [...summary.selfScopes] : null,
    memberIds: [...summary.memberIds],
    memberEntries: [...summary.memberEntries],
    pendingInviteIds: [...summary.pendingInviteIds],
    inviteEntries: [...summary.inviteEntries],
    removedMemberIds: [...summary.removedMemberIds],
    holderScopes: [...summary.holderScopes],
    activeLinkIds: [...summary.activeLinkIds],
    linkEntries: [...summary.linkEntries],
    pendingTransfer: summary.pendingTransfer,
    epoch: summary.epoch,
    rekeyNeeded: summary.rekeyNeeded,
  }
}

function cloneInventoryItemDeep(
  item: ContinuityInventoryItem
): ContinuityInventoryItem {
  return {
    ...item,
    ...(item.permissionSummary && {
      permissionSummary: clonePermissionSummary(item.permissionSummary),
    }),
  }
}

function cloneDomainSnapshotDeep(
  snapshot: DomainInventorySnapshot
): DomainInventorySnapshot {
  return {
    ...snapshot,
    items: snapshot.items.map(cloneInventoryItemDeep),
    ...(snapshot.credentialChecks && {
      credentialChecks: {
        ...snapshot.credentialChecks,
        serverCapabilities: snapshot.credentialChecks.serverCapabilities
          ? [...snapshot.credentialChecks.serverCapabilities]
          : null,
      },
    }),
  }
}

function clonePhaseSnapshotsDeep(
  snapshots: Record<ContinuityDomain, DomainInventorySnapshot>
): Record<ContinuityDomain, DomainInventorySnapshot> {
  return Object.fromEntries(
    CONTINUITY_DOMAINS.map((domain) => [
      domain,
      cloneDomainSnapshotDeep(snapshots[domain]),
    ])
  ) as Record<ContinuityDomain, DomainInventorySnapshot>
}

function baselineParityDigest(
  state: Pick<
    ContinuityCheckpointState,
    'before' | 'beforeBinding' | 'beforeFloor'
  >
): string {
  return localValueDigest('continuity:handoff-baseline-parity', {
    before: state.before,
    beforeBinding: state.beforeBinding,
    beforeFloor: state.beforeFloor,
  })
}

function hasIdentityOrFloorFailure(state: ContinuityCheckpointState): boolean {
  if (
    state.latchedFailureReasons.some((reason) =>
      IDENTITY_OR_FLOOR_FAILURE_REASONS.has(reason)
    )
  ) {
    return true
  }
  if (
    state.reloadAudit.anyAfterIdentityDriftDetected ||
    state.reloadAudit.anyPostcommitSessionUnaccepted
  ) {
    return true
  }
  if (
    state.beforeBinding !== null &&
    state.beforeFloor !== null &&
    state.afterBinding !== null
  ) {
    if (state.afterBinding.accountId !== state.beforeBinding.accountId) {
      return true
    }
    const floorCheck = evaluateFloorPreservation(
      state.beforeFloor,
      state.afterFloor ?? state.afterBinding.floor,
      state.afterBinding
    )
    if (floorCheck.reasons.length > 0) {
      return true
    }
    if (
      state.afterBinding.keyEpoch === state.beforeBinding.keyEpoch &&
      state.afterBinding.keyGeneration === state.beforeBinding.keyGeneration &&
      state.afterBinding.keyIdentityDigest !==
        state.beforeBinding.keyIdentityDigest
    ) {
      return true
    }
  }
  if (state.beforeFloor !== null && state.afterFloor !== null) {
    if (
      state.afterFloor.keyEpoch < state.beforeFloor.keyEpoch ||
      state.afterFloor.keyGeneration < state.beforeFloor.keyGeneration ||
      state.afterFloor.protocolFloor < state.beforeFloor.protocolFloor ||
      state.afterFloor.committedProtocolFloor <
        state.beforeFloor.committedProtocolFloor ||
      state.afterFloor.serverMode === 'old_only'
    ) {
      return true
    }
  }
  const recoveryChecks = state.after.recovery.credentialChecks
  if (recoveryChecks !== undefined) {
    if (
      recoveryChecks.protocolFloor !== null &&
      recoveryChecks.protocolFloor !== undefined
    ) {
      if (
        (recoveryChecks.protocolFloor !== 1 &&
          recoveryChecks.protocolFloor !== 2) ||
        recoveryChecks.protocolFloor < REQUIRED_POSTCOMMIT_FLOOR ||
        (state.afterFloor !== null &&
          recoveryChecks.protocolFloor !== state.afterFloor.protocolFloor) ||
        (state.beforeFloor !== null &&
          recoveryChecks.protocolFloor < state.beforeFloor.protocolFloor)
      ) {
        return true
      }
    }
    if (
      recoveryChecks.serverCapabilities !== null &&
      recoveryChecks.serverCapabilities !== undefined
    ) {
      const caps = recoveryChecks.serverCapabilities
      if (
        caps.length === 0 ||
        caps.includes('old_only') ||
        !caps.includes('pq_dual_v2')
      ) {
        return true
      }
    }
    if (
      recoveryChecks.keyEpoch !== null &&
      recoveryChecks.keyEpoch !== undefined
    ) {
      if (
        !isSafeNonNegativeInt(recoveryChecks.keyEpoch) ||
        (state.beforeFloor !== null &&
          recoveryChecks.keyEpoch < state.beforeFloor.keyEpoch) ||
        (state.afterBinding !== null &&
          recoveryChecks.keyEpoch !== state.afterBinding.keyEpoch)
      ) {
        return true
      }
    }
  }
  return false
}

function sameLineageEntries(
  a: readonly ContinuityHandoffLineageEntry[],
  b: readonly ContinuityHandoffLineageEntry[]
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].attemptId !== b[i].attemptId ||
      a[i].challenge !== b[i].challenge ||
      a[i].probeObjectToken !== b[i].probeObjectToken
    ) {
      return false
    }
  }
  return true
}

function isPristineHandedOffDestination(
  state: ContinuityCheckpointState,
  expected: {
    source: ContinuityAttemptBinding
    sourceBeforeBaselineSeal: string
    originAttemptId: string
    originBeforeBaselineSeal: string
    lineage: readonly ContinuityHandoffLineageEntry[]
    deviceMode: ContinuityDeviceMode
    targetKeyEpoch: number
    targetKeyGeneration: number
    parityDigest: string
  }
): boolean {
  const handoff = state.baselineHandoff
  if (!handoff) return false
  if (
    handoff.sourceAttemptId !== expected.source.attemptId ||
    handoff.sourceChallenge !== expected.source.challenge ||
    handoff.sourceProbeObjectToken !== expected.source.probeObjectToken ||
    handoff.sourceBeforeBaselineSeal !== expected.sourceBeforeBaselineSeal ||
    handoff.originAttemptId !== expected.originAttemptId ||
    handoff.originBeforeBaselineSeal !== expected.originBeforeBaselineSeal ||
    !sameLineageEntries(handoff.lineage, expected.lineage) ||
    handoff.targetKeyEpoch !== expected.targetKeyEpoch ||
    handoff.targetKeyGeneration !== expected.targetKeyGeneration
  ) {
    return false
  }
  if (
    state.deviceMode !== expected.deviceMode ||
    !state.beforeCommitted ||
    state.beforeBaselineSeal !== computeBeforeBaselineSeal(state) ||
    baselineParityDigest(state) !== expected.parityDigest
  ) {
    return false
  }
  if (
    state.stage !== 'after' ||
    state.afterBinding !== null ||
    state.afterFloor !== null ||
    state.pendingProbeHandle !== null ||
    state.probeBinding !== null ||
    state.probeOutcome !== null ||
    state.probeRecovery.status !== 'none' ||
    state.probeRecovery.requiresFreshAttempt ||
    state.probeRecovery.cleanedAt !== null ||
    state.latchedFailureReasons.length > 0
  ) {
    return false
  }
  const audit = state.reloadAudit
  if (
    audit.afterReloadCount !== 0 ||
    audit.probeReloadCount !== 0 ||
    audit.afterSessionId !== null ||
    audit.anyFreshSessionReloadFailed ||
    audit.anyFreshKeyReloadFailed ||
    audit.anyPlaintextCacheDetected ||
    audit.anyCachedKeyDetected ||
    audit.anyPostcommitSessionUnaccepted ||
    audit.anyAfterIdentityDriftDetected ||
    audit.cleanDeviceFreshRecoveryProven ||
    audit.cleanDeviceRecoveryMethod !== null ||
    audit.anyCleanDeviceKeyProvenanceInvalid
  ) {
    return false
  }
  return CONTINUITY_DOMAINS.every((domain) => {
    const snap = state.after[domain]
    return (
      snap.status === 'pending' &&
      snap.cursor === null &&
      !snap.truncated &&
      snap.items.length === 0 &&
      snap.completedAt === null &&
      snap.errorCode === null &&
      snap.credentialChecks === undefined
    )
  })
}

function snapshotRunRequest(raw: ContinuityRunRequest): ContinuityRunRequest {
  return {
    accountId: raw.accountId,
    attemptId: raw.attemptId,
    challenge: raw.challenge,
    probeObjectToken: raw.probeObjectToken,
    migrationVersion: raw.migrationVersion,
    deviceMode: raw.deviceMode,
    expectedKeyEpoch: raw.expectedKeyEpoch,
    expectedKeyGeneration: raw.expectedKeyGeneration,
  }
}

function snapshotResumeRequest(
  raw: ContinuityResumeRequest
): ContinuityResumeRequest {
  return {
    ...snapshotRunRequest(raw),
    authoritativePhase: raw.authoritativePhase,
  }
}

function cloneAuthorityRequest(
  req: ContinuityRecoveryHandoffAuthorityRequest
): ContinuityRecoveryHandoffAuthorityRequest {
  return {
    accountId: req.accountId,
    migrationVersion: req.migrationVersion,
    sessionId: req.sessionId,
    source: {
      attemptId: req.source.attemptId,
      challenge: req.source.challenge,
      probeObjectToken: req.source.probeObjectToken,
    },
    destination: {
      attemptId: req.destination.attemptId,
      challenge: req.destination.challenge,
      probeObjectToken: req.destination.probeObjectToken,
    },
    deviceMode: req.deviceMode,
    targetKeyEpoch: req.targetKeyEpoch,
    targetKeyGeneration: req.targetKeyGeneration,
  }
}

function latchHandoffStickyState(
  handoff: ContinuityBaselineHandoffMetadata,
  observed: {
    stickyIncidentPresent: boolean
    stickyIncidentCount: number
  }
): boolean {
  const nextPresent = Boolean(
    handoff.stickyIncidentPresent || observed.stickyIncidentPresent
  )
  const nextCount = Math.max(
    handoff.stickyIncidentCount,
    observed.stickyIncidentCount
  )
  if (
    nextPresent === handoff.stickyIncidentPresent &&
    nextCount === handoff.stickyIncidentCount
  ) {
    return false
  }
  handoff.stickyIncidentPresent = nextPresent
  handoff.stickyIncidentCount = nextCount
  return true
}

function validateRecoveryAuthorityResponse(
  authorization: unknown,
  expected: ContinuityRecoveryHandoffAuthorityRequest,
  now: number,
  stickyFloor: {
    present: boolean
    minCount: number
  }
):
  | {
      ok: true
      authorization: Extract<
        ContinuityRecoveryHandoffAuthorization,
        { authorized: true }
      >
    }
  | { ok: false; authorityCode: ContinuityRecoveryAuthorityDenialCode } {
  if (
    typeof authorization !== 'object' ||
    authorization === null ||
    Array.isArray(authorization)
  ) {
    return { ok: false, authorityCode: 'authority_error' }
  }
  const record =
    authorization as Partial<ContinuityRecoveryHandoffAuthorization>
  if (record.authorized !== true) {
    const denied = record as { code?: unknown }
    const authorityCode: ContinuityRecoveryAuthorityDenialCode =
      typeof denied.code === 'string' &&
      ALLOWED_AUTHORITY_DENIAL_CODES.has(
        denied.code as ContinuityRecoveryAuthorityDenialCode
      )
        ? (denied.code as ContinuityRecoveryAuthorityDenialCode)
        : 'not_authorized'
    return {
      ok: false,
      authorityCode,
    }
  }
  const approved = record as Partial<
    Extract<ContinuityRecoveryHandoffAuthorization, { authorized: true }>
  >
  if (
    approved.accountId !== expected.accountId ||
    approved.migrationVersion !== expected.migrationVersion ||
    approved.sessionId !== expected.sessionId ||
    approved.deviceMode !== expected.deviceMode ||
    approved.targetKeyEpoch !== expected.targetKeyEpoch ||
    approved.targetKeyGeneration !== expected.targetKeyGeneration
  ) {
    return { ok: false, authorityCode: 'binding_mismatch' }
  }
  if (
    typeof approved.source !== 'object' ||
    approved.source === null ||
    approved.source.attemptId !== expected.source.attemptId ||
    approved.source.challenge !== expected.source.challenge ||
    approved.source.probeObjectToken !== expected.source.probeObjectToken ||
    typeof approved.destination !== 'object' ||
    approved.destination === null ||
    approved.destination.attemptId !== expected.destination.attemptId ||
    approved.destination.challenge !== expected.destination.challenge ||
    approved.destination.probeObjectToken !==
      expected.destination.probeObjectToken
  ) {
    return { ok: false, authorityCode: 'binding_mismatch' }
  }
  if (
    approved.source.attemptId === approved.destination.attemptId ||
    approved.source.challenge === approved.destination.challenge ||
    approved.source.probeObjectToken === approved.destination.probeObjectToken
  ) {
    return { ok: false, authorityCode: 'binding_mismatch' }
  }
  if (approved.isRecovery !== true) {
    return { ok: false, authorityCode: 'not_recovery_attempt' }
  }
  if (approved.isCurrentAttempt !== true) {
    return { ok: false, authorityCode: 'stale_attempt' }
  }
  if (
    approved.attemptStatus !== 'started' &&
    approved.attemptStatus !== 'verifying'
  ) {
    return { ok: false, authorityCode: 'attempt_terminal' }
  }
  if (
    !isSafeNonNegativeInt(approved.deadlineAt) ||
    approved.deadlineAt <= now
  ) {
    return { ok: false, authorityCode: 'attempt_expired' }
  }
  if (
    typeof approved.rolloutStatus !== 'string' ||
    !SUPPORTED_ROLLOUT_STATUSES.has(approved.rolloutStatus) ||
    approved.verificationAndRecoveryOpen !== true
  ) {
    return { ok: false, authorityCode: 'not_authorized' }
  }
  if (
    typeof approved.stickyIncidentPresent !== 'boolean' ||
    !isSafeNonNegativeInt(approved.stickyIncidentCount) ||
    (approved.stickyIncidentPresent
      ? approved.stickyIncidentCount <= 0
      : approved.stickyIncidentCount !== 0) ||
    approved.unremediatedIncidentBlocking !== false
  ) {
    return { ok: false, authorityCode: 'sticky_incident_blocked' }
  }
  if (
    (stickyFloor.present && !approved.stickyIncidentPresent) ||
    approved.stickyIncidentCount < stickyFloor.minCount
  ) {
    return { ok: false, authorityCode: 'sticky_incident_blocked' }
  }
  return {
    ok: true,
    authorization: approved as Extract<
      ContinuityRecoveryHandoffAuthorization,
      { authorized: true }
    >,
  }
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
  const accountStickyLocks = new Map<string, Promise<void>>()
  let reloadSequence = 0

  async function withAccountStickyLock<T>(
    accountId: string,
    run: () => Promise<T>
  ): Promise<T> {
    const previous = accountStickyLocks.get(accountId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    accountStickyLocks.set(accountId, tail)
    await previous
    try {
      return await run()
    } finally {
      release()
      if (accountStickyLocks.get(accountId) === tail) {
        accountStickyLocks.delete(accountId)
      }
    }
  }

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

  async function withAttemptLocks<T>(
    accountId: string,
    attemptIds: readonly string[],
    run: () => Promise<T>
  ): Promise<T> {
    const uniqueSortedIds = [...new Set(attemptIds)].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    )
    const acquire = (index: number): Promise<T> => {
      if (index >= uniqueSortedIds.length) return run()
      return withAttemptLock(accountId, uniqueSortedIds[index], () =>
        acquire(index + 1)
      )
    }
    return acquire(0)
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
    request: Pick<
      ContinuityRunRequest,
      'accountId' | 'attemptId' | 'challenge'
    >,
    migrationVersion: typeof CONTINUITY_MIGRATION_VERSION,
    phase: ContinuityPhase | 'probe' | 'resume' | 'handoff',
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

  function pendingCleanupKey(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ) {
    return (
      checkpointStorageKey(binding.accountId, binding.attemptId) +
      ':cleanup-pending'
    )
  }

  function spentProbeKey(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ) {
    return (
      checkpointStorageKey(binding.accountId, binding.attemptId) +
      ':probe-spent'
    )
  }

  function supersededKey(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ) {
    return (
      checkpointStorageKey(binding.accountId, binding.attemptId) + ':superseded'
    )
  }

  function clearedKey(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ) {
    return (
      checkpointStorageKey(binding.accountId, binding.attemptId) + ':cleared'
    )
  }

  function accountStickyKey(accountId: string) {
    return `continuity:${accountId}:sticky`
  }

  async function readBindingDigests(key: string): Promise<string[]> {
    const raw = await deps.checkpointStore.read(key)
    if (!raw) return []
    return raw.split(' ').filter((entry) => entry.length > 0)
  }

  async function appendBindingDigest(
    key: string,
    digest: string
  ): Promise<void> {
    const existing = await readBindingDigests(key)
    if (!existing.includes(digest)) {
      await deps.checkpointStore.write(key, [...existing, digest].join(' '))
    }
  }

  async function setPendingCleanupMarker(
    binding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>,
    pending: boolean
  ): Promise<void> {
    const key = pendingCleanupKey(binding)
    if (pending) {
      await deps.checkpointStore.write(key, '1')
    } else {
      await deps.checkpointStore.remove(key)
    }
  }

  async function readAccountStickyFloor(
    accountId: string
  ): Promise<{ ok: true; present: boolean; minCount: number } | { ok: false }> {
    const raw = await deps.checkpointStore.read(accountStickyKey(accountId))
    if (raw === null) {
      return { ok: true, present: false, minCount: 0 }
    }
    try {
      const parsed = JSON.parse(raw) as {
        present?: unknown
        count?: unknown
      }
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        typeof parsed.present !== 'boolean' ||
        !isSafeNonNegativeInt(parsed.count) ||
        (parsed.present ? parsed.count <= 0 : parsed.count !== 0)
      ) {
        return { ok: false }
      }
      return { ok: true, present: parsed.present, minCount: parsed.count }
    } catch {
      return { ok: false }
    }
  }

  async function writeAccountStickyFloor(
    accountId: string,
    present: boolean,
    count: number
  ): Promise<void> {
    if (!present && count === 0) return
    await withAccountStickyLock(accountId, async () => {
      const current = await readAccountStickyFloor(accountId)
      if (!current.ok) return
      const nextCount = Math.max(current.minCount, count)
      const nextPresent = Boolean(current.present || present || nextCount > 0)
      if (nextPresent === current.present && nextCount === current.minCount) {
        return
      }
      await deps.checkpointStore.write(
        accountStickyKey(accountId),
        JSON.stringify({ present: nextPresent, count: nextCount })
      )
    })
  }

  async function checkLiveHandoffAuthority(
    state: ContinuityCheckpointState,
    request: ContinuityRunRequest,
    migrationVersion: typeof CONTINUITY_MIGRATION_VERSION,
    sessionId: string
  ): Promise<
    { ok: true; deadlineAt: number; stickyUpdated: boolean } | { ok: false }
  > {
    if (!deps.recoveryHandoffAuthority || !state.baselineHandoff) {
      return { ok: false }
    }
    const handoff = state.baselineHandoff
    const accountSticky = await readAccountStickyFloor(request.accountId)
    if (!accountSticky.ok) {
      return { ok: false }
    }
    const minCount = Math.max(
      handoff.stickyIncidentCount,
      accountSticky.minCount
    )
    const present = Boolean(
      handoff.stickyIncidentPresent || accountSticky.present || minCount > 0
    )
    const expectedAuthorityRequest: ContinuityRecoveryHandoffAuthorityRequest =
      {
        accountId: request.accountId,
        migrationVersion,
        sessionId,
        source: {
          attemptId: handoff.sourceAttemptId,
          challenge: handoff.sourceChallenge,
          probeObjectToken: handoff.sourceProbeObjectToken,
        },
        destination: {
          attemptId: request.attemptId,
          challenge: request.challenge,
          probeObjectToken: request.probeObjectToken,
        },
        deviceMode: state.deviceMode,
        targetKeyEpoch: handoff.targetKeyEpoch,
        targetKeyGeneration: handoff.targetKeyGeneration,
      }
    let authorization: ContinuityRecoveryHandoffAuthorization
    try {
      authorization =
        await deps.recoveryHandoffAuthority.authorizeRecoveryBaselineHandoff(
          cloneAuthorityRequest(expectedAuthorityRequest)
        )
    } catch (error) {
      if (isUpgradeRequiredError(error)) throw error
      return { ok: false }
    }
    const validated = validateRecoveryAuthorityResponse(
      authorization,
      expectedAuthorityRequest,
      deps.now(),
      {
        present,
        minCount,
      }
    )
    if (!validated.ok) {
      return { ok: false }
    }
    const nextCount = Math.max(
      minCount,
      validated.authorization.stickyIncidentCount
    )
    const nextPresent = Boolean(
      present || validated.authorization.stickyIncidentPresent || nextCount > 0
    )
    const stickyUpdated = latchHandoffStickyState(handoff, {
      stickyIncidentPresent: nextPresent,
      stickyIncidentCount: nextCount,
    })
    if (
      nextPresent &&
      (!accountSticky.present || nextCount > accountSticky.minCount)
    ) {
      await writeAccountStickyFloor(request.accountId, nextPresent, nextCount)
    }
    return {
      ok: true,
      deadlineAt: validated.authorization.deadlineAt,
      stickyUpdated,
    }
  }

  async function captureBefore(
    rawRequest: ContinuityRunRequest
  ): Promise<ContinuityBeforeResult> {
    const request = snapshotRunRequest(rawRequest)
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
        const beforeRejectBinding = localValueDigest('continuity:rejected', [
          migrationVersion,
          request.challenge,
          request.probeObjectToken,
        ])
        const beforeSpentBinding = localValueDigest('continuity:probe-spent', [
          migrationVersion,
          request.challenge,
          request.probeObjectToken,
        ])
        const beforeSupersededBinding = localValueDigest(
          'continuity:superseded',
          [migrationVersion, request.challenge, request.probeObjectToken]
        )
        const [
          beforeCleared,
          beforePendingCleanup,
          beforeRejected,
          beforeSpent,
          beforeSuperseded,
        ] = await Promise.all([
          deps.checkpointStore.read(clearedKey(request)),
          deps.checkpointStore.read(pendingCleanupKey(request)),
          readBindingDigests(rejectionKey(request)),
          readBindingDigests(spentProbeKey(request)),
          readBindingDigests(supersededKey(request)),
        ])
        if (beforeCleared !== null) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Attempt checkpoint was already cleared'
          )
        }
        if (beforePendingCleanup !== null) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Attempt has pending probe cleanup'
          )
        }
        if (beforeRejected.includes(beforeRejectBinding)) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Attempt binding was rejected'
          )
        }

        const existing = await checkpoints.load(loaded.accountKey, {
          accountId: request.accountId,
          attemptId: request.attemptId,
          challenge: request.challenge,
          probeObjectToken: request.probeObjectToken,
          migrationVersion,
        })

        if (existing) {
          if (existing.baselineHandoff !== null) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Recovery handoff checkpoint cannot recapture before baseline'
            )
          }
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
              existing.beforeFloor.committedProtocolFloor >=
                REQUIRED_POSTCOMMIT_FLOOR ||
              existing.beforeBinding.floor.committedProtocolFloor >=
                REQUIRED_POSTCOMMIT_FLOOR ||
              existing.beforeBinding.sessionProtocolVersion >=
                REQUIRED_POSTCOMMIT_PROTOCOL_VERSION ||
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
            beforeSpent.includes(beforeSpentBinding) ||
            beforeSuperseded.includes(beforeSupersededBinding)
          ) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Attempt already has postcommit or handoff tombstones'
            )
          }
          if (
            loaded.floor.committedProtocolFloor >= REQUIRED_POSTCOMMIT_FLOOR ||
            loaded.sessionProtocolVersion >=
              REQUIRED_POSTCOMMIT_PROTOCOL_VERSION
          ) {
            throw new ContinuityCheckpointError(
              'binding_mismatch',
              'Cannot capture precommit baseline from committed v2 session'
            )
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

        if (
          beforeSpent.includes(beforeSpentBinding) ||
          beforeSuperseded.includes(beforeSupersededBinding)
        ) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Attempt already has postcommit or handoff tombstones'
          )
        }

        if (
          loaded.floor.committedProtocolFloor >= REQUIRED_POSTCOMMIT_FLOOR ||
          loaded.sessionProtocolVersion >= REQUIRED_POSTCOMMIT_PROTOCOL_VERSION
        ) {
          throw new ContinuityCheckpointError(
            'binding_mismatch',
            'Cannot capture precommit baseline from committed v2 session'
          )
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
    rawRequest: ContinuityRunRequest,
    rawOptions: { runProbe?: boolean } = {}
  ): Promise<ContinuityVerificationResult> {
    const request = snapshotRunRequest(rawRequest)
    const migrationVersion = validateRequest(request)
    const runProbe = rawOptions.runProbe ?? true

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

        const selfCleared = await deps.checkpointStore.read(clearedKey(request))

        if (!state) {
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: null,
            afterBinding: currentBinding,
            extraReasons:
              selfCleared !== null
                ? ['invalid_attempt_binding']
                : ['missing_before_baseline'],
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

        if (state.pendingProbeHandle !== null) {
          await setPendingCleanupMarker(request, true)
        } else if (
          (await deps.checkpointStore.read(pendingCleanupKey(request))) !== null
        ) {
          await setPendingCleanupMarker(request, false)
        }

        const currentSessionPreActionReasons: ContinuityVerdictReason[] = []
        let invalidateCachedAfter = false
        let handoffAuthDeadlineAt: number | null = null

        if (selfCleared !== null) {
          currentSessionPreActionReasons.push('invalid_attempt_binding')
        }

        const selfSupersededBinding = localValueDigest(
          'continuity:superseded',
          [migrationVersion, request.challenge, request.probeObjectToken]
        )
        const selfSuperseded = await readBindingDigests(supersededKey(request))
        if (selfSuperseded.includes(selfSupersededBinding)) {
          currentSessionPreActionReasons.push('invalid_attempt_binding')
        }

        const selfSpentBinding = localValueDigest('continuity:probe-spent', [
          migrationVersion,
          request.challenge,
          request.probeObjectToken,
        ])
        const selfSpentMarkers = await readBindingDigests(
          spentProbeKey(request)
        )
        const persistedProbeSpent = selfSpentMarkers.includes(selfSpentBinding)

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

        if (state.baselineHandoff !== null) {
          const handoff = state.baselineHandoff
          if (
            handoff.sourceAttemptId === request.attemptId ||
            handoff.originAttemptId === request.attemptId ||
            handoff.sourceChallenge === request.challenge ||
            handoff.sourceProbeObjectToken === request.probeObjectToken
          ) {
            currentSessionPreActionReasons.push('checkpoint_binding_mismatch')
          }
          if (
            loaded.keyEpoch !== handoff.targetKeyEpoch ||
            loaded.keyGeneration !== handoff.targetKeyGeneration ||
            (request.expectedKeyEpoch !== undefined &&
              request.expectedKeyEpoch !== handoff.targetKeyEpoch) ||
            (request.expectedKeyGeneration !== undefined &&
              request.expectedKeyGeneration !== handoff.targetKeyGeneration)
          ) {
            currentSessionPreActionReasons.push('key_generation_mismatch')
          }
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

        if (state.baselineHandoff !== null) {
          if (!deps.recoveryHandoffAuthority) {
            currentSessionPreActionReasons.push('invalid_attempt_binding')
          } else if (currentSessionPreActionReasons.length === 0) {
            const authCheck = await checkLiveHandoffAuthority(
              state,
              request,
              migrationVersion,
              loaded.sessionId
            )
            if (!authCheck.ok) {
              currentSessionPreActionReasons.push('invalid_attempt_binding')
            } else {
              handoffAuthDeadlineAt = authCheck.deadlineAt
            }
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
        const currentSessionNonAuthorityReasons = dedupedCurrentReasons.filter(
          (reason) => reason !== 'invalid_attempt_binding'
        )
        const currentSessionAuthorizedForCleanup =
          currentSessionNonAuthorityReasons.length === 0 && !unauthorizedAdvance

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
              await appendBindingDigest(
                spentProbeKey(request),
                selfSpentBinding
              )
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
              state.updatedAt = deps.now()
              await checkpoints.save(loaded.accountKey, state)
              await setPendingCleanupMarker(request, false)
            } else {
              await setPendingCleanupMarker(request, true)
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
              state.updatedAt = deps.now()
              await checkpoints.save(loaded.accountKey, state)
            }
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
            await appendBindingDigest(spentProbeKey(request), selfSpentBinding)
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
            await setPendingCleanupMarker(request, false)
          } else {
            await setPendingCleanupMarker(request, true)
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
          state.probeRecovery.status === 'fresh_recovery_attempt_required' ||
          persistedProbeSpent
        let handoffAuthorityInvalidated = false
        let probeRanThisCall = false
        const shouldRunProbe =
          runProbe &&
          afterComplete &&
          !orphanCleanupFailed &&
          !completedProbe &&
          !probeAttemptSpent

        if (state.baselineHandoff !== null && shouldRunProbe) {
          if (
            handoffAuthDeadlineAt === null ||
            deps.now() >= handoffAuthDeadlineAt
          ) {
            handoffAuthorityInvalidated = true
          } else {
            const preProbeAuth = await checkLiveHandoffAuthority(
              state,
              request,
              migrationVersion,
              loaded.sessionId
            )
            if (!preProbeAuth.ok) {
              handoffAuthorityInvalidated = true
            } else {
              handoffAuthDeadlineAt = preProbeAuth.deadlineAt
              if (preProbeAuth.stickyUpdated) {
                state.updatedAt = deps.now()
                await checkpoints.save(loaded.accountKey, state)
              }
            }
          }
          if (handoffAuthorityInvalidated) {
            extraReasons.push('invalid_attempt_binding')
          }
        }

        if (shouldRunProbe && !handoffAuthorityInvalidated) {
          probeRanThisCall = true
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

                  let probeAuthorityFailed = false
                  if (
                    state!.baselineHandoff !== null &&
                    probeRejectReasons.length === 0
                  ) {
                    if (
                      handoffAuthDeadlineAt === null ||
                      deps.now() >= handoffAuthDeadlineAt
                    ) {
                      probeAuthorityFailed = true
                    } else {
                      const probeReadAuth = await checkLiveHandoffAuthority(
                        state!,
                        request,
                        migrationVersion,
                        probeLoaded.sessionId
                      )
                      if (!probeReadAuth.ok) {
                        probeAuthorityFailed = true
                      } else {
                        handoffAuthDeadlineAt = probeReadAuth.deadlineAt
                      }
                    }
                    if (probeAuthorityFailed) {
                      probeRejectReasons.push('invalid_attempt_binding')
                    }
                  }

                  const nonAuthorityProbeRejects = probeRejectReasons.filter(
                    (reason) => reason !== 'invalid_attempt_binding'
                  )
                  if (nonAuthorityProbeRejects.length > 0) {
                    state!.reloadAudit.anyAfterIdentityDriftDetected = true
                    appendLatchedFailureReasons(
                      state!,
                      nonAuthorityProbeRejects
                    )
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
              await setPendingCleanupMarker(request, true)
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
              await appendBindingDigest(
                spentProbeKey(request),
                selfSpentBinding
              )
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
              await setPendingCleanupMarker(request, false)
            },
          })

          state.probeOutcome = outcome
          if (outcome.status === 'pass') {
            state.probeBinding = currentBinding
            state.probeRecovery = defaultProbeRecovery()
          } else if (outcome.cleanup === 'cleanup_failed') {
            await setPendingCleanupMarker(request, true)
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
            await appendBindingDigest(spentProbeKey(request), selfSpentBinding)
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
            state.updatedAt = deps.now()
            await checkpoints.save(loaded.accountKey, state)
            await setPendingCleanupMarker(request, false)
          }
        }

        const invalidateHandoffProbe = async (
          checkpoint: ContinuityCheckpointState
        ) => {
          if (checkpoint.probeOutcome?.status !== 'pass') return
          await appendBindingDigest(spentProbeKey(request), selfSpentBinding)
          checkpoint.probeOutcome = probeOutcomeAfterOrphanCleaned(null)
          checkpoint.probeBinding = null
          checkpoint.probeRecovery = {
            status: 'fresh_recovery_attempt_required',
            requiresFreshAttempt: true,
            cleanedAt: deps.now(),
          }
        }

        if (state.baselineHandoff !== null && !handoffAuthorityInvalidated) {
          if (
            handoffAuthDeadlineAt === null ||
            deps.now() >= handoffAuthDeadlineAt
          ) {
            handoffAuthorityInvalidated = true
          } else {
            const postOpAuth = await checkLiveHandoffAuthority(
              state,
              request,
              migrationVersion,
              loaded.sessionId
            )
            if (!postOpAuth.ok) {
              handoffAuthorityInvalidated = true
            } else {
              handoffAuthDeadlineAt = postOpAuth.deadlineAt
            }
          }
          if (handoffAuthorityInvalidated) {
            extraReasons.push('invalid_attempt_binding')
            if (probeRanThisCall) await invalidateHandoffProbe(state)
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

        const comparisonIdentityOrFloorFailures = comparison.reasons.filter(
          (reason) => IDENTITY_OR_FLOOR_FAILURE_REASONS.has(reason)
        )
        if (comparisonIdentityOrFloorFailures.length > 0) {
          appendLatchedFailureReasons(state, comparisonIdentityOrFloorFailures)
        }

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

        if (
          verdict.verdict === 'pass' &&
          state.baselineHandoff !== null &&
          (handoffAuthDeadlineAt === null ||
            deps.now() >= handoffAuthDeadlineAt)
        ) {
          await invalidateHandoffProbe(state)
          state.updatedAt = deps.now()
          await checkpoints.save(loaded.accountKey, state)
          return refusedVerificationResult({
            request,
            migrationVersion,
            completedAt: deps.now(),
            loaded,
            beforeFloor: state.beforeFloor,
            afterBinding: currentBinding,
            existingComparison: comparison,
            extraReasons: ['invalid_attempt_binding'],
            stage: state.stage,
            probeRecovery: effectiveProbeRecovery(state),
          })
        }

        return {
          verdict,
          localComparison: comparison,
          stage: state.stage,
          probeRecovery: effectiveProbeRecovery(state),
        }
      })
    )
  }

  async function handoffRecoveryBaseline(
    rawRequest: ContinuityRecoveryBaselineHandoffRequest
  ): Promise<ContinuityRecoveryBaselineHandoffResult> {
    if (
      typeof rawRequest !== 'object' ||
      rawRequest === null ||
      typeof rawRequest.accountId !== 'string' ||
      rawRequest.accountId.length === 0 ||
      typeof rawRequest.source !== 'object' ||
      rawRequest.source === null ||
      typeof rawRequest.destination !== 'object' ||
      rawRequest.destination === null
    ) {
      return { ok: false, code: 'invalid_binding' }
    }
    const accountId = rawRequest.accountId
    const migrationVersion =
      rawRequest.migrationVersion ?? CONTINUITY_MIGRATION_VERSION
    const source: ContinuityAttemptBinding = {
      attemptId: rawRequest.source.attemptId,
      challenge: rawRequest.source.challenge,
      probeObjectToken: rawRequest.source.probeObjectToken,
    }
    const destination: ContinuityAttemptBinding & {
      deviceMode: ContinuityDeviceMode
    } = {
      attemptId: rawRequest.destination.attemptId,
      challenge: rawRequest.destination.challenge,
      probeObjectToken: rawRequest.destination.probeObjectToken,
      deviceMode: rawRequest.destination.deviceMode,
    }
    const targetKeyEpoch = rawRequest.targetKeyEpoch
    const targetKeyGeneration = rawRequest.targetKeyGeneration

    if (
      migrationVersion !== CONTINUITY_MIGRATION_VERSION ||
      !isValidAttemptId(source.attemptId) ||
      !isValidChallenge(source.challenge) ||
      !isValidProbeObjectToken(source.probeObjectToken) ||
      !isValidAttemptId(destination.attemptId) ||
      !isValidChallenge(destination.challenge) ||
      !isValidProbeObjectToken(destination.probeObjectToken) ||
      !SUPPORTED_DEVICE_MODES.has(destination.deviceMode) ||
      !isSafeNonNegativeInt(targetKeyEpoch) ||
      !isPositiveInt(targetKeyGeneration)
    ) {
      return { ok: false, code: 'invalid_binding' }
    }
    if (
      source.attemptId === destination.attemptId ||
      source.challenge === destination.challenge ||
      source.probeObjectToken === destination.probeObjectToken
    ) {
      return { ok: false, code: 'non_distinct_attempt' }
    }
    if (!deps.recoveryHandoffAuthority) {
      return { ok: false, code: 'authority_unavailable' }
    }

    const authorityPort = deps.recoveryHandoffAuthority

    return withAttemptLocks(
      accountId,
      [source.attemptId, destination.attemptId],
      () =>
        withFreshSession(
          {
            accountId,
            attemptId: destination.attemptId,
            challenge: destination.challenge,
          },
          migrationVersion,
          'handoff',
          async (loaded) => {
            if (
              !validateLoadedSession(loaded) ||
              loaded.accountId !== accountId ||
              !loaded.sessionAccepted ||
              loaded.sessionProtocolVersion <
                REQUIRED_POSTCOMMIT_PROTOCOL_VERSION ||
              loaded.floor.protocolFloor < REQUIRED_POSTCOMMIT_FLOOR ||
              loaded.floor.committedProtocolFloor < REQUIRED_POSTCOMMIT_FLOOR ||
              loaded.floor.serverMode !== 'dual_or_current' ||
              !loaded.freshSessionReload ||
              !loaded.freshKeyReload ||
              !loaded.plaintextCacheBypassed ||
              loaded.usedCachedKey ||
              loaded.keyProvenance === 'cached' ||
              loaded.keyEpoch !== loaded.floor.keyEpoch ||
              loaded.keyGeneration !== loaded.floor.keyGeneration ||
              loaded.keyEpoch !== targetKeyEpoch ||
              loaded.keyGeneration !== targetKeyGeneration
            ) {
              return { ok: false, code: 'invalid_session' }
            }

            if (
              destination.deviceMode === 'clean_device_restore' &&
              !isFreshRecoveryProvenance(loaded)
            ) {
              return { ok: false, code: 'clean_device_disallowed' }
            }

            const sourceRejectKey = rejectionKey({
              accountId,
              attemptId: source.attemptId,
            })
            const sourceRejectBinding = localValueDigest(
              'continuity:rejected',
              [migrationVersion, source.challenge, source.probeObjectToken]
            )
            const [sourceRejected, sourceCleared] = await Promise.all([
              readBindingDigests(sourceRejectKey),
              deps.checkpointStore.read(
                clearedKey({
                  accountId,
                  attemptId: source.attemptId,
                })
              ),
            ])
            if (sourceRejected.includes(sourceRejectBinding)) {
              return { ok: false, code: 'source_identity_or_floor_failure' }
            }
            if (sourceCleared !== null) {
              return { ok: false, code: 'source_baseline_missing' }
            }

            let sourceState: ContinuityCheckpointState | null
            try {
              sourceState = await checkpoints.load(loaded.accountKey, {
                accountId,
                attemptId: source.attemptId,
                challenge: source.challenge,
                probeObjectToken: source.probeObjectToken,
                migrationVersion,
              })
            } catch (error) {
              if (error instanceof ContinuityCheckpointError) {
                return { ok: false, code: 'source_baseline_invalid' }
              }
              throw error
            }

            if (!sourceState) {
              return { ok: false, code: 'source_baseline_missing' }
            }

            const sourceBeforeComplete =
              sourceState.beforeCommitted &&
              sourceState.beforeFloor !== null &&
              sourceState.beforeBinding !== null &&
              sourceState.beforeBinding.accountId === accountId &&
              sourceState.beforeBinding.sessionAccepted &&
              sourceState.beforeFloor.serverMode === 'dual_or_current' &&
              sourceState.beforeFloor.committedProtocolFloor <
                REQUIRED_POSTCOMMIT_FLOOR &&
              sourceState.beforeBinding.floor.committedProtocolFloor <
                REQUIRED_POSTCOMMIT_FLOOR &&
              sourceState.beforeBinding.sessionProtocolVersion <
                REQUIRED_POSTCOMMIT_PROTOCOL_VERSION &&
              sourceState.reloadAudit.beforeReloadCount > 0 &&
              CONTINUITY_DOMAINS.every(
                (domain) =>
                  sourceState!.before[domain].status === 'complete' &&
                  !sourceState!.before[domain].truncated
              )

            if (
              !sourceBeforeComplete ||
              sourceState.beforeBaselineSeal === null ||
              sourceState.beforeBaselineSeal !==
                computeBeforeBaselineSeal(sourceState)
            ) {
              return { ok: false, code: 'source_baseline_invalid' }
            }

            if (
              sourceState.reloadAudit.afterReloadCount === 0 &&
              (sourceState.reloadAudit.anyFreshSessionReloadFailed ||
                sourceState.reloadAudit.anyFreshKeyReloadFailed ||
                sourceState.reloadAudit.anyPlaintextCacheDetected ||
                sourceState.reloadAudit.anyCachedKeyDetected)
            ) {
              return { ok: false, code: 'source_baseline_invalid' }
            }

            if (hasIdentityOrFloorFailure(sourceState)) {
              return { ok: false, code: 'source_identity_or_floor_failure' }
            }

            if (
              sourceState.baselineHandoff !== null &&
              (targetKeyEpoch < sourceState.baselineHandoff.targetKeyEpoch ||
                targetKeyGeneration <
                  sourceState.baselineHandoff.targetKeyGeneration)
            ) {
              return { ok: false, code: 'source_identity_or_floor_failure' }
            }

            const currentBinding = bindingFromSession(loaded)
            const floorEval = evaluateFloorPreservation(
              sourceState.beforeFloor,
              loaded.floor,
              currentBinding
            )
            if (floorEval.reasons.length > 0) {
              return { ok: false, code: 'source_identity_or_floor_failure' }
            }
            if (
              currentBinding.keyEpoch === sourceState.beforeBinding!.keyEpoch &&
              currentBinding.keyGeneration ===
                sourceState.beforeBinding!.keyGeneration &&
              currentBinding.keyIdentityDigest !==
                sourceState.beforeBinding!.keyIdentityDigest
            ) {
              return { ok: false, code: 'source_identity_or_floor_failure' }
            }

            if (sourceState.deviceMode !== destination.deviceMode) {
              return { ok: false, code: 'clean_device_disallowed' }
            }

            if (
              sourceState.reloadAudit.seenSessionIds.includes(loaded.sessionId)
            ) {
              return { ok: false, code: 'session_reused' }
            }

            const originAttemptId =
              sourceState.baselineHandoff?.originAttemptId ?? source.attemptId
            const originBeforeBaselineSeal =
              sourceState.baselineHandoff?.originBeforeBaselineSeal ??
              sourceState.beforeBaselineSeal
            const priorLineage: ContinuityHandoffLineageEntry[] =
              sourceState.baselineHandoff
                ? sourceState.baselineHandoff.lineage.map((entry) => ({
                    attemptId: entry.attemptId,
                    challenge: entry.challenge,
                    probeObjectToken: entry.probeObjectToken,
                  }))
                : []
            const nextLineage: ContinuityHandoffLineageEntry[] = [
              ...priorLineage,
              {
                attemptId: source.attemptId,
                challenge: source.challenge,
                probeObjectToken: source.probeObjectToken,
              },
            ]
            if (nextLineage.length > MAX_HANDOFF_LINEAGE_DEPTH) {
              return { ok: false, code: 'handoff_lineage_exceeded' }
            }
            for (const ancestor of nextLineage) {
              if (
                ancestor.attemptId === destination.attemptId ||
                ancestor.challenge === destination.challenge ||
                ancestor.probeObjectToken === destination.probeObjectToken
              ) {
                return { ok: false, code: 'non_distinct_attempt' }
              }
            }

            const destIdBinding = {
              accountId,
              attemptId: destination.attemptId,
            }
            const destRejectBinding = localValueDigest('continuity:rejected', [
              migrationVersion,
              destination.challenge,
              destination.probeObjectToken,
            ])
            const destSpentBinding = localValueDigest(
              'continuity:probe-spent',
              [
                migrationVersion,
                destination.challenge,
                destination.probeObjectToken,
              ]
            )
            const destSupersededBinding = localValueDigest(
              'continuity:superseded',
              [
                migrationVersion,
                destination.challenge,
                destination.probeObjectToken,
              ]
            )
            const [
              destRejected,
              destSpent,
              destSuperseded,
              destCleared,
              destPendingCleanup,
            ] = await Promise.all([
              readBindingDigests(rejectionKey(destIdBinding)),
              readBindingDigests(spentProbeKey(destIdBinding)),
              readBindingDigests(supersededKey(destIdBinding)),
              deps.checkpointStore.read(clearedKey(destIdBinding)),
              deps.checkpointStore.read(pendingCleanupKey(destIdBinding)),
            ])
            if (
              destRejected.includes(destRejectBinding) ||
              destSpent.includes(destSpentBinding) ||
              destSuperseded.includes(destSupersededBinding) ||
              destCleared !== null ||
              destPendingCleanup !== null
            ) {
              return { ok: false, code: 'destination_conflict' }
            }

            let existingDestination: ContinuityCheckpointState | null
            try {
              existingDestination = await checkpoints.load(loaded.accountKey, {
                accountId,
                attemptId: destination.attemptId,
                challenge: destination.challenge,
                probeObjectToken: destination.probeObjectToken,
                migrationVersion,
              })
            } catch (error) {
              if (error instanceof ContinuityCheckpointError) {
                return { ok: false, code: 'destination_conflict' }
              }
              throw error
            }

            const sourceParityDigest = baselineParityDigest(sourceState)
            if (existingDestination !== null) {
              if (
                existingDestination.reloadAudit.seenSessionIds.includes(
                  loaded.sessionId
                )
              ) {
                return { ok: false, code: 'session_reused' }
              }
              if (
                !isPristineHandedOffDestination(existingDestination, {
                  source,
                  sourceBeforeBaselineSeal: sourceState.beforeBaselineSeal,
                  originAttemptId,
                  originBeforeBaselineSeal,
                  lineage: nextLineage,
                  deviceMode: destination.deviceMode,
                  targetKeyEpoch,
                  targetKeyGeneration,
                  parityDigest: sourceParityDigest,
                })
              ) {
                return { ok: false, code: 'destination_conflict' }
              }
            }

            const accountSticky = await readAccountStickyFloor(accountId)
            if (!accountSticky.ok) {
              return {
                ok: false,
                code: 'authority_denied',
                authorityCode: 'sticky_incident_blocked',
              }
            }

            const stickyMinCount = Math.max(
              sourceState.baselineHandoff?.stickyIncidentCount ?? 0,
              existingDestination?.baselineHandoff?.stickyIncidentCount ?? 0,
              accountSticky.minCount
            )
            const stickyAlreadyPresent = Boolean(
              sourceState.baselineHandoff?.stickyIncidentPresent ||
                existingDestination?.baselineHandoff?.stickyIncidentPresent ||
                accountSticky.present ||
                stickyMinCount > 0
            )

            const expectedAuthorityRequest: ContinuityRecoveryHandoffAuthorityRequest =
              {
                accountId,
                migrationVersion,
                sessionId: loaded.sessionId,
                source: {
                  attemptId: source.attemptId,
                  challenge: source.challenge,
                  probeObjectToken: source.probeObjectToken,
                },
                destination: {
                  attemptId: destination.attemptId,
                  challenge: destination.challenge,
                  probeObjectToken: destination.probeObjectToken,
                },
                deviceMode: destination.deviceMode,
                targetKeyEpoch,
                targetKeyGeneration,
              }

            let authorization: ContinuityRecoveryHandoffAuthorization
            try {
              authorization =
                await authorityPort.authorizeRecoveryBaselineHandoff(
                  cloneAuthorityRequest(expectedAuthorityRequest)
                )
            } catch (error) {
              if (isUpgradeRequiredError(error)) throw error
              return {
                ok: false,
                code: 'authority_denied',
                authorityCode: 'authority_error',
              }
            }

            const now = deps.now()
            const validated = validateRecoveryAuthorityResponse(
              authorization,
              expectedAuthorityRequest,
              now,
              {
                present: stickyAlreadyPresent,
                minCount: stickyMinCount,
              }
            )
            if (!validated.ok) {
              return {
                ok: false,
                code: 'authority_denied',
                authorityCode: validated.authorityCode,
              }
            }

            const stickyIncidentCount = Math.max(
              stickyMinCount,
              validated.authorization.stickyIncidentCount
            )
            const stickyIncidentPresent = Boolean(
              stickyAlreadyPresent ||
                validated.authorization.stickyIncidentPresent ||
                stickyIncidentCount > 0
            )
            if (stickyIncidentPresent || stickyIncidentCount > 0) {
              await writeAccountStickyFloor(
                accountId,
                stickyIncidentPresent,
                stickyIncidentCount
              )
            }

            const sourceSupersededBinding = localValueDigest(
              'continuity:superseded',
              [migrationVersion, source.challenge, source.probeObjectToken]
            )
            await appendBindingDigest(
              supersededKey({
                accountId,
                attemptId: source.attemptId,
              }),
              sourceSupersededBinding
            )

            const preExisting = preExistingSummaryOf(sourceState.before)

            if (existingDestination !== null) {
              existingDestination.reloadAudit.seenSessionIds = [
                ...new Set([
                  ...existingDestination.reloadAudit.seenSessionIds,
                  ...sourceState.reloadAudit.seenSessionIds,
                  loaded.sessionId,
                ]),
              ]
              latchHandoffStickyState(existingDestination.baselineHandoff!, {
                stickyIncidentPresent,
                stickyIncidentCount,
              })
              existingDestination.updatedAt = now
              await checkpoints.save(loaded.accountKey, existingDestination)
              return {
                ok: true,
                deduplicated: true,
                accountId,
                migrationVersion,
                sourceAttemptId: source.attemptId,
                originAttemptId,
                destinationAttemptId: destination.attemptId,
                deviceMode: destination.deviceMode,
                targetKeyEpoch,
                targetKeyGeneration,
                stickyIncidentPresent,
                stickyIncidentCount,
                preExistingUnreadableTotal: preExisting.total,
                preExistingUnreadableByDomain: preExisting.byDomain,
                stage: existingDestination.stage,
              }
            }

            const destState = createInitialCheckpoint({
              accountId,
              attemptId: destination.attemptId,
              challenge: destination.challenge,
              probeObjectToken: destination.probeObjectToken,
              migrationVersion,
              deviceMode: destination.deviceMode,
              now,
            })
            const handoffMetadata: ContinuityBaselineHandoffMetadata = {
              originAttemptId,
              originBeforeBaselineSeal,
              sourceAttemptId: source.attemptId,
              sourceChallenge: source.challenge,
              sourceProbeObjectToken: source.probeObjectToken,
              sourceBeforeBaselineSeal: sourceState.beforeBaselineSeal,
              lineage: nextLineage,
              handedOffAt: now,
              targetKeyEpoch,
              targetKeyGeneration,
              stickyIncidentPresent,
              stickyIncidentCount,
            }
            destState.stage = 'after'
            destState.beforeCommitted = true
            destState.beforeBinding = {
              ...sourceState.beforeBinding!,
              floor: { ...sourceState.beforeBinding!.floor },
            }
            destState.beforeFloor = { ...sourceState.beforeFloor! }
            destState.before = clonePhaseSnapshotsDeep(sourceState.before)
            destState.after = emptyPhaseSnapshots()
            destState.afterBinding = null
            destState.afterFloor = null
            destState.pendingProbeHandle = null
            destState.probeBinding = null
            destState.probeOutcome = null
            destState.probeRecovery = defaultProbeRecovery()
            destState.latchedFailureReasons = []
            destState.reloadAudit = {
              beforeReloadCount: sourceState.reloadAudit.beforeReloadCount,
              afterReloadCount: 0,
              probeReloadCount: 0,
              beforeSessionId: sourceState.reloadAudit.beforeSessionId,
              afterSessionId: null,
              seenSessionIds: [
                ...new Set([
                  ...sourceState.reloadAudit.seenSessionIds,
                  loaded.sessionId,
                ]),
              ],
              anyFreshSessionReloadFailed: false,
              anyFreshKeyReloadFailed: false,
              anyPlaintextCacheDetected: false,
              anyCachedKeyDetected: false,
              anyPostcommitSessionUnaccepted: false,
              anyAfterIdentityDriftDetected: false,
              cleanDeviceFreshRecoveryProven: false,
              cleanDeviceRecoveryMethod: null,
              anyCleanDeviceKeyProvenanceInvalid: false,
            }
            destState.baselineHandoff = handoffMetadata
            destState.beforeBaselineSeal = computeBeforeBaselineSeal(destState)
            destState.updatedAt = now

            await checkpoints.save(loaded.accountKey, destState)

            return {
              ok: true,
              deduplicated: false,
              accountId,
              migrationVersion,
              sourceAttemptId: source.attemptId,
              originAttemptId,
              destinationAttemptId: destination.attemptId,
              deviceMode: destination.deviceMode,
              targetKeyEpoch,
              targetKeyGeneration,
              stickyIncidentPresent,
              stickyIncidentCount,
              preExistingUnreadableTotal: preExisting.total,
              preExistingUnreadableByDomain: preExisting.byDomain,
              stage: destState.stage,
            }
          }
        )
    )
  }

  async function resume(
    rawRequest: ContinuityResumeRequest,
    rawOptions: { runProbe?: boolean } = {}
  ): Promise<ContinuityResumeResult> {
    const request = snapshotResumeRequest(rawRequest)
    const runProbe = rawOptions.runProbe
    validateRequest(request)
    if (request.authoritativePhase === 'precommit') {
      const before = await captureBefore(request)
      return { phase: 'precommit', before }
    }
    const after = await verifyAfter(request, { runProbe })
    return { phase: 'postcommit', after }
  }

  async function clearCheckpoint(
    rawBinding: Pick<ContinuityRunRequest, 'accountId' | 'attemptId'>
  ): Promise<void> {
    const binding = {
      accountId: rawBinding.accountId,
      attemptId: rawBinding.attemptId,
    }
    return withAttemptLock(binding.accountId, binding.attemptId, async () => {
      const pending = await deps.checkpointStore.read(
        pendingCleanupKey(binding)
      )
      if (pending !== null) {
        throw new ContinuityCheckpointError(
          'binding_mismatch',
          'Cannot clear checkpoint while probe cleanup is pending'
        )
      }
      await deps.checkpointStore.write(clearedKey(binding), '1')
      await checkpoints.clear(binding)
    })
  }

  return {
    captureBefore,
    verifyAfter,
    handoffRecoveryBaseline,
    resume,
    clearCheckpoint,
  }
}

export type ContinuityRunner = ReturnType<typeof createContinuityRunner>
