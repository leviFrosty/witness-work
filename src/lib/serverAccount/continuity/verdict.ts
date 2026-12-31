import type { ComparisonSummary } from '@/lib/serverAccount/continuity/compare'
import {
  isValidAttemptId,
  isValidChallenge,
} from '@/lib/serverAccount/continuity/crypto'
import {
  CONTINUITY_DOMAINS,
  CONTINUITY_MIGRATION_VERSION,
  CONTINUITY_SCHEMA_VERSION,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityProbeOutcome,
  type ContinuityRecoveryMethod,
  type ContinuityVerdictReason,
  type ContinuityVerdictStatus,
  type DomainVerdictCounts,
  type DomainVerdictStatus,
  type ExportedContinuityVerdict,
  type ProbeCleanupStatus,
  type RecoveryCredentialChecks,
} from '@/lib/serverAccount/continuity/types'

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'v',
  'migrationVersion',
  'attemptId',
  'challenge',
  'deviceMode',
  'verdict',
  'commitEligible',
  'completedAt',
  'keyEpoch',
  'keyGeneration',
  'freshSessionReloadVerified',
  'freshKeyReloadVerified',
  'keyFloorPreserved',
  'protocolFloorPreserved',
  'postcommitProtocolVerified',
  'postcommitFloorCommitted',
  'serverFloorCompatible',
  'domains',
  'probe',
  'recovery',
  'reasons',
])

const ALLOWED_DOMAIN_COUNT_KEYS = new Set([
  'status',
  'checkedCount',
  'matchedCount',
  'concurrentCount',
  'preExistingUnreadableCount',
  'preExistingMissingCount',
  'recoveredUnreadableCount',
  'expectedCleanDeviceOmissionCount',
  'missingContentCount',
  'changedContentCount',
  'missingAttachmentCount',
  'changedAttachmentCount',
  'missingPermissionCount',
  'changedPermissionCount',
  'newlyUnreadableCount',
  'revisionRegressionCount',
])

const ALLOWED_PROBE_KEYS = new Set([
  'status',
  'cleanup',
  'objectGeneration',
  'checksumMatched',
  'cleanupConfirmed',
])

const ALLOWED_RECOVERY_KEYS = new Set([
  'recoveryKeyVerified',
  'passkeyWrapVerified',
  'deviceApprovalVerified',
  'keyHistoryVerified',
  'cleanDeviceFreshRecoveryVerified',
  'cleanDeviceRecoveryMethod',
])

const ALLOWED_RECOVERY_METHODS = new Set<ContinuityRecoveryMethod>([
  'recovery_key',
  'passkey_prf',
  'device_approval',
])

const ALLOWED_VERDICT_STATUSES = new Set<ContinuityVerdictStatus>([
  'pass',
  'fail',
  'pending_reconcile',
  'incomplete',
  'pre_existing_issue',
])

const ALLOWED_DOMAIN_STATUSES = new Set<DomainVerdictStatus>([
  'pass',
  'fail',
  'pending_reconcile',
  'incomplete',
  'pre_existing_issue',
])

const ALLOWED_DEVICE_MODES = new Set<ContinuityDeviceMode>([
  'clean_device_restore',
  'returning_device',
])

const ALLOWED_CLEANUP_STATUSES = new Set<ProbeCleanupStatus>([
  'cleaned',
  'cleanup_failed',
  'not_created',
])

const ALLOWED_REASONS = new Set<ContinuityVerdictReason>([
  'pre_existing_issue',
  'missing_before_baseline',
  'incomplete_before_baseline',
  'baseline_tampered',
  'missing_content',
  'changed_content',
  'missing_attachment',
  'changed_attachment',
  'missing_permission',
  'changed_permission',
  'removed_member_reappeared',
  'newly_unreadable',
  'changed_ciphertext_still_unreadable',
  'revision_regression',
  'concurrent_change_pending',
  'incomplete_domain',
  'truncated_inventory',
  'fresh_session_reload_unverified',
  'fresh_key_reload_unverified',
  'plaintext_cache_detected',
  'cached_key_detected',
  'probe_failed',
  'probe_cleanup_failed',
  'probe_incomplete',
  'epoch_floor_reduced',
  'key_generation_mismatch',
  'unexpected_key_generation_advance',
  'account_binding_mismatch',
  'invalid_session_metadata',
  'protocol_floor_reduced',
  'postcommit_protocol_not_v2',
  'postcommit_floor_not_committed',
  'postcommit_session_unaccepted',
  'old_only_server_forbidden',
  'recovery_credential_failed',
  'clean_device_recovery_unverified',
  'checkpoint_binding_mismatch',
  'invalid_attempt_binding',
])

export function isContinuityVerdictReason(
  value: unknown
): value is ContinuityVerdictReason {
  return (
    typeof value === 'string' &&
    ALLOWED_REASONS.has(value as ContinuityVerdictReason)
  )
}

const HARD_FAILURE_REASONS = new Set<ContinuityVerdictReason>([
  'baseline_tampered',
  'missing_content',
  'changed_content',
  'missing_attachment',
  'changed_attachment',
  'missing_permission',
  'changed_permission',
  'removed_member_reappeared',
  'newly_unreadable',
  'changed_ciphertext_still_unreadable',
  'revision_regression',
  'plaintext_cache_detected',
  'cached_key_detected',
  'probe_failed',
  'probe_cleanup_failed',
  'epoch_floor_reduced',
  'key_generation_mismatch',
  'account_binding_mismatch',
  'invalid_session_metadata',
  'protocol_floor_reduced',
  'postcommit_protocol_not_v2',
  'postcommit_floor_not_committed',
  'postcommit_session_unaccepted',
  'old_only_server_forbidden',
  'recovery_credential_failed',
  'clean_device_recovery_unverified',
  'checkpoint_binding_mismatch',
  'invalid_attempt_binding',
])

const INCOMPLETE_REASONS = new Set<ContinuityVerdictReason>([
  'missing_before_baseline',
  'incomplete_before_baseline',
  'incomplete_domain',
  'truncated_inventory',
  'fresh_session_reload_unverified',
  'fresh_key_reload_unverified',
  'probe_incomplete',
])

export class UnsafeVerdictExportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeVerdictExportError'
  }
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isNullableNonNegativeInt(value: unknown): value is number | null {
  return value === null || isNonNegativeInt(value)
}

function isNullablePositiveInt(value: unknown): value is number | null {
  return value === null || isPositiveInt(value)
}

function assertExactKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>
): void {
  const keys = Object.keys(record)
  for (const key of keys) {
    if (!allowed.has(key)) {
      throw new UnsafeVerdictExportError(
        'Unexpected field in continuity verdict'
      )
    }
  }
  if (keys.length !== allowed.size) {
    throw new UnsafeVerdictExportError(
      'Missing required field in continuity verdict'
    )
  }
}

function assertDomainCounts(
  value: unknown
): asserts value is DomainVerdictCounts {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new UnsafeVerdictExportError('Invalid domain counts in verdict')
  }
  const record = value as Record<string, unknown>
  assertExactKeys(record, ALLOWED_DOMAIN_COUNT_KEYS)
  if (!ALLOWED_DOMAIN_STATUSES.has(record.status as DomainVerdictStatus)) {
    throw new UnsafeVerdictExportError('Invalid domain status in verdict')
  }
  for (const key of ALLOWED_DOMAIN_COUNT_KEYS) {
    if (key === 'status') continue
    if (!isNonNegativeInt(record[key])) {
      throw new UnsafeVerdictExportError('Invalid numeric count in verdict')
    }
  }
}

export function assertSafeContinuityVerdict(
  value: unknown
): asserts value is ExportedContinuityVerdict {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new UnsafeVerdictExportError('Verdict must be an object')
  }
  const record = value as Record<string, unknown>
  assertExactKeys(record, ALLOWED_TOP_LEVEL_KEYS)

  if (record.v !== CONTINUITY_SCHEMA_VERSION) {
    throw new UnsafeVerdictExportError('Unsupported verdict schema version')
  }
  if (record.migrationVersion !== CONTINUITY_MIGRATION_VERSION) {
    throw new UnsafeVerdictExportError('Unsupported migrationVersion')
  }
  if (!isValidAttemptId(record.attemptId)) {
    throw new UnsafeVerdictExportError('Invalid attemptId format')
  }
  if (!isValidChallenge(record.challenge)) {
    throw new UnsafeVerdictExportError('Invalid challenge format')
  }
  if (!ALLOWED_DEVICE_MODES.has(record.deviceMode as ContinuityDeviceMode)) {
    throw new UnsafeVerdictExportError('Invalid deviceMode')
  }
  if (
    !ALLOWED_VERDICT_STATUSES.has(record.verdict as ContinuityVerdictStatus)
  ) {
    throw new UnsafeVerdictExportError('Invalid verdict status')
  }
  if (typeof record.commitEligible !== 'boolean') {
    throw new UnsafeVerdictExportError('Invalid commitEligible flag')
  }
  if (record.commitEligible !== (record.verdict === 'pass')) {
    throw new UnsafeVerdictExportError('Inconsistent commitEligible flag')
  }
  if (!isNonNegativeInt(record.completedAt)) {
    throw new UnsafeVerdictExportError('Invalid completedAt timestamp')
  }
  if (
    !isNullableNonNegativeInt(record.keyEpoch) ||
    !isNullablePositiveInt(record.keyGeneration)
  ) {
    throw new UnsafeVerdictExportError('Invalid key epoch or generation')
  }
  for (const flag of [
    'freshSessionReloadVerified',
    'freshKeyReloadVerified',
    'keyFloorPreserved',
    'protocolFloorPreserved',
    'postcommitProtocolVerified',
    'postcommitFloorCommitted',
    'serverFloorCompatible',
  ] as const) {
    if (typeof record[flag] !== 'boolean') {
      throw new UnsafeVerdictExportError('Invalid boolean flag in verdict')
    }
  }

  if (
    typeof record.domains !== 'object' ||
    record.domains === null ||
    Array.isArray(record.domains)
  ) {
    throw new UnsafeVerdictExportError('Invalid domains map in verdict')
  }
  const domains = record.domains as Record<string, unknown>
  assertExactKeys(domains, new Set(CONTINUITY_DOMAINS))
  for (const domain of CONTINUITY_DOMAINS) {
    assertDomainCounts(domains[domain])
  }

  if (
    typeof record.probe !== 'object' ||
    record.probe === null ||
    Array.isArray(record.probe)
  ) {
    throw new UnsafeVerdictExportError('Invalid probe summary in verdict')
  }
  const probe = record.probe as Record<string, unknown>
  assertExactKeys(probe, ALLOWED_PROBE_KEYS)
  if (
    probe.status !== 'pass' &&
    probe.status !== 'fail' &&
    probe.status !== 'incomplete'
  ) {
    throw new UnsafeVerdictExportError('Invalid probe status in verdict')
  }
  if (!ALLOWED_CLEANUP_STATUSES.has(probe.cleanup as ProbeCleanupStatus)) {
    throw new UnsafeVerdictExportError('Invalid probe cleanup status')
  }
  if (!isNullablePositiveInt(probe.objectGeneration)) {
    throw new UnsafeVerdictExportError('Invalid probe objectGeneration')
  }
  if (
    typeof probe.checksumMatched !== 'boolean' ||
    typeof probe.cleanupConfirmed !== 'boolean'
  ) {
    throw new UnsafeVerdictExportError('Invalid probe verification flags')
  }

  if (
    typeof record.recovery !== 'object' ||
    record.recovery === null ||
    Array.isArray(record.recovery)
  ) {
    throw new UnsafeVerdictExportError('Invalid recovery summary in verdict')
  }
  const recovery = record.recovery as Record<string, unknown>
  assertExactKeys(recovery, ALLOWED_RECOVERY_KEYS)
  for (const key of ALLOWED_RECOVERY_KEYS) {
    const entry = recovery[key]
    if (key === 'cleanDeviceRecoveryMethod') {
      if (
        entry !== null &&
        !ALLOWED_RECOVERY_METHODS.has(entry as ContinuityRecoveryMethod)
      ) {
        throw new UnsafeVerdictExportError(
          'Invalid cleanDeviceRecoveryMethod in verdict'
        )
      }
      continue
    }
    if (entry !== null && typeof entry !== 'boolean') {
      throw new UnsafeVerdictExportError('Invalid recovery field in verdict')
    }
  }

  if (!Array.isArray(record.reasons)) {
    throw new UnsafeVerdictExportError('Invalid reasons list in verdict')
  }
  for (const reason of record.reasons) {
    if (!ALLOWED_REASONS.has(reason as ContinuityVerdictReason)) {
      throw new UnsafeVerdictExportError('Invalid continuity verdict reason')
    }
  }
}

export function verifyVerdictBinding(
  verdict: unknown,
  expected: {
    attemptId: string
    challenge: string
    migrationVersion?: typeof CONTINUITY_MIGRATION_VERSION
    keyEpoch?: number
    keyGeneration?: number
  }
): verdict is ExportedContinuityVerdict {
  assertSafeContinuityVerdict(verdict)
  const expectedMigrationVersion =
    expected.migrationVersion ?? CONTINUITY_MIGRATION_VERSION
  if (
    verdict.attemptId !== expected.attemptId ||
    verdict.challenge !== expected.challenge ||
    verdict.migrationVersion !== expectedMigrationVersion
  ) {
    return false
  }
  if (
    expected.keyEpoch !== undefined &&
    verdict.keyEpoch !== expected.keyEpoch
  ) {
    return false
  }
  if (
    expected.keyGeneration !== undefined &&
    verdict.keyGeneration !== expected.keyGeneration
  ) {
    return false
  }
  return true
}

export function buildContinuityVerdict(input: {
  attemptId: string
  challenge: string
  migrationVersion?: typeof CONTINUITY_MIGRATION_VERSION
  deviceMode: ContinuityDeviceMode
  completedAt: number
  keyEpoch: number | null
  keyGeneration: number | null
  comparison: ComparisonSummary
  probe: ContinuityProbeOutcome | null
  recovery: RecoveryCredentialChecks | undefined
  cleanDeviceFreshRecoveryVerified: boolean | null
  cleanDeviceRecoveryMethod?: ContinuityRecoveryMethod | null
  freshSessionReloadVerified: boolean
  freshKeyReloadVerified: boolean
  plaintextCacheBypassed: boolean
  cachedKeyDetected?: boolean
  extraReasons?: readonly ContinuityVerdictReason[]
}): ExportedContinuityVerdict {
  const migrationVersion =
    input.migrationVersion ?? CONTINUITY_MIGRATION_VERSION
  const reasons = new Set<ContinuityVerdictReason>(input.comparison.reasons)
  for (const reason of input.extraReasons ?? []) reasons.add(reason)

  if (!input.freshSessionReloadVerified) {
    reasons.add('fresh_session_reload_unverified')
  }
  if (!input.freshKeyReloadVerified) {
    reasons.add('fresh_key_reload_unverified')
  }
  if (!input.plaintextCacheBypassed) {
    reasons.add('plaintext_cache_detected')
  }
  if (input.cachedKeyDetected) {
    reasons.add('cached_key_detected')
  }

  const probeSummary = input.probe
    ? {
        status: input.probe.status,
        cleanup: input.probe.cleanup,
        objectGeneration: input.probe.objectGeneration,
        checksumMatched: input.probe.checksumMatched,
        cleanupConfirmed: input.probe.cleanupConfirmed,
      }
    : {
        status: 'incomplete' as const,
        cleanup: 'not_created' as const,
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: false,
      }

  const haltedForReconciliation = reasons.has(
    'unexpected_key_generation_advance'
  )

  if (!input.probe || input.probe.status === 'incomplete') {
    if (!haltedForReconciliation) {
      reasons.add('probe_incomplete')
    }
  } else if (input.probe.status === 'fail') {
    reasons.add(
      input.probe.cleanup === 'cleanup_failed'
        ? 'probe_cleanup_failed'
        : 'probe_failed'
    )
  } else if (
    input.probe.cleanup !== 'cleaned' ||
    !input.probe.cleanupConfirmed
  ) {
    reasons.add('probe_cleanup_failed')
  } else if (
    !input.probe.checksumMatched ||
    !isPositiveInt(input.probe.objectGeneration)
  ) {
    reasons.add('probe_failed')
  }

  const domainStatuses = CONTINUITY_DOMAINS.map(
    (domain) => input.comparison.domains[domain].status
  )
  const hasPreExisting = CONTINUITY_DOMAINS.some((domain) => {
    const counts = input.comparison.domains[domain]
    return (
      counts.preExistingUnreadableCount > 0 ||
      counts.preExistingMissingCount > 0 ||
      counts.recoveredUnreadableCount > 0
    )
  })
  if (hasPreExisting) reasons.add('pre_existing_issue')

  let verdict: ContinuityVerdictStatus = 'pass'
  if (
    domainStatuses.includes('fail') ||
    probeSummary.status === 'fail' ||
    probeSummary.cleanup === 'cleanup_failed' ||
    [...reasons].some((reason) => HARD_FAILURE_REASONS.has(reason))
  ) {
    verdict = 'fail'
  } else if (
    domainStatuses.includes('incomplete') ||
    (!haltedForReconciliation &&
      (probeSummary.status === 'incomplete' ||
        probeSummary.cleanup !== 'cleaned')) ||
    [...reasons].some((reason) => INCOMPLETE_REASONS.has(reason))
  ) {
    verdict = 'incomplete'
  } else if (
    domainStatuses.includes('pending_reconcile') ||
    reasons.has('concurrent_change_pending') ||
    haltedForReconciliation
  ) {
    verdict = 'pending_reconcile'
  } else if (
    domainStatuses.includes('pre_existing_issue') ||
    reasons.has('pre_existing_issue')
  ) {
    verdict = 'pre_existing_issue'
  }

  const exported: ExportedContinuityVerdict = {
    v: CONTINUITY_SCHEMA_VERSION,
    migrationVersion,
    attemptId: input.attemptId,
    challenge: input.challenge,
    deviceMode: input.deviceMode,
    verdict,
    commitEligible: verdict === 'pass',
    completedAt: input.completedAt,
    keyEpoch: input.keyEpoch,
    keyGeneration: input.keyGeneration,
    freshSessionReloadVerified: input.freshSessionReloadVerified,
    freshKeyReloadVerified: input.freshKeyReloadVerified,
    keyFloorPreserved: input.comparison.keyFloorPreserved,
    protocolFloorPreserved: input.comparison.protocolFloorPreserved,
    postcommitProtocolVerified: input.comparison.postcommitProtocolVerified,
    postcommitFloorCommitted: input.comparison.postcommitFloorCommitted,
    serverFloorCompatible: input.comparison.serverFloorCompatible,
    domains: Object.fromEntries(
      CONTINUITY_DOMAINS.map((domain) => [
        domain,
        { ...input.comparison.domains[domain] },
      ])
    ) as Record<ContinuityDomain, DomainVerdictCounts>,
    probe: probeSummary,
    recovery: {
      recoveryKeyVerified: input.recovery?.recoveryKeyVerified ?? null,
      passkeyWrapVerified: input.recovery?.passkeyWrapVerified ?? null,
      deviceApprovalVerified: input.recovery?.deviceApprovalVerified ?? null,
      keyHistoryVerified: input.recovery?.keyHistoryVerified ?? null,
      cleanDeviceFreshRecoveryVerified:
        input.deviceMode === 'clean_device_restore'
          ? (input.cleanDeviceFreshRecoveryVerified ?? false)
          : null,
      cleanDeviceRecoveryMethod:
        input.deviceMode === 'clean_device_restore'
          ? (input.cleanDeviceRecoveryMethod ?? null)
          : null,
    },
    reasons: [...reasons].sort(),
  }

  assertSafeContinuityVerdict(exported)
  return exported
}
