import {
  CONTINUITY_RECOVERY_HANDOFF_LIMITS,
  isContinuityRecoveryAttemptId,
  isContinuityRecoveryChallenge,
  isContinuityRecoveryKeyEpoch,
  isContinuityRecoveryKeyGeneration,
  isContinuityRecoveryProbeObjectToken,
} from '@shared/continuity/recoveryHandoff'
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
  type ContinuityAttemptBinding,
  type ContinuityBaselineHandoffMetadata,
  type ContinuityCheckpointState,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityFloorSnapshot,
  type ContinuityHandoffLineageEntry,
  type ContinuityPendingHandoff,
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
          lineage: state.baselineHandoff.lineage.map((entry) => ({
            attemptId: entry.attemptId,
            challenge: entry.challenge,
            probeObjectToken: entry.probeObjectToken,
            ...(Array.isArray(entry.skippedAttemptIds) &&
              entry.skippedAttemptIds.length > 0 && {
                skippedAttemptIds: entry.skippedAttemptIds,
              }),
          })),
          ...(Array.isArray(state.baselineHandoff.skippedAttemptIds) &&
            state.baselineHandoff.skippedAttemptIds.length > 0 && {
              skippedAttemptIds: state.baselineHandoff.skippedAttemptIds,
            }),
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
  return (
    typeof value === 'number' &&
    !Object.is(value, -0) &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
}

function isPositiveInt(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    !Object.is(value, -0) &&
    Number.isSafeInteger(value) &&
    value >= 1
  )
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

const MAX_SKIPPED_ATTEMPTS_PER_GAP =
  CONTINUITY_RECOVERY_HANDOFF_LIMITS.maxSkippedAttemptIds

const BASELINE_HANDOFF_REQUIRED_KEYS = [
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
] as const

const BASELINE_HANDOFF_ALLOWED_KEYS = new Set<string>([
  ...BASELINE_HANDOFF_REQUIRED_KEYS,
  'skippedAttemptIds',
])

const LINEAGE_ENTRY_REQUIRED_KEYS = [
  'attemptId',
  'challenge',
  'probeObjectToken',
] as const

const LINEAGE_ENTRY_ALLOWED_KEYS = new Set<string>([
  ...LINEAGE_ENTRY_REQUIRED_KEYS,
  'skippedAttemptIds',
])

const ATTEMPT_BINDING_KEYS = [
  'attemptId',
  'challenge',
  'probeObjectToken',
] as const

const PENDING_HANDOFF_KEYS = [
  'destination',
  'skippedAttemptIds',
  'sourceBeforeBaselineSeal',
  'targetKeyEpoch',
  'targetKeyGeneration',
] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function hasExactKeys(
  record: Record<string, unknown>,
  expectedKeys: readonly string[]
): boolean {
  const keys = Object.keys(record)
  if (keys.length !== expectedKeys.length) return false
  for (const key of expectedKeys) {
    if (!hasOwn(record, key)) return false
  }
  return true
}

function hasRequiredAndAllowedKeys(
  record: Record<string, unknown>,
  requiredKeys: readonly string[],
  allowedKeys: ReadonlySet<string>
): boolean {
  const keys = Object.keys(record)
  if (keys.length < requiredKeys.length || keys.length > allowedKeys.size) {
    return false
  }
  for (const key of requiredKeys) {
    if (!hasOwn(record, key)) return false
  }
  for (const key of keys) {
    if (!allowedKeys.has(key)) return false
  }
  return true
}

function isDensePlainArray(value: unknown): value is unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    return false
  }
  if (Object.keys(value).length !== value.length) {
    return false
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      return false
    }
  }
  return true
}

function isCanonicalSkippedAttemptIdList(value: unknown): value is string[] {
  if (!isDensePlainArray(value)) return false
  if (value.length > MAX_SKIPPED_ATTEMPTS_PER_GAP) return false
  for (let i = 0; i < value.length; i += 1) {
    if (!isContinuityRecoveryAttemptId(value[i])) {
      return false
    }
  }
  return true
}

function isCanonicalAttemptBinding(
  value: unknown
): value is ContinuityAttemptBinding {
  if (!isPlainObject(value) || !hasExactKeys(value, ATTEMPT_BINDING_KEYS)) {
    return false
  }
  return (
    isContinuityRecoveryAttemptId(value.attemptId) &&
    isContinuityRecoveryChallenge(value.challenge) &&
    isContinuityRecoveryProbeObjectToken(value.probeObjectToken) &&
    value.attemptId !== value.probeObjectToken &&
    value.attemptId !== value.challenge &&
    value.challenge !== value.probeObjectToken
  )
}

function isHandoffLineageEntry(
  value: unknown
): value is ContinuityHandoffLineageEntry {
  if (
    !isPlainObject(value) ||
    !hasRequiredAndAllowedKeys(
      value,
      LINEAGE_ENTRY_REQUIRED_KEYS,
      LINEAGE_ENTRY_ALLOWED_KEYS
    )
  ) {
    return false
  }
  if (
    hasOwn(value, 'skippedAttemptIds') &&
    !isCanonicalSkippedAttemptIdList(value.skippedAttemptIds)
  ) {
    return false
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
  if (
    !isPlainObject(value) ||
    !hasRequiredAndAllowedKeys(
      value,
      BASELINE_HANDOFF_REQUIRED_KEYS,
      BASELINE_HANDOFF_ALLOWED_KEYS
    )
  ) {
    return false
  }
  if (
    hasOwn(value, 'skippedAttemptIds') &&
    !isCanonicalSkippedAttemptIdList(value.skippedAttemptIds)
  ) {
    return false
  }
  const handoff = value as Partial<ContinuityBaselineHandoffMetadata>
  if (
    !isDensePlainArray(handoff.lineage) ||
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

function isPendingHandoff(value: unknown): value is ContinuityPendingHandoff {
  if (!isPlainObject(value) || !hasExactKeys(value, PENDING_HANDOFF_KEYS)) {
    return false
  }
  return (
    isCanonicalAttemptBinding(value.destination) &&
    isCanonicalSkippedAttemptIdList(value.skippedAttemptIds) &&
    typeof value.sourceBeforeBaselineSeal === 'string' &&
    value.sourceBeforeBaselineSeal.length > 0 &&
    isContinuityRecoveryKeyEpoch(value.targetKeyEpoch) &&
    isContinuityRecoveryKeyGeneration(value.targetKeyGeneration)
  )
}

type HandoffTokenSets = {
  attemptIds: Set<string>
  challenges: Set<string>
  probeObjectTokens: Set<string>
  skippedAttemptIds: Set<string>
}

function hasAnyTokenAlias(token: string, tokens: HandoffTokenSets): boolean {
  return (
    tokens.attemptIds.has(token) ||
    tokens.challenges.has(token) ||
    tokens.probeObjectTokens.has(token) ||
    tokens.skippedAttemptIds.has(token)
  )
}

function registerSkippedIds(
  ids: readonly string[] | undefined,
  tokens: HandoffTokenSets
): boolean {
  if (ids === undefined) return true
  for (const id of ids) {
    if (hasAnyTokenAlias(id, tokens)) {
      return false
    }
    tokens.skippedAttemptIds.add(id)
  }
  return true
}

function baselineHandoffCombinedDepth(
  handoff: ContinuityBaselineHandoffMetadata
): number {
  let depth = handoff.lineage.length + (handoff.skippedAttemptIds?.length ?? 0)
  for (const entry of handoff.lineage) {
    depth += entry.skippedAttemptIds?.length ?? 0
  }
  return depth
}

function isValidHandoffState(
  state: ContinuityCheckpointState,
  hasPendingHandoff: boolean
): boolean {
  const tokens: HandoffTokenSets = {
    attemptIds: new Set([state.attemptId]),
    challenges: new Set([state.challenge]),
    probeObjectTokens: new Set([state.probeObjectToken]),
    skippedAttemptIds: new Set(),
  }
  let currentCombinedDepth = 0

  if (state.baselineHandoff !== null) {
    if (!isBaselineHandoffMetadata(state.baselineHandoff)) return false
    const handoff = state.baselineHandoff
    if (
      state.beforeCommitted !== true ||
      typeof state.beforeBaselineSeal !== 'string' ||
      state.beforeBaselineSeal.length === 0 ||
      state.beforeBinding === null ||
      state.beforeFloor === null ||
      state.stage === 'before'
    ) {
      return false
    }
    for (const entry of handoff.lineage) {
      if (
        entry.attemptId === entry.probeObjectToken ||
        entry.attemptId === entry.challenge ||
        entry.challenge === entry.probeObjectToken ||
        hasAnyTokenAlias(entry.attemptId, tokens) ||
        hasAnyTokenAlias(entry.challenge, tokens) ||
        hasAnyTokenAlias(entry.probeObjectToken, tokens)
      ) {
        return false
      }
      tokens.attemptIds.add(entry.attemptId)
      tokens.challenges.add(entry.challenge)
      tokens.probeObjectTokens.add(entry.probeObjectToken)
    }
    for (const entry of handoff.lineage) {
      if (!registerSkippedIds(entry.skippedAttemptIds, tokens)) {
        return false
      }
    }
    if (!registerSkippedIds(handoff.skippedAttemptIds, tokens)) {
      return false
    }
    currentCombinedDepth = baselineHandoffCombinedDepth(handoff)
    if (currentCombinedDepth > MAX_HANDOFF_LINEAGE_DEPTH) {
      return false
    }
    if (
      handoff.sourceBeforeBaselineSeal === state.beforeBaselineSeal ||
      handoff.originBeforeBaselineSeal === state.beforeBaselineSeal ||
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
  }

  if (state.baselineHandoff !== null || hasPendingHandoff) {
    if (
      state.attemptId === state.probeObjectToken ||
      state.attemptId === state.challenge ||
      state.challenge === state.probeObjectToken ||
      state.beforeBaselineSeal !== computeBeforeBaselineSeal(state)
    ) {
      return false
    }
  }
  if (!hasPendingHandoff) return true

  if (!isPendingHandoff(state.pendingHandoff)) return false
  const pending = state.pendingHandoff

  if (
    state.beforeCommitted !== true ||
    typeof state.beforeBaselineSeal !== 'string' ||
    state.beforeBaselineSeal.length === 0 ||
    state.beforeBinding === null ||
    state.beforeFloor === null ||
    state.stage === 'before' ||
    state.beforeBinding.accountId !== state.accountId ||
    !state.beforeBinding.sessionAccepted ||
    state.beforeFloor.serverMode !== 'dual_or_current' ||
    state.beforeBinding.floor.serverMode !== 'dual_or_current' ||
    state.beforeFloor.committedProtocolFloor >= REQUIRED_POSTCOMMIT_FLOOR ||
    state.beforeBinding.floor.committedProtocolFloor >=
      REQUIRED_POSTCOMMIT_FLOOR ||
    state.beforeBinding.sessionProtocolVersion >=
      REQUIRED_POSTCOMMIT_PROTOCOL_VERSION ||
    !CONTINUITY_DOMAINS.every(
      (domain) =>
        state.before[domain].status === 'complete' &&
        !state.before[domain].truncated
    )
  ) {
    return false
  }

  if (pending.sourceBeforeBaselineSeal !== state.beforeBaselineSeal) {
    return false
  }

  if (
    pending.targetKeyEpoch < state.beforeFloor.keyEpoch ||
    pending.targetKeyGeneration < state.beforeFloor.keyGeneration ||
    pending.targetKeyEpoch < state.beforeBinding.keyEpoch ||
    pending.targetKeyGeneration < state.beforeBinding.keyGeneration ||
    pending.targetKeyEpoch < state.beforeBinding.floor.keyEpoch ||
    pending.targetKeyGeneration < state.beforeBinding.floor.keyGeneration
  ) {
    return false
  }

  if (
    state.baselineHandoff !== null &&
    (pending.targetKeyEpoch < state.baselineHandoff.targetKeyEpoch ||
      pending.targetKeyGeneration < state.baselineHandoff.targetKeyGeneration)
  ) {
    return false
  }

  const dest = pending.destination
  if (
    hasAnyTokenAlias(dest.attemptId, tokens) ||
    hasAnyTokenAlias(dest.challenge, tokens) ||
    hasAnyTokenAlias(dest.probeObjectToken, tokens)
  ) {
    return false
  }
  tokens.attemptIds.add(dest.attemptId)
  tokens.challenges.add(dest.challenge)
  tokens.probeObjectTokens.add(dest.probeObjectToken)

  if (!registerSkippedIds(pending.skippedAttemptIds, tokens)) {
    return false
  }

  if (
    currentCombinedDepth + 1 + pending.skippedAttemptIds.length >
    MAX_HANDOFF_LINEAGE_DEPTH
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
  if (hasOwn(record, 'pendingHandoff')) {
    return value
  }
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
  if (!isPlainObject(value)) return false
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
    !isReloadAudit(state.reloadAudit)
  )
    return false
  if (
    !CONTINUITY_DOMAINS.every(
      (domain) =>
        isDomainSnapshot(state.before?.[domain], domain) &&
        isDomainSnapshot(state.after?.[domain], domain)
    )
  )
    return false
  return isValidHandoffState(
    state as ContinuityCheckpointState,
    hasOwn(value, 'pendingHandoff')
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
