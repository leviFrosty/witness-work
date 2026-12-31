import type { KeyHistory } from '@/lib/serverAccount/keyHistory'

export const CONTINUITY_SCHEMA_VERSION = 1

export const CONTINUITY_MIGRATION_VERSION = 2

export const REQUIRED_POSTCOMMIT_PROTOCOL_VERSION = 2

export const REQUIRED_POSTCOMMIT_FLOOR = 2

export const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export const ATTEMPT_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{24,96}$/

export const PROBE_OBJECT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

export type ContinuityDeviceMode = 'clean_device_restore' | 'returning_device'

export type ContinuityPhase = 'before' | 'after'

export type ContinuityAuthoritativePhase = 'precommit' | 'postcommit'

export type ContinuityDomain =
  | 'backup'
  | 'sync'
  | 'photos'
  | 'shared'
  | 'recovery'

export const CONTINUITY_DOMAINS: readonly ContinuityDomain[] = [
  'backup',
  'sync',
  'photos',
  'shared',
  'recovery',
]

export type ContinuityItemKind =
  | 'content'
  | 'attachment'
  | 'permission'
  | 'credential'

export type ContinuityItemScope = 'remote' | 'local_unsynced'

export type ContinuityItemStatus = 'readable' | 'unreadable' | 'missing'

export type UnreadableReason =
  | 'decrypt'
  | 'format'
  | 'contents'
  | 'newer'
  | 'key'
  | 'meta'
  | 'not_found'
  | 'unknown'

export type ContinuityKeySource = 'current' | 'history' | 'password' | 'none'

export type ContinuityRecoveryMethod =
  | 'recovery_key'
  | 'passkey_prf'
  | 'device_approval'

export type SessionKeyProvenance =
  | 'fresh_recovery_key'
  | 'fresh_passkey_unwrap'
  | 'fresh_device_approval'
  | 'device_keystore'
  | 'cached'

export type PermissionSummary = {
  ownerId: string
  selfMemberId: string
  selfRole: string | null
  selfScopes: string[] | null
  memberIds: string[]
  memberEntries: string[]
  pendingInviteIds: string[]
  inviteEntries: string[]
  removedMemberIds: string[]
  holderScopes: string[]
  activeLinkIds: string[]
  linkEntries: string[]
  pendingTransfer: string | null
  epoch: number
  rekeyNeeded: boolean
}

export type ContinuityInventoryItem = {
  itemId: string
  domain: ContinuityDomain
  kind: ContinuityItemKind
  scope: ContinuityItemScope
  revision: string
  revisionOrder: number | null
  status: ContinuityItemStatus
  contentDigest: string | null
  ciphertextDigest: string | null
  unreadableReason?: UnreadableReason
  keySource?: ContinuityKeySource
  permissionSummary?: PermissionSummary
  sizeBytes?: number
}

export type DomainCaptureStatus =
  | 'pending'
  | 'in_progress'
  | 'complete'
  | 'failed'

export type DomainInventorySnapshot = {
  domain: ContinuityDomain
  status: DomainCaptureStatus
  cursor: string | null
  truncated: boolean
  items: ContinuityInventoryItem[]
  completedAt: number | null
  errorCode: string | null
  credentialChecks?: RecoveryCredentialChecks
}

export type RecoveryCredentialChecks = {
  recoveryKeyVerified: boolean | null
  passkeyWrapVerified: boolean | null
  deviceApprovalVerified: boolean | null
  keyHistoryVerified: boolean | null
  keyEpoch: number | null
  protocolFloor: number | null
  serverCapabilities: readonly string[] | null
}

export type ContinuityFloorSnapshot = {
  keyEpoch: number
  keyGeneration: number
  protocolFloor: number
  committedProtocolFloor: number
  serverMode: 'dual_or_current' | 'old_only'
}

export type SessionIdentityBinding = {
  accountId: string
  keyEpoch: number
  keyGeneration: number
  keyIdentityDigest: string
  sessionProtocolVersion: number
  sessionAccepted: boolean
  floor: ContinuityFloorSnapshot
}

export type ItemComparisonOutcome =
  | 'matched'
  | 'pre_existing_unreadable'
  | 'pre_existing_missing'
  | 'recovered_unreadable'
  | 'concurrent_change'
  | 'expected_clean_device_omission'
  | 'missing_content'
  | 'changed_content'
  | 'missing_attachment'
  | 'changed_attachment'
  | 'missing_permission'
  | 'changed_permission'
  | 'removed_member_reappeared'
  | 'newly_unreadable'
  | 'changed_ciphertext_still_unreadable'
  | 'revision_regression'
  | 'credential_failed'

export type ItemComparisonRecord = {
  itemId: string
  domain: ContinuityDomain
  kind: ContinuityItemKind
  scope: ContinuityItemScope
  outcome: ItemComparisonOutcome
  beforeRevision: string | null
  afterRevision: string | null
}

export type DomainVerdictStatus =
  | 'pass'
  | 'fail'
  | 'pending_reconcile'
  | 'incomplete'
  | 'pre_existing_issue'

export type DomainVerdictCounts = {
  status: DomainVerdictStatus
  checkedCount: number
  matchedCount: number
  concurrentCount: number
  preExistingUnreadableCount: number
  preExistingMissingCount: number
  recoveredUnreadableCount: number
  expectedCleanDeviceOmissionCount: number
  missingContentCount: number
  changedContentCount: number
  missingAttachmentCount: number
  changedAttachmentCount: number
  missingPermissionCount: number
  changedPermissionCount: number
  newlyUnreadableCount: number
  revisionRegressionCount: number
}

export type ProbeCleanupStatus = 'cleaned' | 'cleanup_failed' | 'not_created'

export type ContinuityProbeRecoveryStatus =
  | 'none'
  | 'cleanup_pending'
  | 'fresh_recovery_attempt_required'

export type ContinuityProbeRecoveryState = {
  status: ContinuityProbeRecoveryStatus
  requiresFreshAttempt: boolean
  cleanedAt: number | null
}

export type ContinuityProbeOutcome = {
  status: 'pass' | 'fail' | 'incomplete'
  cleanup: ProbeCleanupStatus
  objectGeneration: number | null
  checksumMatched: boolean
  cleanupConfirmed: boolean
  reason:
    | 'ok'
    | 'put_failed'
    | 'read_reload_failed'
    | 'read_reload_rejected'
    | 'get_failed'
    | 'not_found'
    | 'generation_mismatch'
    | 'decrypt_failed'
    | 'mismatch'
    | 'cleanup_failed'
    | 'recovery_attempt_required'
    | 'skipped'
}

export type ContinuityVerdictStatus =
  | 'pass'
  | 'fail'
  | 'pending_reconcile'
  | 'incomplete'
  | 'pre_existing_issue'

export type ContinuityVerdictReason =
  | 'pre_existing_issue'
  | 'missing_before_baseline'
  | 'incomplete_before_baseline'
  | 'baseline_tampered'
  | 'missing_content'
  | 'changed_content'
  | 'missing_attachment'
  | 'changed_attachment'
  | 'missing_permission'
  | 'changed_permission'
  | 'removed_member_reappeared'
  | 'newly_unreadable'
  | 'changed_ciphertext_still_unreadable'
  | 'revision_regression'
  | 'concurrent_change_pending'
  | 'incomplete_domain'
  | 'truncated_inventory'
  | 'fresh_session_reload_unverified'
  | 'fresh_key_reload_unverified'
  | 'plaintext_cache_detected'
  | 'cached_key_detected'
  | 'probe_failed'
  | 'probe_cleanup_failed'
  | 'probe_incomplete'
  | 'epoch_floor_reduced'
  | 'key_generation_mismatch'
  | 'unexpected_key_generation_advance'
  | 'account_binding_mismatch'
  | 'invalid_session_metadata'
  | 'protocol_floor_reduced'
  | 'postcommit_protocol_not_v2'
  | 'postcommit_floor_not_committed'
  | 'postcommit_session_unaccepted'
  | 'old_only_server_forbidden'
  | 'recovery_credential_failed'
  | 'clean_device_recovery_unverified'
  | 'checkpoint_binding_mismatch'
  | 'invalid_attempt_binding'

export type ExportedContinuityVerdict = {
  v: typeof CONTINUITY_SCHEMA_VERSION
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  attemptId: string
  challenge: string
  deviceMode: ContinuityDeviceMode
  verdict: ContinuityVerdictStatus
  commitEligible: boolean
  completedAt: number
  keyEpoch: number | null
  keyGeneration: number | null
  freshSessionReloadVerified: boolean
  freshKeyReloadVerified: boolean
  keyFloorPreserved: boolean
  protocolFloorPreserved: boolean
  postcommitProtocolVerified: boolean
  postcommitFloorCommitted: boolean
  serverFloorCompatible: boolean
  domains: Record<ContinuityDomain, DomainVerdictCounts>
  probe: {
    status: ContinuityProbeOutcome['status']
    cleanup: ProbeCleanupStatus
    objectGeneration: number | null
    checksumMatched: boolean
    cleanupConfirmed: boolean
  }
  recovery: {
    recoveryKeyVerified: boolean | null
    passkeyWrapVerified: boolean | null
    deviceApprovalVerified: boolean | null
    keyHistoryVerified: boolean | null
    cleanDeviceFreshRecoveryVerified: boolean | null
    cleanDeviceRecoveryMethod: ContinuityRecoveryMethod | null
  }
  reasons: ContinuityVerdictReason[]
}

export type FreshReloadContext = {
  accountId: string
  attemptId: string
  challenge: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  phase: ContinuityPhase | 'probe' | 'resume' | 'handoff'
  reloadSequence: number
}

export type LoadedContinuitySession = {
  accountId: string
  accountKey: Uint8Array
  keyEpoch: number
  keyGeneration: number
  keyHistory: KeyHistory | null
  sessionId: string
  sessionProtocolVersion: number
  sessionAccepted: boolean
  keyProvenance: SessionKeyProvenance
  usedCachedKey: boolean
  freshSessionReload: boolean
  freshKeyReload: boolean
  plaintextCacheBypassed: boolean
  floor: ContinuityFloorSnapshot
  dispose?: () => void
}

export type ContinuitySessionKeyLoader = {
  loadFresh: (context: FreshReloadContext) => Promise<LoadedContinuitySession>
}

export type ContinuityAdapterContext = {
  accountId: string
  accountKey: Uint8Array
  keyEpoch: number
  keyHistory: KeyHistory | null
  phase: ContinuityPhase
  deviceMode: ContinuityDeviceMode
  cursor: string | null
  existingItems: readonly ContinuityInventoryItem[]
}

export type ContinuityAdapterPage = {
  items: ContinuityInventoryItem[]
  nextCursor: string | null
  done: boolean
  credentialChecks?: RecoveryCredentialChecks
}

export type ContinuityDomainAdapter = {
  readonly domain: ContinuityDomain
  capture: (context: ContinuityAdapterContext) => Promise<ContinuityAdapterPage>
}

export type ContinuityProbeRecord = {
  blob: Uint8Array
  etag?: string
  objectGeneration?: number
}

export type ContinuityProbePutResult = {
  objectGeneration: number
  etag?: string
}

export type ContinuityProbeSessionContext = {
  sessionId: string
  attemptId: string
  challenge: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  probeObjectToken: string
  objectGeneration?: number
}

export type ContinuityProbeReadContext = ContinuityProbeSessionContext

export type ContinuityProbePort = {
  put: (
    handle: string,
    blob: Uint8Array,
    metadata: {
      attemptId: string
      challenge: string
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      probeObjectToken: string
      sessionId?: string
    }
  ) => Promise<ContinuityProbePutResult>
  get: (
    handle: string,
    context?: ContinuityProbeSessionContext
  ) => Promise<ContinuityProbeRecord | null>
  delete: (
    handle: string,
    context?: ContinuityProbeSessionContext
  ) => Promise<void>
}

export type CheckpointStoreLockScope = string | object

export type CheckpointStore = {
  read: (key: string) => Promise<string | null>
  write: (key: string, value: string) => Promise<void>
  remove: (key: string) => Promise<void>
  readonly lockScope?: CheckpointStoreLockScope
}

export type ContinuityReloadAudit = {
  beforeReloadCount: number
  afterReloadCount: number
  probeReloadCount: number
  beforeSessionId: string | null
  afterSessionId: string | null
  seenSessionIds: string[]
  anyFreshSessionReloadFailed: boolean
  anyFreshKeyReloadFailed: boolean
  anyPlaintextCacheDetected: boolean
  anyCachedKeyDetected: boolean
  anyPostcommitSessionUnaccepted: boolean
  anyAfterIdentityDriftDetected: boolean
  cleanDeviceFreshRecoveryProven: boolean
  cleanDeviceRecoveryMethod: ContinuityRecoveryMethod | null
  anyCleanDeviceKeyProvenanceInvalid: boolean
}

export type ContinuityAttemptBinding = {
  attemptId: string
  challenge: string
  probeObjectToken: string
}

export type ContinuityRecoveryAuthorityAttemptStatus =
  | 'started'
  | 'verifying'
  | 'verified'
  | 'failed'
  | 'timed_out'
  | 'superseded'

export type ContinuityRecoveryAuthorityRolloutStatus =
  | 'disabled'
  | 'active'
  | 'paused'

export type ContinuityRecoveryAuthorizedRolloutStatus = 'active' | 'paused'

export type ContinuityRecoveryHandoffAuthorityRequest = {
  accountId: string
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  sessionId: string
  source: ContinuityAttemptBinding
  destination: ContinuityAttemptBinding
  deviceMode: ContinuityDeviceMode
  targetKeyEpoch: number
  targetKeyGeneration: number
}

export type ContinuityRecoveryAuthorityDenialCode =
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

export type ContinuityRecoveryHandoffAuthorization =
  | {
      authorized: true
      accountId: string
      migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
      sessionId: string
      source: ContinuityAttemptBinding
      destination: ContinuityAttemptBinding
      deviceMode: ContinuityDeviceMode
      targetKeyEpoch: number
      targetKeyGeneration: number
      isRecovery: true
      isCurrentAttempt: true
      attemptStatus: 'started' | 'verifying'
      deadlineAt: number
      rolloutStatus: ContinuityRecoveryAuthorizedRolloutStatus
      verificationAndRecoveryOpen: true
      stickyIncidentPresent: boolean
      stickyIncidentCount: number
      unremediatedIncidentBlocking: false
    }
  | {
      authorized: false
      code: ContinuityRecoveryAuthorityDenialCode
    }

export type ContinuityRecoveryHandoffAuthorityPort = {
  authorizeRecoveryBaselineHandoff: (
    request: ContinuityRecoveryHandoffAuthorityRequest
  ) => Promise<ContinuityRecoveryHandoffAuthorization>
}

export const MAX_HANDOFF_LINEAGE_DEPTH = 16

export type ContinuityHandoffLineageEntry = {
  attemptId: string
  challenge: string
  probeObjectToken: string
  skippedAttemptIds?: string[]
}

export type ContinuityBaselineHandoffMetadata = {
  originAttemptId: string
  originBeforeBaselineSeal: string
  sourceAttemptId: string
  sourceChallenge: string
  sourceProbeObjectToken: string
  sourceBeforeBaselineSeal: string
  lineage: ContinuityHandoffLineageEntry[]
  skippedAttemptIds?: string[]
  handedOffAt: number
  targetKeyEpoch: number
  targetKeyGeneration: number
  stickyIncidentPresent: boolean
  stickyIncidentCount: number
}

export type ContinuityPendingHandoff = {
  destination: ContinuityAttemptBinding
  skippedAttemptIds: string[]
  sourceBeforeBaselineSeal: string
  targetKeyEpoch: number
  targetKeyGeneration: number
}

export type ContinuityCheckpointState = {
  v: typeof CONTINUITY_SCHEMA_VERSION
  migrationVersion: typeof CONTINUITY_MIGRATION_VERSION
  accountId: string
  attemptId: string
  challenge: string
  probeObjectToken: string
  deviceMode: ContinuityDeviceMode
  stage: 'before' | 'after' | 'probe' | 'complete'
  createdAt: number
  updatedAt: number
  beforeCommitted: boolean
  beforeBaselineSeal: string | null
  beforeBinding: SessionIdentityBinding | null
  afterBinding: SessionIdentityBinding | null
  beforeFloor: ContinuityFloorSnapshot | null
  afterFloor: ContinuityFloorSnapshot | null
  before: Record<ContinuityDomain, DomainInventorySnapshot>
  after: Record<ContinuityDomain, DomainInventorySnapshot>
  pendingProbeHandle: string | null
  probeBinding: SessionIdentityBinding | null
  probeOutcome: ContinuityProbeOutcome | null
  probeRecovery: ContinuityProbeRecoveryState
  latchedFailureReasons: ContinuityVerdictReason[]
  reloadAudit: ContinuityReloadAudit
  baselineHandoff: ContinuityBaselineHandoffMetadata | null
  pendingHandoff?: ContinuityPendingHandoff
}
