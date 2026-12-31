import {
  CONTINUITY_DOMAINS,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityFloorSnapshot,
  type ContinuityInventoryItem,
  type ContinuityRecoveryMethod,
  type ContinuityVerdictReason,
  type DomainInventorySnapshot,
  type DomainVerdictCounts,
  type DomainVerdictStatus,
  type ItemComparisonOutcome,
  type ItemComparisonRecord,
  type PermissionSummary,
  REQUIRED_POSTCOMMIT_FLOOR,
  REQUIRED_POSTCOMMIT_PROTOCOL_VERSION,
  type SessionIdentityBinding,
} from '@/lib/serverAccount/continuity/types'

export type ComparisonSummary = {
  items: ItemComparisonRecord[]
  domains: Record<ContinuityDomain, DomainVerdictCounts>
  reasons: ContinuityVerdictReason[]
  keyFloorPreserved: boolean
  protocolFloorPreserved: boolean
  postcommitProtocolVerified: boolean
  postcommitFloorCommitted: boolean
  serverFloorCompatible: boolean
}

export function emptyDomainCounts(): DomainVerdictCounts {
  return {
    status: 'incomplete',
    checkedCount: 0,
    matchedCount: 0,
    concurrentCount: 0,
    preExistingUnreadableCount: 0,
    preExistingMissingCount: 0,
    recoveredUnreadableCount: 0,
    expectedCleanDeviceOmissionCount: 0,
    missingContentCount: 0,
    changedContentCount: 0,
    missingAttachmentCount: 0,
    changedAttachmentCount: 0,
    missingPermissionCount: 0,
    changedPermissionCount: 0,
    newlyUnreadableCount: 0,
    revisionRegressionCount: 0,
  }
}

function missingOutcomeFor(
  item: ContinuityInventoryItem,
  deviceMode: ContinuityDeviceMode
): ItemComparisonOutcome {
  if (
    deviceMode === 'clean_device_restore' &&
    item.scope === 'local_unsynced'
  ) {
    return 'expected_clean_device_omission'
  }
  if (item.kind === 'attachment') return 'missing_attachment'
  if (item.kind === 'permission') return 'missing_permission'
  if (item.kind === 'credential') return 'credential_failed'
  return 'missing_content'
}

function changedOutcomeFor(
  item: ContinuityInventoryItem
): ItemComparisonOutcome {
  if (item.kind === 'attachment') return 'changed_attachment'
  if (item.kind === 'permission') return 'changed_permission'
  if (item.kind === 'credential') return 'credential_failed'
  return 'changed_content'
}

function isRevisionRegression(
  before: ContinuityInventoryItem,
  after: ContinuityInventoryItem
): boolean {
  return (
    before.revisionOrder !== null &&
    after.revisionOrder !== null &&
    after.revisionOrder < before.revisionOrder
  )
}

function isStrictlyNewerRevision(
  before: ContinuityInventoryItem,
  after: ContinuityInventoryItem
): boolean {
  return (
    before.revision !== after.revision &&
    before.revisionOrder !== null &&
    after.revisionOrder !== null &&
    after.revisionOrder > before.revisionOrder
  )
}

function sameSortedList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function inviteEntryId(entry: string): string {
  const sep = entry.indexOf('|')
  return sep === -1 ? entry : entry.slice(0, sep)
}

function comparePermissionChange(
  before: PermissionSummary | undefined,
  after: PermissionSummary | undefined,
  strictlyNewerRevision: boolean
): ItemComparisonOutcome {
  if (!before || !after) return 'changed_permission'
  const afterMembers = new Set(after.memberIds)
  for (const removedId of before.removedMemberIds) {
    if (afterMembers.has(removedId)) return 'removed_member_reappeared'
  }
  if (after.epoch < before.epoch) return 'revision_regression'
  if (after.selfMemberId !== before.selfMemberId) return 'changed_permission'
  if (before.selfRole !== null && after.selfRole === null)
    return 'missing_permission'
  if (after.selfRole !== before.selfRole) return 'changed_permission'
  if (before.ownerId !== after.ownerId) return 'changed_permission'
  if (before.pendingTransfer !== after.pendingTransfer)
    return 'changed_permission'

  if (before.selfScopes === null) {
    if (after.selfScopes !== null) return 'changed_permission'
  } else {
    if (after.selfScopes === null) return 'changed_permission'
    if (!sameSortedList(before.selfScopes, after.selfScopes)) {
      return 'changed_permission'
    }
  }

  for (const memberId of before.memberIds) {
    if (!afterMembers.has(memberId)) return 'changed_permission'
  }

  const afterMemberEntries = new Set(after.memberEntries)
  for (const entry of before.memberEntries) {
    if (!afterMemberEntries.has(entry)) return 'changed_permission'
  }

  const afterHolders = new Set(after.holderScopes)
  for (const holder of before.holderScopes) {
    if (!afterHolders.has(holder)) return 'changed_permission'
  }

  const afterLinks = new Set(after.activeLinkIds)
  for (const linkId of before.activeLinkIds) {
    if (!afterLinks.has(linkId)) return 'changed_permission'
  }

  const afterLinkEntries = new Set(after.linkEntries)
  for (const entry of before.linkEntries) {
    if (!afterLinkEntries.has(entry)) return 'changed_permission'
  }

  const afterInvitesById = new Map<string, string>()
  for (const entry of after.inviteEntries) {
    afterInvitesById.set(inviteEntryId(entry), entry)
  }
  for (const entry of before.inviteEntries) {
    const id = inviteEntryId(entry)
    const afterEntry = afterInvitesById.get(id)
    if (afterEntry !== undefined && afterEntry !== entry) {
      return 'changed_permission'
    }
  }

  if (!before.rekeyNeeded && after.rekeyNeeded) {
    return 'changed_permission'
  }

  if (!strictlyNewerRevision) {
    if (!sameSortedList(before.pendingInviteIds, after.pendingInviteIds)) {
      return 'changed_permission'
    }
    if (!sameSortedList(before.inviteEntries, after.inviteEntries)) {
      return 'changed_permission'
    }
    if (!sameSortedList(before.memberIds, after.memberIds)) {
      return 'changed_permission'
    }
    if (!sameSortedList(before.memberEntries, after.memberEntries)) {
      return 'changed_permission'
    }
    if (!sameSortedList(before.holderScopes, after.holderScopes)) {
      return 'changed_permission'
    }
    if (!sameSortedList(before.activeLinkIds, after.activeLinkIds)) {
      return 'changed_permission'
    }
    if (!sameSortedList(before.linkEntries, after.linkEntries)) {
      return 'changed_permission'
    }
    if (before.rekeyNeeded !== after.rekeyNeeded) {
      return 'changed_permission'
    }
    return 'changed_permission'
  }

  return 'concurrent_change'
}

function compareItemPair(
  before: ContinuityInventoryItem,
  after: ContinuityInventoryItem | undefined,
  deviceMode: ContinuityDeviceMode
): ItemComparisonOutcome {
  if (before.status === 'missing') {
    if (!after || after.status === 'missing') return 'pre_existing_missing'
    if (after.status === 'readable') return 'recovered_unreadable'
    return 'newly_unreadable'
  }

  if (!after || after.status === 'missing') {
    return missingOutcomeFor(before, deviceMode)
  }

  if (before.status === 'unreadable') {
    if (after.status === 'readable') return 'recovered_unreadable'
    if (
      before.ciphertextDigest !== null &&
      after.ciphertextDigest !== null &&
      before.ciphertextDigest !== after.ciphertextDigest
    ) {
      return 'changed_ciphertext_still_unreadable'
    }
    if (isRevisionRegression(before, after)) return 'revision_regression'
    return 'pre_existing_unreadable'
  }

  if (after.status === 'unreadable') {
    return 'newly_unreadable'
  }

  if (isRevisionRegression(before, after)) {
    return 'revision_regression'
  }

  const sameContent =
    before.contentDigest !== null &&
    after.contentDigest !== null &&
    before.contentDigest === after.contentDigest

  if (before.revision === after.revision) {
    if (sameContent) {
      return 'matched'
    }
    if (
      before.kind === 'permission' &&
      (before.permissionSummary !== undefined ||
        after.permissionSummary !== undefined)
    ) {
      return comparePermissionChange(
        before.permissionSummary,
        after.permissionSummary,
        false
      )
    }
    return changedOutcomeFor(before)
  }

  const strictlyNewer = isStrictlyNewerRevision(before, after)

  if (
    before.kind === 'permission' &&
    (before.permissionSummary !== undefined ||
      after.permissionSummary !== undefined)
  ) {
    return comparePermissionChange(
      before.permissionSummary,
      after.permissionSummary,
      strictlyNewer
    )
  }

  if (before.kind === 'credential') {
    return sameContent ? 'matched' : 'credential_failed'
  }

  if (!sameContent && !strictlyNewer) {
    return changedOutcomeFor(before)
  }

  return 'concurrent_change'
}

function recordOutcomeOnCounts(
  counts: DomainVerdictCounts,
  outcome: ItemComparisonOutcome,
  reasons: Set<ContinuityVerdictReason>
): void {
  counts.checkedCount += 1
  switch (outcome) {
    case 'matched':
      counts.matchedCount += 1
      return
    case 'pre_existing_unreadable':
      counts.preExistingUnreadableCount += 1
      reasons.add('pre_existing_issue')
      return
    case 'pre_existing_missing':
      counts.preExistingMissingCount += 1
      reasons.add('pre_existing_issue')
      return
    case 'recovered_unreadable':
      counts.recoveredUnreadableCount += 1
      reasons.add('pre_existing_issue')
      return
    case 'expected_clean_device_omission':
      counts.expectedCleanDeviceOmissionCount += 1
      return
    case 'concurrent_change':
      counts.concurrentCount += 1
      reasons.add('concurrent_change_pending')
      return
    case 'missing_content':
      counts.missingContentCount += 1
      reasons.add('missing_content')
      return
    case 'changed_content':
      counts.changedContentCount += 1
      reasons.add('changed_content')
      return
    case 'missing_attachment':
      counts.missingAttachmentCount += 1
      reasons.add('missing_attachment')
      return
    case 'changed_attachment':
      counts.changedAttachmentCount += 1
      reasons.add('changed_attachment')
      return
    case 'missing_permission':
      counts.missingPermissionCount += 1
      reasons.add('missing_permission')
      return
    case 'changed_permission':
      counts.changedPermissionCount += 1
      reasons.add('changed_permission')
      return
    case 'removed_member_reappeared':
      counts.changedPermissionCount += 1
      reasons.add('removed_member_reappeared')
      reasons.add('changed_permission')
      return
    case 'newly_unreadable':
      counts.newlyUnreadableCount += 1
      reasons.add('newly_unreadable')
      return
    case 'changed_ciphertext_still_unreadable':
      counts.newlyUnreadableCount += 1
      reasons.add('changed_ciphertext_still_unreadable')
      return
    case 'revision_regression':
      counts.revisionRegressionCount += 1
      reasons.add('revision_regression')
      return
    case 'credential_failed':
      counts.changedContentCount += 1
      reasons.add('recovery_credential_failed')
      return
  }
}

function hasDomainFailures(counts: DomainVerdictCounts): boolean {
  return (
    counts.missingContentCount > 0 ||
    counts.changedContentCount > 0 ||
    counts.missingAttachmentCount > 0 ||
    counts.changedAttachmentCount > 0 ||
    counts.missingPermissionCount > 0 ||
    counts.changedPermissionCount > 0 ||
    counts.newlyUnreadableCount > 0 ||
    counts.revisionRegressionCount > 0
  )
}

function resolveDomainStatus(
  before: DomainInventorySnapshot,
  after: DomainInventorySnapshot,
  counts: DomainVerdictCounts,
  reasons: Set<ContinuityVerdictReason>,
  domainFailedByCheck: boolean
): DomainVerdictStatus {
  const incomplete =
    before.status !== 'complete' ||
    after.status !== 'complete' ||
    before.truncated ||
    after.truncated
  if (before.status !== 'complete' || after.status !== 'complete') {
    reasons.add('incomplete_domain')
  }
  if (before.truncated || after.truncated) {
    reasons.add('truncated_inventory')
  }
  if (hasDomainFailures(counts) || domainFailedByCheck) return 'fail'
  if (incomplete) return 'incomplete'
  if (counts.concurrentCount > 0) return 'pending_reconcile'
  if (
    counts.preExistingUnreadableCount > 0 ||
    counts.preExistingMissingCount > 0 ||
    counts.recoveredUnreadableCount > 0
  ) {
    return 'pre_existing_issue'
  }
  return 'pass'
}

export function evaluateFloorPreservation(
  beforeFloor: ContinuityFloorSnapshot | null,
  afterFloor: ContinuityFloorSnapshot | null,
  afterBinding: SessionIdentityBinding | null
): {
  keyFloorPreserved: boolean
  protocolFloorPreserved: boolean
  postcommitProtocolVerified: boolean
  postcommitFloorCommitted: boolean
  serverFloorCompatible: boolean
  reasons: ContinuityVerdictReason[]
} {
  const reasons: ContinuityVerdictReason[] = []
  let keyFloorPreserved = true
  let protocolFloorPreserved = true
  let postcommitProtocolVerified = true
  let postcommitFloorCommitted = true
  let serverFloorCompatible = true

  if (!beforeFloor || !afterFloor || !afterBinding) {
    reasons.push('incomplete_domain')
    return {
      keyFloorPreserved: false,
      protocolFloorPreserved: false,
      postcommitProtocolVerified: false,
      postcommitFloorCommitted: false,
      serverFloorCompatible: false,
      reasons,
    }
  }

  if (afterFloor.keyEpoch < beforeFloor.keyEpoch) {
    keyFloorPreserved = false
    reasons.push('epoch_floor_reduced')
  }
  if (afterFloor.keyGeneration < beforeFloor.keyGeneration) {
    keyFloorPreserved = false
    reasons.push('key_generation_mismatch')
  }
  if (
    afterFloor.protocolFloor < beforeFloor.protocolFloor ||
    afterFloor.committedProtocolFloor < beforeFloor.committedProtocolFloor
  ) {
    protocolFloorPreserved = false
    reasons.push('protocol_floor_reduced')
  }
  if (
    beforeFloor.serverMode === 'old_only' ||
    afterFloor.serverMode === 'old_only'
  ) {
    serverFloorCompatible = false
    reasons.push('old_only_server_forbidden')
  }

  if (!afterBinding.sessionAccepted) {
    postcommitProtocolVerified = false
    reasons.push('postcommit_session_unaccepted')
  }
  if (
    afterBinding.sessionProtocolVersion < REQUIRED_POSTCOMMIT_PROTOCOL_VERSION
  ) {
    postcommitProtocolVerified = false
    reasons.push('postcommit_protocol_not_v2')
  }
  if (
    afterFloor.protocolFloor < REQUIRED_POSTCOMMIT_FLOOR ||
    afterFloor.committedProtocolFloor < REQUIRED_POSTCOMMIT_FLOOR
  ) {
    postcommitFloorCommitted = false
    reasons.push('postcommit_floor_not_committed')
  }

  return {
    keyFloorPreserved,
    protocolFloorPreserved,
    postcommitProtocolVerified,
    postcommitFloorCommitted,
    serverFloorCompatible,
    reasons,
  }
}

export function compareInventories(input: {
  deviceMode: ContinuityDeviceMode
  before: Record<ContinuityDomain, DomainInventorySnapshot>
  after: Record<ContinuityDomain, DomainInventorySnapshot>
  beforeFloor: ContinuityFloorSnapshot | null
  afterFloor: ContinuityFloorSnapshot | null
  afterBinding: SessionIdentityBinding | null
  cleanDeviceFreshRecoveryVerified?: boolean | null
  cleanDeviceRecoveryMethod?: ContinuityRecoveryMethod | null
}): ComparisonSummary {
  const items: ItemComparisonRecord[] = []
  const reasons = new Set<ContinuityVerdictReason>()
  const domains = {} as Record<ContinuityDomain, DomainVerdictCounts>

  const floorCheck = evaluateFloorPreservation(
    input.beforeFloor,
    input.afterFloor,
    input.afterBinding
  )
  for (const reason of floorCheck.reasons) reasons.add(reason)

  for (const domain of CONTINUITY_DOMAINS) {
    const beforeDomain = input.before[domain]
    const afterDomain = input.after[domain]
    const counts = emptyDomainCounts()

    const beforeById = new Map<string, ContinuityInventoryItem>()
    for (const item of beforeDomain.items) beforeById.set(item.itemId, item)

    const afterById = new Map<string, ContinuityInventoryItem>()
    for (const item of afterDomain.items) afterById.set(item.itemId, item)

    for (const [itemId, beforeItem] of beforeById) {
      const afterItem = afterById.get(itemId)
      if (
        !afterItem &&
        (afterDomain.status !== 'complete' || afterDomain.truncated)
      )
        continue
      const outcome = compareItemPair(beforeItem, afterItem, input.deviceMode)
      items.push({
        itemId,
        domain,
        kind: beforeItem.kind,
        scope: beforeItem.scope,
        outcome,
        beforeRevision: beforeItem.revision,
        afterRevision: afterItem?.revision ?? null,
      })
      recordOutcomeOnCounts(counts, outcome, reasons)
    }

    for (const [itemId, afterItem] of afterById) {
      if (beforeById.has(itemId)) continue
      let outcome: ItemComparisonOutcome
      if (afterItem.status === 'missing') {
        const expectedLocalOnlyOmission =
          input.deviceMode === 'clean_device_restore' &&
          domain === 'photos' &&
          afterItem.revision === 'missing' &&
          afterItem.revisionOrder === null &&
          itemId.startsWith('photo:file:') &&
          (() => {
            const filename = itemId.slice('photo:file:'.length)
            const localItem = beforeById.get(`photo:local-unsynced:${filename}`)
            return (
              localItem?.scope === 'local_unsynced' &&
              !beforeById.has(`photo:file:${filename}`) &&
              !beforeById.has(`photo:sealed:${filename}`)
            )
          })()
        outcome = expectedLocalOnlyOmission
          ? 'expected_clean_device_omission'
          : missingOutcomeFor(afterItem, input.deviceMode)
      } else if (afterItem.status === 'unreadable') {
        outcome = 'newly_unreadable'
      } else if (afterItem.kind === 'credential') {
        outcome = 'matched'
      } else {
        outcome = 'concurrent_change'
      }
      items.push({
        itemId,
        domain,
        kind: afterItem.kind,
        scope: afterItem.scope,
        outcome,
        beforeRevision: null,
        afterRevision: afterItem.revision,
      })
      recordOutcomeOnCounts(counts, outcome, reasons)
    }

    let recoveryFailed = false
    if (domain === 'recovery') {
      const checks = afterDomain.credentialChecks
      if (
        checks?.recoveryKeyVerified === false ||
        checks?.passkeyWrapVerified === false ||
        checks?.deviceApprovalVerified === false ||
        checks?.keyHistoryVerified === false
      ) {
        recoveryFailed = true
        reasons.add('recovery_credential_failed')
      }
      if (
        checks?.protocolFloor !== undefined &&
        checks.protocolFloor !== null
      ) {
        if (checks.protocolFloor !== 1 && checks.protocolFloor !== 2) {
          recoveryFailed = true
          reasons.add('invalid_session_metadata')
        } else if (
          checks.protocolFloor < REQUIRED_POSTCOMMIT_FLOOR ||
          (input.afterFloor !== null &&
            checks.protocolFloor !== input.afterFloor.protocolFloor)
        ) {
          recoveryFailed = true
          reasons.add('postcommit_floor_not_committed')
        }
      }
      if (
        checks?.serverCapabilities !== undefined &&
        checks.serverCapabilities !== null
      ) {
        const caps = checks.serverCapabilities
        if (
          caps.length === 0 ||
          caps.includes('old_only') ||
          !caps.includes('pq_dual_v2')
        ) {
          recoveryFailed = true
          reasons.add('old_only_server_forbidden')
        }
      }
      if (input.deviceMode === 'clean_device_restore') {
        const method = input.cleanDeviceRecoveryMethod ?? null
        const methodCredentialVerified =
          method === 'recovery_key'
            ? checks?.recoveryKeyVerified === true
            : method === 'passkey_prf'
              ? checks?.passkeyWrapVerified === true
              : method === 'device_approval'
                ? checks?.deviceApprovalVerified === true
                : false
        if (
          !methodCredentialVerified ||
          input.cleanDeviceFreshRecoveryVerified !== true
        ) {
          recoveryFailed = true
          reasons.add('clean_device_recovery_unverified')
        }
      }
    }

    counts.status = resolveDomainStatus(
      beforeDomain,
      afterDomain,
      counts,
      reasons,
      recoveryFailed
    )
    domains[domain] = counts
  }

  return {
    items,
    domains,
    reasons: [...reasons],
    keyFloorPreserved: floorCheck.keyFloorPreserved,
    protocolFloorPreserved: floorCheck.protocolFloorPreserved,
    postcommitProtocolVerified: floorCheck.postcommitProtocolVerified,
    postcommitFloorCommitted: floorCheck.postcommitFloorCommitted,
    serverFloorCompatible: floorCheck.serverFloorCompatible,
  }
}
