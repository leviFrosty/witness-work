import { utf8 } from '@/lib/bytes'
import {
  assertValidAccountId,
  assertValidAttemptId,
  assertValidContinuityBinding,
  ContinuityBindingValidationError,
  deriveCheckpointKey,
  isValidAccountId,
  isValidAttemptId,
  isValidChallenge,
  isValidProbeObjectToken,
  localValueDigest,
  openJsonEnvelope,
  sealJsonEnvelope,
  zeroizeBytes,
} from '@/lib/serverAccount/continuity/crypto'
import {
  type CheckpointStore,
  CONTINUITY_DOMAINS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_SCHEMA_VERSION,
  type ContinuityBaselineHandoffMetadata,
  type ContinuityCheckpointState,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityFloorSnapshot,
  type ContinuityHandoffLineageEntry,
  type ContinuityProbeOutcome,
  type ContinuityProbeRecoveryState,
  type ContinuityReloadAudit,
  type DomainInventorySnapshot,
  MAX_HANDOFF_LINEAGE_DEPTH,
  REQUIRED_POSTCOMMIT_FLOOR,
  REQUIRED_POSTCOMMIT_PROTOCOL_VERSION,
  type SessionIdentityBinding,
} from '@/lib/serverAccount/continuity/types'
import { isContinuityVerdictReason } from '@/lib/serverAccount/continuity/verdict'

const CHECKPOINT_AAD_PREFIX = 'ww-account/v1/continuity-checkpoint\n'

export class ContinuityCheckpointError extends Error {
  constructor(
    readonly problem: 'decrypt' | 'format' | 'binding_mismatch',
    message: string
  ) {
    super(message)
    this.name = 'ContinuityCheckpointError'
  }
}

export type CheckpointBinding = {
  accountId: string
  attemptId: string
  challenge: string
  probeObjectToken: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
}

const checkpointAad = ({
  accountId,
  attemptId,
  challenge,
  probeObjectToken,
  migrationVersion,
}: CheckpointBinding) =>
  utf8(
    `${CHECKPOINT_AAD_PREFIX}${CONTINUITY_SCHEMA_VERSION}\n${migrationVersion}\n${accountId}\n${attemptId}\n${challenge}\n${probeObjectToken}`
  )

export function checkpointStorageKey(
  accountId: string,
  attemptId: string
): string {
  assertValidAccountId(accountId)
  assertValidAttemptId(attemptId)
  return `continuity:${accountId}:${attemptId}`
}

export function accountStickyStorageKey(accountId: string): string {
  assertValidAccountId(accountId)
  return `continuity:${accountId}:sticky`
}

export function emptyDomainSnapshot(
  domain: ContinuityDomain
): DomainInventorySnapshot {
  return {
    domain,
    status: 'pending',
    cursor: null,
    truncated: false,
    items: [],
    completedAt: null,
    errorCode: null,
  }
}

export function emptyPhaseSnapshots(): Record<
  ContinuityDomain,
  DomainInventorySnapshot
> {
  return Object.fromEntries(
    CONTINUITY_DOMAINS.map((domain) => [domain, emptyDomainSnapshot(domain)])
  ) as Record<ContinuityDomain, DomainInventorySnapshot>
}

export function computeBeforeBaselineSeal(
  state: Pick<
    ContinuityCheckpointState,
    | 'v'
    | 'migrationVersion'
    | 'accountId'
    | 'attemptId'
    | 'challenge'
    | 'probeObjectToken'
    | 'deviceMode'
    | 'beforeBinding'
    | 'beforeFloor'
    | 'before'
  > & {
    baselineHandoff?: ContinuityBaselineHandoffMetadata | null
  }
): string {
  return localValueDigest('continuity:before-baseline-seal', {
    v: state.v,
    migrationVersion: state.migrationVersion,
    accountId: state.accountId,
    attemptId: state.attemptId,
    challenge: state.challenge,
    probeObjectToken: state.probeObjectToken,
    deviceMode: state.deviceMode,
    beforeBinding: state.beforeBinding,
    beforeFloor: state.beforeFloor,
    before: state.before,
    ...(state.baselineHandoff !== null &&
      state.baselineHandoff !== undefined && {
        baselineHandoff: {
          originAttemptId: state.baselineHandoff.originAttemptId,
          originBeforeBaselineSeal:
            state.baselineHandoff.originBeforeBaselineSeal,
          sourceAttemptId: state.baselineHandoff.sourceAttemptId,
          sourceChallenge: state.baselineHandoff.sourceChallenge,
          sourceProbeObjectToken: state.baselineHandoff.sourceProbeObjectToken,
          sourceBeforeBaselineSeal:
            state.baselineHandoff.sourceBeforeBaselineSeal,
          lineage: state.baselineHandoff.lineage,
          handedOffAt: state.baselineHandoff.handedOffAt,
          targetKeyEpoch: state.baselineHandoff.targetKeyEpoch,
          targetKeyGeneration: state.baselineHandoff.targetKeyGeneration,
        },
      }),
  })
}

export function defaultProbeRecovery(): ContinuityProbeRecoveryState {
  return {
    status: 'none',
    requiresFreshAttempt: false,
    cleanedAt: null,
  }
}

export function createInitialCheckpoint(input: {
  accountId: string
  attemptId: string
  challenge: string
  probeObjectToken: string
  migrationVersion?: typeof CONTINUITY_MIGRATION_VERSION
  deviceMode: ContinuityDeviceMode
  now: number
}): ContinuityCheckpointState {
  const migrationVersion =
    input.migrationVersion ?? CONTINUITY_MIGRATION_VERSION
  assertValidContinuityBinding({
    accountId: input.accountId,
    attemptId: input.attemptId,
    challenge: input.challenge,
    probeObjectToken: input.probeObjectToken,
    migrationVersion,
  })
  return {
    v: CONTINUITY_SCHEMA_VERSION,
    migrationVersion,
    accountId: input.accountId,
    attemptId: input.attemptId,
    challenge: input.challenge,
    probeObjectToken: input.probeObjectToken,
    deviceMode: input.deviceMode,
    stage: 'before',
    createdAt: input.now,
    updatedAt: input.now,
    beforeCommitted: false,
    beforeBaselineSeal: null,
    beforeBinding: null,
    afterBinding: null,
    beforeFloor: null,
    afterFloor: null,
    before: emptyPhaseSnapshots(),
    after: emptyPhaseSnapshots(),
    pendingProbeHandle: null,
    probeBinding: null,
    probeOutcome: null,
    probeRecovery: defaultProbeRecovery(),
    latchedFailureReasons: [],
    reloadAudit: {
      beforeReloadCount: 0,
      afterReloadCount: 0,
      probeReloadCount: 0,
      beforeSessionId: null,
      afterSessionId: null,
      seenSessionIds: [],
      anyFreshSessionReloadFailed: false,
      anyFreshKeyReloadFailed: false,
      anyPlaintextCacheDetected: false,
      anyCachedKeyDetected: false,
      anyPostcommitSessionUnaccepted: false,
      anyAfterIdentityDriftDetected: false,
      cleanDeviceFreshRecoveryProven: false,
      cleanDeviceRecoveryMethod: null,
      anyCleanDeviceKeyProvenanceInvalid: false,
    },
    baselineHandoff: null,
  }
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isSupportedProtocolVersion(value: unknown): value is number {
  return value === 1 || value === 2
}

function isFloorSnapshot(value: unknown): value is ContinuityFloorSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const floor = value as Partial<ContinuityFloorSnapshot>
  return (
    isNonNegativeInt(floor.keyEpoch) &&
    isPositiveInt(floor.keyGeneration) &&
    isSupportedProtocolVersion(floor.protocolFloor) &&
    isSupportedProtocolVersion(floor.committedProtocolFloor) &&
    floor.committedProtocolFloor <= floor.protocolFloor &&
    (floor.serverMode === 'dual_or_current' || floor.serverMode === 'old_only')
  )
}

function isIdentityBinding(value: unknown): value is SessionIdentityBinding {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const binding = value as Partial<SessionIdentityBinding>
  return (
    isValidAccountId(binding.accountId) &&
    isNonNegativeInt(binding.keyEpoch) &&
    isPositiveInt(binding.keyGeneration) &&
    typeof binding.keyIdentityDigest === 'string' &&
    isSupportedProtocolVersion(binding.sessionProtocolVersion) &&
    typeof binding.sessionAccepted === 'boolean' &&
    isFloorSnapshot(binding.floor)
  )
}

function isRecoveryMethod(value: unknown): boolean {
  return (
    value === 'recovery_key' ||
    value === 'passkey_prf' ||
    value === 'device_approval'
  )
}

function isReloadAudit(value: unknown): value is ContinuityReloadAudit {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const audit = value as Partial<ContinuityReloadAudit>
  return (
    isNonNegativeInt(audit.beforeReloadCount) &&
    isNonNegativeInt(audit.afterReloadCount) &&
    isNonNegativeInt(audit.probeReloadCount) &&
    (audit.beforeSessionId === null ||
      typeof audit.beforeSessionId === 'string') &&
    (audit.afterSessionId === null ||
      typeof audit.afterSessionId === 'string') &&
    Array.isArray(audit.seenSessionIds) &&
    audit.seenSessionIds.every((id) => typeof id === 'string') &&
    typeof audit.anyFreshSessionReloadFailed === 'boolean' &&
    typeof audit.anyFreshKeyReloadFailed === 'boolean' &&
    typeof audit.anyPlaintextCacheDetected === 'boolean' &&
    typeof audit.anyCachedKeyDetected === 'boolean' &&
    typeof audit.anyPostcommitSessionUnaccepted === 'boolean' &&
    typeof audit.anyAfterIdentityDriftDetected === 'boolean' &&
    typeof audit.cleanDeviceFreshRecoveryProven === 'boolean' &&
    (audit.cleanDeviceRecoveryMethod === null ||
      isRecoveryMethod(audit.cleanDeviceRecoveryMethod)) &&
    typeof audit.anyCleanDeviceKeyProvenanceInvalid === 'boolean'
  )
}

const PROBE_OUTCOME_REASONS = new Set<ContinuityProbeOutcome['reason']>([
  'ok',
  'put_failed',
  'read_reload_failed',
  'read_reload_rejected',
  'get_failed',
  'not_found',
  'generation_mismatch',
  'decrypt_failed',
  'mismatch',
  'cleanup_failed',
  'recovery_attempt_required',
  'skipped',
])

function isProbeOutcome(value: unknown): value is ContinuityProbeOutcome {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const outcome = value as Partial<ContinuityProbeOutcome>
  return (
    (outcome.status === 'pass' ||
      outcome.status === 'fail' ||
      outcome.status === 'incomplete') &&
    (outcome.cleanup === 'cleaned' ||
      outcome.cleanup === 'cleanup_failed' ||
      outcome.cleanup === 'not_created') &&
    (outcome.objectGeneration === null ||
      isPositiveInt(outcome.objectGeneration)) &&
    typeof outcome.checksumMatched === 'boolean' &&
    typeof outcome.cleanupConfirmed === 'boolean' &&
    typeof outcome.reason === 'string' &&
    PROBE_OUTCOME_REASONS.has(
      outcome.reason as ContinuityProbeOutcome['reason']
    )
  )
}

function isProbeRecovery(
  value: unknown
): value is ContinuityProbeRecoveryState {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const recovery = value as Partial<ContinuityProbeRecoveryState>
  if (recovery.status === 'none' || recovery.status === 'cleanup_pending') {
    return (
      recovery.requiresFreshAttempt === false && recovery.cleanedAt === null
    )
  }
  if (recovery.status === 'fresh_recovery_attempt_required') {
    return (
      recovery.requiresFreshAttempt === true &&
      isNonNegativeInt(recovery.cleanedAt)
    )
  }
  return false
}

function isDomainSnapshot(
  value: unknown,
  domain: ContinuityDomain
): value is DomainInventorySnapshot {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Partial<DomainInventorySnapshot>
  return (
    record.domain === domain &&
    (record.status === 'pending' ||
      record.status === 'in_progress' ||
      record.status === 'complete' ||
      record.status === 'failed') &&
    (record.cursor === null || typeof record.cursor === 'string') &&
    typeof record.truncated === 'boolean' &&
    Array.isArray(record.items) &&
    (record.completedAt === null || typeof record.completedAt === 'number') &&
    (record.errorCode === null || typeof record.errorCode === 'string')
  )
}

function isValidProbeState(state: Partial<ContinuityCheckpointState>): boolean {
  if (
    state.pendingProbeHandle !== null &&
    (typeof state.pendingProbeHandle !== 'string' ||
      state.pendingProbeHandle.length === 0)
  ) {
    return false
  }
  if (state.probeBinding !== null && !isIdentityBinding(state.probeBinding)) {
    return false
  }
  if (state.probeOutcome !== null && !isProbeOutcome(state.probeOutcome)) {
    return false
  }
  if (!isProbeRecovery(state.probeRecovery)) {
    return false
  }

  const outcome = state.probeOutcome
  const recovery = state.probeRecovery
  const hasPending = state.pendingProbeHandle !== null

  if (recovery.status === 'cleanup_pending' && !hasPending) return false
  if (recovery.status === 'none' && hasPending) return false
  if (recovery.status === 'fresh_recovery_attempt_required' && hasPending) {
    return false
  }
  if (
    recovery.status === 'fresh_recovery_attempt_required' &&
    state.probeBinding !== null
  ) {
    return false
  }

  if (outcome !== null) {
    if (outcome.cleanup === 'cleaned' && !outcome.cleanupConfirmed) return false
    if (outcome.cleanup !== 'cleaned' && outcome.cleanupConfirmed) return false
    if (outcome.cleanup === 'cleanup_failed' && !hasPending) return false
    if (outcome.cleanup === 'cleaned' && hasPending) return false
    if (outcome.status === 'fail' && outcome.cleanup === 'not_created')
      return false

    if (outcome.status === 'pass') {
      if (
        outcome.reason !== 'ok' ||
        outcome.cleanup !== 'cleaned' ||
        !outcome.cleanupConfirmed ||
        !outcome.checksumMatched ||
        !isPositiveInt(outcome.objectGeneration) ||
        hasPending ||
        recovery.status !== 'none' ||
        state.probeBinding === null ||
        state.afterBinding === null
      ) {
        return false
      }
    } else if (state.probeBinding !== null) {
      return false
    }

    if (
      outcome.status !== 'pass' &&
      outcome.cleanup === 'cleaned' &&
      recovery.status !== 'fresh_recovery_attempt_required'
    ) {
      return false
    }

    if (
      outcome.status === 'incomplete' &&
      outcome.reason === 'recovery_attempt_required' &&
      recovery.status !== 'fresh_recovery_attempt_required'
    ) {
      return false
    }

    if (
      recovery.status === 'fresh_recovery_attempt_required' &&
      (outcome.cleanup !== 'cleaned' || !outcome.cleanupConfirmed)
    ) {
      return false
    }
  } else if (state.probeBinding !== null) {
    return false
  }

  return true
}

const BASELINE_HANDOFF_KEYS = new Set([
  'originAttemptId',
  'originBeforeBaselineSeal',
  'sourceAttemptId',
  'sourceChallenge',
  'sourceProbeObjectToken',
  'sourceBeforeBaselineSeal',
  'lineage',
  'handedOffAt',
  'targetKeyEpoch',
  'targetKeyGeneration',
  'stickyIncidentPresent',
  'stickyIncidentCount',
])

const LINEAGE_ENTRY_KEYS = new Set([
  'attemptId',
  'challenge',
  'probeObjectToken',
])

function isHandoffLineageEntry(
  value: unknown
): value is ContinuityHandoffLineageEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== LINEAGE_ENTRY_KEYS.size) return false
  for (const key of keys) {
    if (!LINEAGE_ENTRY_KEYS.has(key)) return false
  }
  const entry = value as Partial<ContinuityHandoffLineageEntry>
  return (
    isValidAttemptId(entry.attemptId) &&
    isValidChallenge(entry.challenge) &&
    isValidProbeObjectToken(entry.probeObjectToken)
  )
}

function isBaselineHandoffMetadata(
  value: unknown
): value is ContinuityBaselineHandoffMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== BASELINE_HANDOFF_KEYS.size) return false
  for (const key of keys) {
    if (!BASELINE_HANDOFF_KEYS.has(key)) return false
  }
  const handoff = value as Partial<ContinuityBaselineHandoffMetadata>
  if (
    !Array.isArray(handoff.lineage) ||
    handoff.lineage.length < 1 ||
    handoff.lineage.length > MAX_HANDOFF_LINEAGE_DEPTH ||
    !handoff.lineage.every((entry) => isHandoffLineageEntry(entry))
  ) {
    return false
  }
  const first = handoff.lineage[0]
  const last = handoff.lineage[handoff.lineage.length - 1]
  return (
    isValidAttemptId(handoff.originAttemptId) &&
    typeof handoff.originBeforeBaselineSeal === 'string' &&
    handoff.originBeforeBaselineSeal.length > 0 &&
    isValidAttemptId(handoff.sourceAttemptId) &&
    isValidChallenge(handoff.sourceChallenge) &&
    isValidProbeObjectToken(handoff.sourceProbeObjectToken) &&
    typeof handoff.sourceBeforeBaselineSeal === 'string' &&
    handoff.sourceBeforeBaselineSeal.length > 0 &&
    first.attemptId === handoff.originAttemptId &&
    last.attemptId === handoff.sourceAttemptId &&
    last.challenge === handoff.sourceChallenge &&
    last.probeObjectToken === handoff.sourceProbeObjectToken &&
    isNonNegativeInt(handoff.handedOffAt) &&
    isNonNegativeInt(handoff.targetKeyEpoch) &&
    isPositiveInt(handoff.targetKeyGeneration) &&
    typeof handoff.stickyIncidentPresent === 'boolean' &&
    isNonNegativeInt(handoff.stickyIncidentCount) &&
    (handoff.stickyIncidentPresent
      ? handoff.stickyIncidentCount > 0
      : handoff.stickyIncidentCount === 0)
  )
}

function isValidBaselineHandoffState(
  state: Partial<ContinuityCheckpointState>
): boolean {
  if (state.baselineHandoff === null) return true
  if (!isBaselineHandoffMetadata(state.baselineHandoff)) return false
  const handoff = state.baselineHandoff
  if (
    state.beforeCommitted !== true ||
    typeof state.beforeBaselineSeal !== 'string' ||
    state.beforeBaselineSeal.length === 0 ||
    state.beforeBinding === null ||
    state.beforeBinding === undefined ||
    state.beforeFloor === null ||
    state.beforeFloor === undefined ||
    state.stage === 'before'
  ) {
    return false
  }
  const seenAttemptIds = new Set<string>()
  const seenChallenges = new Set<string>()
  const seenTokens = new Set<string>()
  for (const entry of handoff.lineage) {
    if (
      seenAttemptIds.has(entry.attemptId) ||
      seenChallenges.has(entry.challenge) ||
      seenTokens.has(entry.probeObjectToken)
    ) {
      return false
    }
    seenAttemptIds.add(entry.attemptId)
    seenChallenges.add(entry.challenge)
    seenTokens.add(entry.probeObjectToken)
  }
  if (
    typeof state.attemptId !== 'string' ||
    typeof state.challenge !== 'string' ||
    typeof state.probeObjectToken !== 'string' ||
    seenAttemptIds.has(state.attemptId) ||
    seenChallenges.has(state.challenge) ||
    seenTokens.has(state.probeObjectToken) ||
    handoff.sourceBeforeBaselineSeal === state.beforeBaselineSeal ||
    handoff.originBeforeBaselineSeal === state.beforeBaselineSeal
  ) {
    return false
  }
  if (
    state.beforeFloor.committedProtocolFloor >= REQUIRED_POSTCOMMIT_FLOOR ||
    state.beforeBinding.floor.committedProtocolFloor >=
      REQUIRED_POSTCOMMIT_FLOOR ||
    state.beforeBinding.sessionProtocolVersion >=
      REQUIRED_POSTCOMMIT_PROTOCOL_VERSION ||
    handoff.targetKeyEpoch < state.beforeFloor.keyEpoch ||
    handoff.targetKeyGeneration < state.beforeFloor.keyGeneration
  ) {
    return false
  }
  return true
}

function normalizeLegacyCheckpoint(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value
  }
  const record = value as Record<string, unknown>
  const hasRecovery = 'probeRecovery' in record
  const hasLatched = 'latchedFailureReasons' in record
  const hasHandoff = 'baselineHandoff' in record
  if (hasRecovery || hasLatched) {
    if (hasRecovery && hasLatched && !hasHandoff) {
      return {
        ...record,
        baselineHandoff: null,
      }
    }
    return value
  }
  if (
    record.v !== CONTINUITY_SCHEMA_VERSION ||
    !isNonNegativeInt(record.updatedAt)
  ) {
    return value
  }

  const pendingHandle = record.pendingProbeHandle
  const outcome = record.probeOutcome
  const stage = record.stage
  let probeRecovery: ContinuityProbeRecoveryState

  if (typeof pendingHandle === 'string' && pendingHandle.length > 0) {
    probeRecovery = {
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    }
  } else if (pendingHandle === null) {
    if (outcome !== null && outcome !== undefined) {
      if (!isProbeOutcome(outcome)) return value
      if (outcome.status === 'pass') {
        probeRecovery = defaultProbeRecovery()
      } else if (outcome.cleanup === 'cleaned') {
        probeRecovery = {
          status: 'fresh_recovery_attempt_required',
          requiresFreshAttempt: true,
          cleanedAt: record.updatedAt,
        }
      } else if (
        outcome.status === 'incomplete' &&
        outcome.cleanup === 'not_created' &&
        outcome.reason === 'skipped'
      ) {
        probeRecovery = defaultProbeRecovery()
      } else {
        return value
      }
    } else if (
      stage === 'probe' ||
      stage === 'complete' ||
      (isReloadAudit(record.reloadAudit) &&
        record.reloadAudit.probeReloadCount > 0)
    ) {
      probeRecovery = {
        status: 'fresh_recovery_attempt_required',
        requiresFreshAttempt: true,
        cleanedAt: record.updatedAt,
      }
    } else {
      probeRecovery = defaultProbeRecovery()
    }
  } else {
    return value
  }

  return {
    ...record,
    probeRecovery,
    latchedFailureReasons: [],
    ...(!hasHandoff && { baselineHandoff: null }),
  }
}

function isValidCheckpoint(value: unknown): value is ContinuityCheckpointState {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const state = value as Partial<ContinuityCheckpointState>
  if (
    state.v !== CONTINUITY_SCHEMA_VERSION ||
    state.migrationVersion !== CONTINUITY_MIGRATION_VERSION ||
    !isValidAccountId(state.accountId) ||
    !isValidAttemptId(state.attemptId) ||
    !isValidChallenge(state.challenge) ||
    !isValidProbeObjectToken(state.probeObjectToken) ||
    (state.deviceMode !== 'clean_device_restore' &&
      state.deviceMode !== 'returning_device') ||
    (state.stage !== 'before' &&
      state.stage !== 'after' &&
      state.stage !== 'probe' &&
      state.stage !== 'complete') ||
    !isNonNegativeInt(state.createdAt) ||
    !isNonNegativeInt(state.updatedAt) ||
    typeof state.beforeCommitted !== 'boolean' ||
    (state.beforeBaselineSeal !== null &&
      typeof state.beforeBaselineSeal !== 'string') ||
    (state.beforeBinding !== null && !isIdentityBinding(state.beforeBinding)) ||
    (state.afterBinding !== null && !isIdentityBinding(state.afterBinding)) ||
    (state.beforeFloor !== null && !isFloorSnapshot(state.beforeFloor)) ||
    (state.afterFloor !== null && !isFloorSnapshot(state.afterFloor)) ||
    !isValidProbeState(state) ||
    !Array.isArray(state.latchedFailureReasons) ||
    !state.latchedFailureReasons.every((reason) =>
      isContinuityVerdictReason(reason)
    ) ||
    typeof state.before !== 'object' ||
    state.before === null ||
    typeof state.after !== 'object' ||
    state.after === null ||
    !isReloadAudit(state.reloadAudit) ||
    !isValidBaselineHandoffState(state)
  )
    return false
  return CONTINUITY_DOMAINS.every(
    (domain) =>
      isDomainSnapshot(state.before?.[domain], domain) &&
      isDomainSnapshot(state.after?.[domain], domain)
  )
}

export function sealCheckpoint(
  accountKey: Uint8Array,
  state: ContinuityCheckpointState,
  nonce: Uint8Array
): string {
  assertValidContinuityBinding({
    accountId: state.accountId,
    attemptId: state.attemptId,
    challenge: state.challenge,
    probeObjectToken: state.probeObjectToken,
    migrationVersion: state.migrationVersion,
  })
  const key = deriveCheckpointKey(accountKey)
  try {
    return sealJsonEnvelope(
      key,
      state,
      checkpointAad({
        accountId: state.accountId,
        attemptId: state.attemptId,
        challenge: state.challenge,
        probeObjectToken: state.probeObjectToken,
        migrationVersion: state.migrationVersion,
      }),
      nonce
    )
  } finally {
    zeroizeBytes(key)
  }
}

export function openCheckpoint(
  accountKey: Uint8Array,
  sealed: string,
  expected: CheckpointBinding
): ContinuityCheckpointState {
  assertValidContinuityBinding({
    accountId: expected.accountId,
    attemptId: expected.attemptId,
    challenge: expected.challenge,
    probeObjectToken: expected.probeObjectToken,
    migrationVersion: expected.migrationVersion,
  })
  const key = deriveCheckpointKey(accountKey)
  let parsed: unknown
  try {
    parsed = openJsonEnvelope<unknown>(key, sealed, checkpointAad(expected))
  } catch {
    throw new ContinuityCheckpointError(
      'decrypt',
      'Continuity checkpoint could not be decrypted'
    )
  } finally {
    zeroizeBytes(key)
  }
  const normalized = normalizeLegacyCheckpoint(parsed)
  if (!isValidCheckpoint(normalized))
    throw new ContinuityCheckpointError(
      'format',
      'Continuity checkpoint format is invalid'
    )
  if (
    normalized.accountId !== expected.accountId ||
    normalized.attemptId !== expected.attemptId ||
    normalized.challenge !== expected.challenge ||
    normalized.probeObjectToken !== expected.probeObjectToken ||
    normalized.migrationVersion !== expected.migrationVersion
  )
    throw new ContinuityCheckpointError(
      'binding_mismatch',
      'Continuity checkpoint binding mismatch'
    )
  return normalized
}

export function createEncryptedCheckpointRepository(deps: {
  store: CheckpointStore
  randomBytes: (length: number) => Uint8Array
}) {
  return {
    async load(
      accountKey: Uint8Array,
      binding: CheckpointBinding
    ): Promise<ContinuityCheckpointState | null> {
      assertValidContinuityBinding({
        accountId: binding.accountId,
        attemptId: binding.attemptId,
        challenge: binding.challenge,
        probeObjectToken: binding.probeObjectToken,
        migrationVersion: binding.migrationVersion,
      })
      const sealed = await deps.store.read(
        checkpointStorageKey(binding.accountId, binding.attemptId)
      )
      if (!sealed) return null
      return openCheckpoint(accountKey, sealed, binding)
    },

    async save(
      accountKey: Uint8Array,
      state: ContinuityCheckpointState
    ): Promise<void> {
      const sealed = sealCheckpoint(accountKey, state, deps.randomBytes(24))
      await deps.store.write(
        checkpointStorageKey(state.accountId, state.attemptId),
        sealed
      )
    },

    async clear(binding: Pick<CheckpointBinding, 'accountId' | 'attemptId'>) {
      if (typeof binding !== 'object' || binding === null) {
        throw new ContinuityBindingValidationError('Invalid checkpoint binding')
      }
      await deps.store.remove(
        checkpointStorageKey(binding.accountId, binding.attemptId)
      )
    },
  }
}

export type EncryptedCheckpointRepository = ReturnType<
  typeof createEncryptedCheckpointRepository
>

export function createMemoryCheckpointStore(): CheckpointStore & {
  rawEntries: () => Record<string, string>
} {
  const map = new Map<string, string>()
  return {
    lockScope: map,
    read: async (key) => map.get(key) ?? null,
    write: async (key, value) => {
      map.set(key, value)
    },
    remove: async (key) => {
      map.delete(key)
    },
    rawEntries: () => Object.fromEntries(map.entries()),
  }
}
