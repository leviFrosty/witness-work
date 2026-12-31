import { describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http/request'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import { createBackupContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/backupAdapter'
import { createPhotoContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/photoAdapter'
import { createRecoveryContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/recoveryAdapter'
import { createSharedDataContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/sharedDataAdapter'
import { createSyncContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/syncAdapter'
import {
  checkpointStorageKey,
  computeBeforeBaselineSeal,
  ContinuityCheckpointError,
  createInitialCheckpoint,
  openCheckpoint,
  sealCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import {
  createContinuityRunner,
  type ContinuityRecoveryBaselineHandoffRequest,
} from '@/lib/serverAccount/continuity/runner'
import {
  buildSyntheticLegacyFixture,
  type SyntheticContinuityWorld,
  validAttemptId,
  validChallenge,
  validProbeObjectToken,
} from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import {
  CONTINUITY_MIGRATION_VERSION,
  type CheckpointStore,
  type ContinuityDeviceMode,
  type ContinuityDomain,
  type ContinuityProbePort,
  type ContinuityRecoveryHandoffAuthorityPort,
  type ContinuityRecoveryHandoffAuthorityRequest,
  type ContinuityRecoveryHandoffAuthorization,
  type ContinuitySessionKeyLoader,
  type FreshReloadContext,
  type LoadedContinuitySession,
  MAX_HANDOFF_LINEAGE_DEPTH,
} from '@/lib/serverAccount/continuity/types'
import { AccountSessionError } from '@/lib/serverAccount/session'
import {
  deriveSyncKey,
  sealSyncBlob,
} from '@/lib/syncTransport/server/syncCrypto'

function createWorldRunner(
  world: SyntheticContinuityWorld,
  overrides: {
    recoveryHandoffAuthority?: ContinuityRecoveryHandoffAuthorityPort
    checkpointStore?: CheckpointStore
    probePort?: ContinuityProbePort
    pageSize?: number
    sessionPrefix?: string
    onLoadSession?: (
      context: FreshReloadContext,
      base: LoadedContinuitySession
    ) => LoadedContinuitySession
    failOn?: {
      phase?: 'before' | 'after'
      domain?: ContinuityDomain
      once?: boolean
    }
  } = {}
) {
  let sessionCounter = 0
  let failedOnce = false
  const prefix = overrides.sessionPrefix ?? 'handoff-runner'

  const maybeFail = (phase: 'before' | 'after', domain: ContinuityDomain) => {
    const rule = overrides.failOn
    if (!rule) return
    if (rule.phase && rule.phase !== phase) return
    if (rule.domain && rule.domain !== domain) return
    if (rule.once && failedOnce) return
    failedOnce = true
    throw new Error(`Simulated interruption during ${phase}:${domain}`)
  }

  const loader: ContinuitySessionKeyLoader = {
    loadFresh: async (context) => {
      world.reloadLog.push(context)
      sessionCounter += 1
      const base: LoadedContinuitySession = {
        accountId: world.sessionState.accountIdOverride ?? world.accountId,
        accountKey: new Uint8Array(world.currentKey),
        keyEpoch: world.keyEpoch,
        keyGeneration: world.keyGeneration,
        keyHistory: world.keyHistory,
        sessionId: `${prefix}-session-${sessionCounter}`,
        sessionProtocolVersion: world.sessionState.sessionProtocolVersion,
        sessionAccepted: world.sessionState.sessionAccepted,
        keyProvenance: world.sessionState.keyProvenance,
        usedCachedKey: world.sessionState.usedCachedKey,
        freshSessionReload: world.loaderFlags.freshSessionReload,
        freshKeyReload: world.loaderFlags.freshKeyReload,
        plaintextCacheBypassed: world.loaderFlags.plaintextCacheBypassed,
        floor: { ...world.floor },
      }
      return overrides.onLoadSession
        ? overrides.onLoadSession(context, base)
        : base
    },
  }

  const backupAdapter = createBackupContinuityAdapter({
    pageSize: overrides.pageSize,
    slots: {
      list: async () => [...world.backupSlots.values()].map((e) => e.slot),
      get: async (slotId) => {
        const entry = world.backupSlots.get(slotId)
        if (!entry) throw new Error('not_found')
        return { blob: new Uint8Array(entry.blob), etag: entry.etag }
      },
    },
    localFiles: async () => world.localBackupFiles,
  })

  const syncAdapter = createSyncContinuityAdapter({
    pageSize: overrides.pageSize,
    reader: {
      listSlots: async () => ({
        seq: world.syncChanges.length,
        slots: [...world.syncSlots.values()].map((e) => e.slot),
      }),
      getSlot: async (slotId) => {
        const entry = world.syncSlots.get(slotId)
        if (!entry) throw new Error('not_found')
        return new Uint8Array(entry.blob)
      },
      listChanges: async (callerSlotId, afterSequence) => ({
        sequence: world.syncChanges.at(-1)?.sequence ?? 0,
        slots: [],
        changes: world.syncChanges.filter(
          (change) =>
            change.sequence > afterSequence && change.slotId !== callerSlotId
        ),
        more: false,
        snapshotReaders: false,
        requestedAt: null,
        photos: true,
      }),
    },
    sealedSnapshots: async () => world.sealedSnapshots,
    localUnsyncedEdits: async () => world.localUnsyncedEdits,
  })

  const photoAdapter = createPhotoContinuityAdapter({
    reader: {
      list: async (cursor) => {
        const all = [...world.photos.values()]
          .map((e) => e.meta)
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        const start = cursor ? Number(cursor) : 0
        const step = overrides.pageSize ?? 2
        const slice = all.slice(start, start + step)
        const next = start + slice.length
        return {
          photos: slice,
          cursor: next < all.length ? String(next) : null,
        }
      },
      get: async (name) => {
        const entry = world.photos.get(name)
        if (!entry) throw new Error('not_found')
        return { blob: new Uint8Array(entry.blob) }
      },
    },
    sealedPhotos: async () => world.sealedPhotos,
    localUnsyncedPhotos: async () => world.localUnsyncedPhotos,
    expectedAttachmentFilenames: async () => world.expectedAttachments,
  })

  const sharedAdapter = createSharedDataContinuityAdapter({
    pageSize: overrides.pageSize,
    readSpaces: async () => world.spaces,
    readBuddies: async () => world.buddies,
  })

  const recoveryAdapter = createRecoveryContinuityAdapter({
    readRecoveryInputs: async () => ({
      recoveryKeyText: world.recoveryKeyText,
      passkey: {
        credentialId: world.passkey.credentialId,
        prfOutput: world.passkey.prfOutput,
        wraps: world.passkey.wraps,
      },
      sealedKeyHistory: world.sealedKeyHistory,
      protocolFloor: world.floor.protocolFloor,
      serverCapabilities:
        world.floor.serverMode === 'old_only'
          ? ['legacy_v1']
          : ['legacy_v1', 'pq_dual_v2'],
    }),
  })

  const wrap = <T extends ReturnType<typeof createBackupContinuityAdapter>>(
    adapter: T
  ): T => ({
    ...adapter,
    capture: async (ctx) => {
      world.adapterCallLog.push({ phase: ctx.phase, domain: adapter.domain })
      maybeFail(ctx.phase, adapter.domain)
      return adapter.capture(ctx)
    },
  })

  return createContinuityRunner({
    loader,
    adapters: {
      backup: wrap(backupAdapter),
      sync: wrap(syncAdapter),
      photos: wrap(photoAdapter),
      shared: wrap(sharedAdapter),
      recovery: wrap(recoveryAdapter),
    },
    checkpointStore: overrides.checkpointStore ?? world.checkpointStore,
    probePort: overrides.probePort ?? world.probePort,
    recoveryHandoffAuthority: overrides.recoveryHandoffAuthority,
    randomBytes: world.randomBytes,
    now: world.now,
  })
}

function makeAttemptRequest(
  accountId: string,
  tag: string,
  deviceMode: ContinuityDeviceMode = 'returning_device'
) {
  return {
    accountId,
    attemptId: validAttemptId(tag),
    challenge: validChallenge(tag),
    probeObjectToken: validProbeObjectToken(tag),
    deviceMode,
  }
}

function makeHandoffRequest(
  world: SyntheticContinuityWorld,
  source: ReturnType<typeof makeAttemptRequest>,
  destination: ReturnType<typeof makeAttemptRequest>,
  overrides: Partial<ContinuityRecoveryBaselineHandoffRequest> = {}
): ContinuityRecoveryBaselineHandoffRequest {
  return {
    accountId: world.accountId,
    source: {
      attemptId: source.attemptId,
      challenge: source.challenge,
      probeObjectToken: source.probeObjectToken,
    },
    destination: {
      attemptId: destination.attemptId,
      challenge: destination.challenge,
      probeObjectToken: destination.probeObjectToken,
      deviceMode: destination.deviceMode,
    },
    targetKeyEpoch: world.keyEpoch,
    targetKeyGeneration: world.keyGeneration,
    ...overrides,
  }
}

function createFakeServerAuthority(
  world: SyntheticContinuityWorld,
  options: {
    activeDestinationAttemptId?: string
    allowedSourceAttemptId?: string
    rolloutStatus?: 'active' | 'paused'
    stickyIncidentPresent?: boolean
    stickyIncidentCount?: number
    unremediatedIncidentBlocking?: boolean
    deadlineOffsetMs?: number
    overrideResponse?: (
      req: ContinuityRecoveryHandoffAuthorityRequest,
      base: Extract<
        ContinuityRecoveryHandoffAuthorization,
        { authorized: true }
      >
    ) => ContinuityRecoveryHandoffAuthorization
  } = {}
) {
  const calls: ContinuityRecoveryHandoffAuthorityRequest[] = []
  let activeDestinationAttemptId = options.activeDestinationAttemptId ?? null
  let allowedSourceAttemptId = options.allowedSourceAttemptId ?? null
  let deadlineAt = world.now() + (options.deadlineOffsetMs ?? 900_000)
  let stickyIncidentPresent = options.stickyIncidentPresent ?? false
  let stickyIncidentCount =
    options.stickyIncidentCount ?? (stickyIncidentPresent ? 1 : 0)
  let unremediatedIncidentBlocking =
    options.unremediatedIncidentBlocking ?? false
  let revokedCode:
    | Extract<
        ContinuityRecoveryHandoffAuthorization,
        { authorized: false }
      >['code']
    | null = null
  let overrideResponse = options.overrideResponse

  const port: ContinuityRecoveryHandoffAuthorityPort = {
    authorizeRecoveryBaselineHandoff: async (req) => {
      calls.push(structuredClone(req))
      if (revokedCode !== null) {
        return { authorized: false, code: revokedCode }
      }
      if (
        allowedSourceAttemptId !== null &&
        req.source.attemptId !== allowedSourceAttemptId
      ) {
        return { authorized: false, code: 'binding_mismatch' }
      }
      if (
        activeDestinationAttemptId !== null &&
        req.destination.attemptId !== activeDestinationAttemptId
      ) {
        return { authorized: false, code: 'stale_attempt' }
      }
      if (deadlineAt <= world.now()) {
        return { authorized: false, code: 'attempt_expired' }
      }
      const base: Extract<
        ContinuityRecoveryHandoffAuthorization,
        { authorized: true }
      > = {
        authorized: true,
        accountId: req.accountId,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        sessionId: req.sessionId,
        source: { ...req.source },
        destination: { ...req.destination },
        deviceMode: req.deviceMode,
        targetKeyEpoch: req.targetKeyEpoch,
        targetKeyGeneration: req.targetKeyGeneration,
        isRecovery: true,
        isCurrentAttempt: true,
        attemptStatus: 'started',
        deadlineAt,
        rolloutStatus: options.rolloutStatus ?? 'active',
        verificationAndRecoveryOpen: true,
        stickyIncidentPresent,
        stickyIncidentCount,
        unremediatedIncidentBlocking: unremediatedIncidentBlocking as false,
      }
      return overrideResponse ? overrideResponse(req, base) : base
    },
  }

  return {
    port,
    calls,
    setActiveDestinationAttemptId: (attemptId: string | null) => {
      activeDestinationAttemptId = attemptId
    },
    setAllowedSourceAttemptId: (attemptId: string | null) => {
      allowedSourceAttemptId = attemptId
    },
    setDeadlineAt: (value: number) => {
      deadlineAt = value
    },
    setStickyIncident: (present: boolean, count: number, blocking = false) => {
      stickyIncidentPresent = present
      stickyIncidentCount = count
      unremediatedIncidentBlocking = blocking
    },
    revoke: (
      code: Extract<
        ContinuityRecoveryHandoffAuthorization,
        { authorized: false }
      >['code']
    ) => {
      revokedCode = code
    },
    setOverride: (
      fn:
        | ((
            req: ContinuityRecoveryHandoffAuthorityRequest,
            base: Extract<
              ContinuityRecoveryHandoffAuthorization,
              { authorized: true }
            >
          ) => ContinuityRecoveryHandoffAuthorization)
        | undefined
    ) => {
      overrideResponse = fn
    },
  }
}

async function prepareOrphanCleanedSource(
  world: SyntheticContinuityWorld,
  sourceReq: ReturnType<typeof makeAttemptRequest>
) {
  let failOnceOnGet = true
  let failFirstDelete = true
  const orphanPort: ContinuityProbePort = {
    put: async (handle, blob, meta) => world.probePort.put(handle, blob, meta),
    get: async (handle, ctx) => {
      if (failOnceOnGet) {
        failOnceOnGet = false
        throw new Error('simulated_probe_crash')
      }
      return world.probePort.get(handle, ctx)
    },
    delete: async (handle, ctx) => {
      if (failFirstDelete) {
        failFirstDelete = false
        throw new Error('simulated_delete_crash')
      }
      return world.probePort.delete(handle, ctx)
    },
  }

  const initialRunner = createWorldRunner(world, {
    probePort: orphanPort,
    sessionPrefix: 'source-a1',
  })
  const before = await initialRunner.captureBefore(sourceReq)
  expect(before.baselineComplete).toBe(true)
  expect(before.beforeCommitted).toBe(true)

  world.commitProtocolV2(
    sourceReq.deviceMode === 'clean_device_restore'
      ? { keyProvenance: 'fresh_recovery_key', usedCachedKey: false }
      : undefined
  )

  const interrupted = await initialRunner.verifyAfter(sourceReq)
  expect(interrupted.probeRecovery.status).toBe('cleanup_pending')
  expect(interrupted.verdict.verdict).toBe('fail')

  const cleaned = await initialRunner.verifyAfter(sourceReq)
  expect(cleaned.probeRecovery.status).toBe('fresh_recovery_attempt_required')
  expect(cleaned.probeRecovery.requiresFreshAttempt).toBe(true)
  expect(world.probePort.handles()).toEqual([])
}

describe('recovery baseline handoff', () => {
  it('hands off original sealed pre-switch baseline after #1666 orphan probe cleanup and verifies on a real fresh runner without leaking plaintext or fingerprints', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-happy-path')
    const sourceReq = makeAttemptRequest(world.accountId, 'handoff_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'handoff_dst_1')

    await prepareOrphanCleanedSource(world, sourceReq)

    const sourceKey = checkpointStorageKey(world.accountId, sourceReq.attemptId)
    const sourceRawBefore = world.checkpointStore.rawEntries()[sourceKey]
    expect(sourceRawBefore).toBeDefined()

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const handoffRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'handoff-op',
    })

    world.adapterCallLog.length = 0
    const putSpy = vi.spyOn(world.probePort, 'put')

    const handoff = await handoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(handoff).toEqual({
      ok: true,
      deduplicated: false,
      accountId: world.accountId,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      sourceAttemptId: sourceReq.attemptId,
      originAttemptId: sourceReq.attemptId,
      destinationAttemptId: destReq.attemptId,
      deviceMode: 'returning_device',
      targetKeyEpoch: world.keyEpoch,
      targetKeyGeneration: world.keyGeneration,
      stickyIncidentPresent: false,
      stickyIncidentCount: 0,
      preExistingUnreadableTotal: 0,
      preExistingUnreadableByDomain: {
        backup: 0,
        sync: 0,
        photos: 0,
        shared: 0,
        recovery: 0,
      },
      stage: 'after',
    })

    expect(world.adapterCallLog).toEqual([])
    expect(putSpy).not.toHaveBeenCalled()
    expect(world.checkpointStore.rawEntries()[sourceKey]).toBe(sourceRawBefore)
    expect(authority.calls).toHaveLength(1)

    const sourceOpenedForLeakCheck = openCheckpoint(
      world.currentKey,
      sourceRawBefore,
      {
        accountId: world.accountId,
        attemptId: sourceReq.attemptId,
        challenge: sourceReq.challenge,
        probeObjectToken: sourceReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )

    const serializedAuthorityRequest = JSON.stringify(authority.calls[0])
    for (const secret of world.secretsForLeakCheck) {
      expect(serializedAuthorityRequest).not.toContain(secret)
    }
    for (const userText of world.userStringsForLeakCheck) {
      if (userText === world.accountId) continue
      expect(serializedAuthorityRequest).not.toContain(userText)
    }
    expect(serializedAuthorityRequest).not.toContain(
      sourceOpenedForLeakCheck.beforeBaselineSeal!
    )
    expect(serializedAuthorityRequest).not.toContain(
      sourceOpenedForLeakCheck.beforeBinding!.keyIdentityDigest
    )
    for (const item of sourceOpenedForLeakCheck.before.backup.items) {
      expect(serializedAuthorityRequest).not.toContain(item.itemId)
      if (item.contentDigest) {
        expect(serializedAuthorityRequest).not.toContain(item.contentDigest)
      }
      if (item.ciphertextDigest) {
        expect(serializedAuthorityRequest).not.toContain(item.ciphertextDigest)
      }
    }
    expect(Object.keys(authority.calls[0]).sort()).toEqual([
      'accountId',
      'destination',
      'deviceMode',
      'migrationVersion',
      'sessionId',
      'source',
      'targetKeyEpoch',
      'targetKeyGeneration',
    ])

    const freshRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'fresh-verify',
    })

    await expect(freshRunner.captureBefore(destReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    const resumed = await freshRunner.resume({
      ...destReq,
      authoritativePhase: 'postcommit',
    })
    expect(resumed.phase).toBe('postcommit')
    if (resumed.phase !== 'postcommit') throw new Error('Expected postcommit')

    expect(resumed.after.verdict.verdict).toBe('pass')
    expect(resumed.after.verdict.commitEligible).toBe(true)
    expect(resumed.after.verdict.attemptId).toBe(destReq.attemptId)
    expect(resumed.after.verdict.challenge).toBe(destReq.challenge)
    expect(resumed.after.verdict.probe).toEqual({
      status: 'pass',
      cleanup: 'cleaned',
      objectGeneration: 2,
      checksumMatched: true,
      cleanupConfirmed: true,
    })
    expect(resumed.after.verdict.domains.backup.matchedCount).toBe(4)
    expect(resumed.after.verdict.domains.sync.matchedCount).toBe(6)
    expect(resumed.after.verdict.domains.photos.matchedCount).toBe(6)
    expect(
      resumed.after.verdict.domains.shared.matchedCount
    ).toBeGreaterThanOrEqual(14)
    expect(resumed.after.verdict.domains.recovery.matchedCount).toBe(3)
    expect(authority.calls).toHaveLength(5)
    expect(authority.calls[1].sessionId).not.toBe(authority.calls[0].sessionId)
    expect(authority.calls[2].sessionId).toBe(authority.calls[1].sessionId)
    expect(authority.calls[3].sessionId).not.toBe(authority.calls[1].sessionId)
    expect(authority.calls[3].sessionId).not.toBe(authority.calls[0].sessionId)
    expect(authority.calls[4].sessionId).toBe(authority.calls[1].sessionId)
    expect(world.probePort.handles()).toEqual([])
    expect(world.checkpointStore.rawEntries()[sourceKey]).toBe(sourceRawBefore)

    const serializedVerdict = JSON.stringify(resumed.after.verdict)
    for (const secret of world.secretsForLeakCheck) {
      expect(serializedVerdict).not.toContain(secret)
    }
    for (const userText of world.userStringsForLeakCheck) {
      expect(serializedVerdict).not.toContain(userText)
    }
  })

  it('catches post-switch backup, attachment, sync, and permission mutations against the original pre-switch baseline after handoff', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-catches-mutations')
    const sourceReq = makeAttemptRequest(world.accountId, 'mutate_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'mutate_dst_1')

    await prepareOrphanCleanedSource(world, sourceReq)

    const backupSlotId = [...world.backupSlots.keys()][0]
    const originalBackup = world.backupSlots.get(backupSlotId)!
    world.backupSlots.set(backupSlotId, {
      ...originalBackup,
      blob: sealBackup(
        deriveBackupKey(world.currentKey),
        {
          v: BACKUP_PLAINTEXT_VERSION,
          deviceName: 'Tampered',
          platform: 'ios',
          createdAt: world.now(),
          payload: { tampered: true },
        },
        { accountId: world.accountId, slotId: backupSlotId },
        world.randomBytes(24)
      ),
    })

    const photoKey = [...world.photos.keys()][0]
    world.photos.delete(photoKey)

    const syncSlotId = [...world.syncSlots.keys()][0]
    const originalSync = world.syncSlots.get(syncSlotId)!
    world.syncSlots.set(syncSlotId, {
      ...originalSync,
      blob: sealSyncBlob(
        deriveSyncKey(world.currentKey),
        {
          v: BACKUP_PLAINTEXT_VERSION,
          deviceName: 'TamperedSync',
          platform: 'ios',
          createdAt: world.now(),
          payload: { tamperedSync: true },
        },
        { accountId: world.accountId, slotId: syncSlotId },
        world.randomBytes(24)
      ),
    })

    const carSpace = world.spaces[0]
    const carPage = carSpace.pages[0]
    world.spaces[0] = {
      ...carSpace,
      pages: [
        {
          ...carPage,
          members: [
            ...carPage.members,
            {
              memberId: world.memberIds.removedMemberId,
              dhPub: carPage.members[0].dhPub,
              joinedAt: world.now(),
            },
          ],
        },
        ...carSpace.pages.slice(1),
      ],
    }

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'mutate-handoff',
    })

    const handoff = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(handoff.ok).toBe(true)

    const freshRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'mutate-verify',
    })
    const result = await freshRunner.verifyAfter(destReq)

    expect(result.verdict.verdict).toBe('fail')
    expect(result.verdict.commitEligible).toBe(false)
    expect(result.verdict.reasons).toContain('changed_content')
    expect(result.verdict.reasons).toContain('missing_attachment')
    expect(result.verdict.reasons).toContain('removed_member_reappeared')
    expect(result.verdict.reasons).toContain('changed_permission')
    expect(result.verdict.domains.backup.changedContentCount).toBeGreaterThan(0)
    expect(result.verdict.domains.sync.changedContentCount).toBeGreaterThan(0)
    expect(result.verdict.domains.photos.missingAttachmentCount).toBe(1)
    expect(
      result.verdict.domains.shared.changedPermissionCount
    ).toBeGreaterThan(0)
  })

  it('preserves pre-existing unreadable items privately across handoff and catches post-switch ciphertext change on them', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-preexisting', {
      includePreExistingUnreadable: true,
    })
    const sourceReq = makeAttemptRequest(world.accountId, 'preexist_src_1')
    const destReq1 = makeAttemptRequest(world.accountId, 'preexist_dst_1')
    const destReq2 = makeAttemptRequest(world.accountId, 'preexist_dst_2')

    await prepareOrphanCleanedSource(world, sourceReq)

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq1.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'preexist-run',
    })

    const handoff1 = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq1)
    )
    expect(handoff1.ok).toBe(true)
    if (!handoff1.ok) throw new Error('Expected ok handoff')
    expect(handoff1.preExistingUnreadableTotal).toBe(1)
    expect(handoff1.preExistingUnreadableByDomain.backup).toBe(1)

    const serializedReq = JSON.stringify(authority.calls[0])
    expect(serializedReq).not.toContain(world.preExistingCorruptSlotId!)

    const freshRunner1 = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'preexist-verify1',
    })
    const unchangedResult = await freshRunner1.verifyAfter(destReq1)
    expect(unchangedResult.verdict.verdict).toBe('pre_existing_issue')
    expect(unchangedResult.verdict.commitEligible).toBe(false)
    expect(
      unchangedResult.verdict.domains.backup.preExistingUnreadableCount
    ).toBe(1)

    const corruptEntry = world.backupSlots.get(world.preExistingCorruptSlotId!)!
    const mutatedCiphertext = new Uint8Array(corruptEntry.blob)
    mutatedCiphertext[mutatedCiphertext.length - 1] ^= 0xff
    world.backupSlots.set(world.preExistingCorruptSlotId!, {
      ...corruptEntry,
      blob: mutatedCiphertext,
    })

    authority.setActiveDestinationAttemptId(destReq2.attemptId)
    const handoff2 = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq2)
    )
    expect(handoff2.ok).toBe(true)

    const freshRunner2 = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'preexist-verify2',
    })
    const tamperedResult = await freshRunner2.verifyAfter(destReq2)
    expect(tamperedResult.verdict.verdict).toBe('fail')
    expect(tamperedResult.verdict.reasons).toContain(
      'changed_ciphertext_still_unreadable'
    )
  })

  it('blocks disallowed handoffs when dormant, malformed, non-distinct, missing, incomplete, tampered, post-cutover, or using an invalid or reused session', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-disallowed')
    const sourceReq = makeAttemptRequest(world.accountId, 'disallow_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'disallow_dst_1')

    const dormantRunner = createWorldRunner(world, {
      sessionPrefix: 'dormant-run',
    })
    const dormantResult = await dormantRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(dormantResult).toEqual({ ok: false, code: 'authority_unavailable' })
    expect(world.reloadLog).toEqual([])

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'disallow-run',
    })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq, { accountId: '' })
      )
    ).toEqual({ ok: false, code: 'invalid_binding' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq, {
          migrationVersion: 1 as typeof CONTINUITY_MIGRATION_VERSION,
        })
      )
    ).toEqual({ ok: false, code: 'invalid_binding' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq, { targetKeyEpoch: -1 })
      )
    ).toEqual({ ok: false, code: 'invalid_binding' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq, {
          targetKeyGeneration: 0,
        })
      )
    ).toEqual({ ok: false, code: 'invalid_binding' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, {
          ...destReq,
          attemptId: sourceReq.attemptId,
        })
      )
    ).toEqual({ ok: false, code: 'non_distinct_attempt' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, {
          ...destReq,
          challenge: sourceReq.challenge,
        })
      )
    ).toEqual({ ok: false, code: 'non_distinct_attempt' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, {
          ...destReq,
          probeObjectToken: sourceReq.probeObjectToken,
        })
      )
    ).toEqual({ ok: false, code: 'non_distinct_attempt' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq)
      )
    ).toEqual({ ok: false, code: 'invalid_session' })

    const partialRunner = createWorldRunner(world, {
      failOn: { phase: 'before', domain: 'photos', once: true },
      sessionPrefix: 'partial-before',
    })
    await expect(partialRunner.captureBefore(sourceReq)).rejects.toThrow()

    world.commitProtocolV2()

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq)
      )
    ).toEqual({ ok: false, code: 'source_baseline_invalid' })

    const missingReq = makeAttemptRequest(world.accountId, 'missing_src_1')
    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, missingReq, destReq)
      )
    ).toEqual({ ok: false, code: 'source_baseline_missing' })

    const postCutoverSource = makeAttemptRequest(
      world.accountId,
      'postcut_src_1'
    )
    await expect(runner.captureBefore(postCutoverSource)).rejects.toThrow(
      ContinuityCheckpointError
    )
    await expect(
      runner.resume({
        ...postCutoverSource,
        authoritativePhase: 'precommit',
      })
    ).rejects.toThrow(ContinuityCheckpointError)

    const forgedPostCutover = createInitialCheckpoint({
      accountId: world.accountId,
      attemptId: postCutoverSource.attemptId,
      challenge: postCutoverSource.challenge,
      probeObjectToken: postCutoverSource.probeObjectToken,
      deviceMode: postCutoverSource.deviceMode,
      now: world.now(),
    })
    forgedPostCutover.stage = 'after'
    forgedPostCutover.beforeCommitted = true
    forgedPostCutover.beforeFloor = { ...world.floor }
    forgedPostCutover.beforeBinding = {
      accountId: world.accountId,
      keyEpoch: world.keyEpoch,
      keyGeneration: world.keyGeneration,
      keyIdentityDigest: 'synthetic-digest',
      sessionProtocolVersion: 2,
      sessionAccepted: true,
      floor: { ...world.floor },
    }
    forgedPostCutover.reloadAudit.beforeReloadCount = 1
    for (const domain of Object.keys(
      forgedPostCutover.before
    ) as ContinuityDomain[]) {
      forgedPostCutover.before[domain].status = 'complete'
      forgedPostCutover.before[domain].completedAt = world.now()
    }
    forgedPostCutover.beforeBaselineSeal =
      computeBeforeBaselineSeal(forgedPostCutover)
    await world.checkpointStore.write(
      checkpointStorageKey(world.accountId, postCutoverSource.attemptId),
      sealCheckpoint(world.currentKey, forgedPostCutover, world.randomBytes(24))
    )
    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, postCutoverSource, destReq)
      )
    ).toEqual({ ok: false, code: 'source_baseline_invalid' })

    const tamperedWorld = await buildSyntheticLegacyFixture('handoff-tampered')
    const tamSrc = makeAttemptRequest(tamperedWorld.accountId, 'tamper_src_1')
    const tamDst = makeAttemptRequest(tamperedWorld.accountId, 'tamper_dst_1')
    const tamAuth = createFakeServerAuthority(tamperedWorld, {
      activeDestinationAttemptId: tamDst.attemptId,
      allowedSourceAttemptId: tamSrc.attemptId,
    })
    const tamRunner = createWorldRunner(tamperedWorld, {
      recoveryHandoffAuthority: tamAuth.port,
      sessionPrefix: 'tam-run',
    })
    await tamRunner.captureBefore(tamSrc)
    tamperedWorld.commitProtocolV2()

    const tamKey = checkpointStorageKey(
      tamperedWorld.accountId,
      tamSrc.attemptId
    )
    const opened = openCheckpoint(
      tamperedWorld.currentKey,
      tamperedWorld.checkpointStore.rawEntries()[tamKey],
      {
        accountId: tamperedWorld.accountId,
        attemptId: tamSrc.attemptId,
        challenge: tamSrc.challenge,
        probeObjectToken: tamSrc.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    const prevSessionId = opened.reloadAudit.seenSessionIds[0]

    const reusedSessionRunner = createWorldRunner(tamperedWorld, {
      recoveryHandoffAuthority: tamAuth.port,
      onLoadSession: (_ctx, base) => ({ ...base, sessionId: prevSessionId }),
    })
    expect(
      await reusedSessionRunner.handoffRecoveryBaseline(
        makeHandoffRequest(tamperedWorld, tamSrc, tamDst)
      )
    ).toEqual({ ok: false, code: 'session_reused' })

    const cachedKeyRunner = createWorldRunner(tamperedWorld, {
      recoveryHandoffAuthority: tamAuth.port,
      onLoadSession: (_ctx, base) => ({ ...base, usedCachedKey: true }),
    })
    expect(
      await cachedKeyRunner.handoffRecoveryBaseline(
        makeHandoffRequest(tamperedWorld, tamSrc, tamDst)
      )
    ).toEqual({ ok: false, code: 'invalid_session' })

    const oldOnlyRunner = createWorldRunner(tamperedWorld, {
      recoveryHandoffAuthority: tamAuth.port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        floor: { ...base.floor, serverMode: 'old_only' },
      }),
    })
    expect(
      await oldOnlyRunner.handoffRecoveryBaseline(
        makeHandoffRequest(tamperedWorld, tamSrc, tamDst)
      )
    ).toEqual({ ok: false, code: 'invalid_session' })

    opened.beforeBaselineSeal = 'forged-seal'
    await tamperedWorld.checkpointStore.write(
      tamKey,
      sealCheckpoint(
        tamperedWorld.currentKey,
        opened,
        tamperedWorld.randomBytes(24)
      )
    )
    expect(
      await tamRunner.handoffRecoveryBaseline(
        makeHandoffRequest(tamperedWorld, tamSrc, tamDst)
      )
    ).toEqual({ ok: false, code: 'source_baseline_invalid' })
    expect(tamAuth.calls).toHaveLength(0)
  })

  it('rejects stale, expired, spoofed, and revoked server authority both during handoff and on live revalidation before verifyAfter', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-spoofed-auth')
    const sourceReq = makeAttemptRequest(world.accountId, 'spoof_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'spoof_dst_1')
    const destKey = checkpointStorageKey(world.accountId, destReq.attemptId)

    await prepareOrphanCleanedSource(world, sourceReq)

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'spoof-run',
    })

    const spoofMutations: {
      name: string
      mutate: (
        base: Extract<
          ContinuityRecoveryHandoffAuthorization,
          { authorized: true }
        >
      ) => ContinuityRecoveryHandoffAuthorization
    }[] = [
      {
        name: 'not recovery attempt',
        mutate: (base) =>
          ({
            ...base,
            isRecovery: false,
          }) as unknown as ContinuityRecoveryHandoffAuthorization,
      },
      {
        name: 'not current attempt',
        mutate: (base) =>
          ({
            ...base,
            isCurrentAttempt: false,
          }) as unknown as ContinuityRecoveryHandoffAuthorization,
      },
      {
        name: 'terminal verified status',
        mutate: (base) =>
          ({
            ...base,
            attemptStatus: 'verified',
          }) as unknown as ContinuityRecoveryHandoffAuthorization,
      },
      {
        name: 'expired deadline',
        mutate: (base) => ({ ...base, deadlineAt: world.now() }),
      },
      {
        name: 'disabled rolloutStatus',
        mutate: (base) =>
          ({
            ...base,
            rolloutStatus: 'disabled',
          }) as unknown as ContinuityRecoveryHandoffAuthorization,
      },
      {
        name: 'verificationAndRecoveryOpen false',
        mutate: (base) =>
          ({
            ...base,
            verificationAndRecoveryOpen: false,
          }) as unknown as ContinuityRecoveryHandoffAuthorization,
      },
      {
        name: 'unremediated blocking incident',
        mutate: (base) =>
          ({
            ...base,
            unremediatedIncidentBlocking: true,
          }) as unknown as ContinuityRecoveryHandoffAuthorization,
      },
      {
        name: 'inconsistent sticky count',
        mutate: (base) => ({
          ...base,
          stickyIncidentPresent: true,
          stickyIncidentCount: 0,
        }),
      },
      {
        name: 'wrong accountId',
        mutate: (base) => ({ ...base, accountId: 'other-account' }),
      },
      {
        name: 'wrong sessionId',
        mutate: (base) => ({ ...base, sessionId: 'other-session' }),
      },
      {
        name: 'wrong destination challenge',
        mutate: (base) => ({
          ...base,
          destination: {
            ...base.destination,
            challenge: validChallenge('spoofed_chal'),
          },
        }),
      },
      {
        name: 'wrong source probe token',
        mutate: (base) => ({
          ...base,
          source: {
            ...base.source,
            probeObjectToken: validProbeObjectToken('spoofed_tok'),
          },
        }),
      },
      {
        name: 'wrong targetKeyEpoch',
        mutate: (base) => ({
          ...base,
          targetKeyEpoch: base.targetKeyEpoch + 1,
        }),
      },
      {
        name: 'wrong targetKeyGeneration',
        mutate: (base) => ({
          ...base,
          targetKeyGeneration: base.targetKeyGeneration + 1,
        }),
      },
      {
        name: 'explicit denial',
        mutate: () => ({ authorized: false, code: 'sticky_incident_blocked' }),
      },
    ]

    for (const scenario of spoofMutations) {
      authority.setOverride((_req, base) => scenario.mutate(base))
      const res = await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq)
      )
      expect(res.ok, scenario.name).toBe(false)
      if (!res.ok) expect(res.code, scenario.name).toBe('authority_denied')
      expect(
        world.checkpointStore.rawEntries()[destKey],
        scenario.name
      ).toBeUndefined()
    }

    authority.setOverride(undefined)
    const okHandoff = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(okHandoff.ok).toBe(true)

    const noAuthRunner = createWorldRunner(world, {
      sessionPrefix: 'no-auth-verify',
    })
    world.adapterCallLog.length = 0
    const noAuthRes = await noAuthRunner.verifyAfter(destReq)
    expect(noAuthRes.verdict.verdict).toBe('fail')
    expect(noAuthRes.verdict.commitEligible).toBe(false)
    expect(noAuthRes.verdict.reasons).toContain('invalid_attempt_binding')
    expect(world.adapterCallLog).toEqual([])

    authority.setActiveDestinationAttemptId(validAttemptId('superseded_a3'))
    const staleVerifyRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'stale-verify',
    })
    const staleRes = await staleVerifyRunner.verifyAfter(destReq)
    expect(staleRes.verdict.verdict).toBe('fail')
    expect(staleRes.verdict.reasons).toContain('invalid_attempt_binding')
    expect(world.adapterCallLog).toEqual([])

    const upgradeRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: {
        authorizeRecoveryBaselineHandoff: async () => {
          throw new HttpError(
            'client',
            426,
            'upgrade_required',
            null,
            'Upgrade required'
          )
        },
      },
      sessionPrefix: 'upgrade-verify',
    })
    await expect(upgradeRunner.verifyAfter(destReq)).rejects.toThrow(HttpError)

    const upgradeHandoffDst = makeAttemptRequest(world.accountId, 'upg_dst_1')
    const upgradeHandoffRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: {
        authorizeRecoveryBaselineHandoff: async () => {
          throw new AccountSessionError('upgrade', { status: 426 })
        },
      },
      sessionPrefix: 'upgrade-handoff',
    })
    await expect(
      upgradeHandoffRunner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, upgradeHandoffDst)
      )
    ).rejects.toThrow(AccountSessionError)
  })

  it('refuses to start probe if handoff authority deadline expires during after capture', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-expire-midrun')
    const sourceReq = makeAttemptRequest(world.accountId, 'exp_mid_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'exp_mid_dst_1')

    await prepareOrphanCleanedSource(world, sourceReq)

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
      deadlineOffsetMs: 5_000,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'exp-mid-handoff',
    })
    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, sourceReq, destReq)
        )
      ).ok
    ).toBe(true)

    const putSpy = vi.spyOn(world.probePort, 'put')
    const expiringRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'exp-mid-verify',
      onLoadSession: (ctx, base) => {
        if (ctx.phase === 'after') {
          const origList = world.backupSlots.values.bind(world.backupSlots)
          world.backupSlots.values = () => {
            world.advanceClock(10_000)
            world.backupSlots.values = origList
            return origList()
          }
        }
        return base
      },
    })
    const res = await expiringRunner.verifyAfter(destReq)
    expect(res.verdict.verdict).toBe('fail')
    expect(res.verdict.reasons).toContain('invalid_attempt_binding')
    expect(putSpy).not.toHaveBeenCalled()
  })

  it('never reuses old after, probe, or session success and never clears a sticky incident across handoff or chained recovery', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-no-reuse-sticky')
    const sourceReq = makeAttemptRequest(world.accountId, 'noreuse_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'noreuse_dst_1')
    const chainReq = makeAttemptRequest(world.accountId, 'noreuse_dst_2')

    const initialRunner = createWorldRunner(world, {
      sessionPrefix: 'noreuse-a1',
    })
    await initialRunner.captureBefore(sourceReq)
    world.commitProtocolV2()
    const a1Passed = await initialRunner.verifyAfter(sourceReq)
    expect(a1Passed.verdict.verdict).toBe('pass')
    expect(a1Passed.verdict.probe.status).toBe('pass')

    const sourceOpened = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, sourceReq.attemptId)
      ],
      {
        accountId: world.accountId,
        attemptId: sourceReq.attemptId,
        challenge: sourceReq.challenge,
        probeObjectToken: sourceReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    const oldAfterSessionId = sourceOpened.reloadAudit.afterSessionId!
    expect(oldAfterSessionId).toBeTruthy()

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
      stickyIncidentPresent: true,
      stickyIncidentCount: 2,
      unremediatedIncidentBlocking: false,
      rolloutStatus: 'paused',
    })
    const handoffRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'noreuse-handoff',
    })
    const handoff1 = await handoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(handoff1.ok).toBe(true)
    if (!handoff1.ok) throw new Error('Expected ok')
    expect(handoff1.stickyIncidentPresent).toBe(true)
    const handoffSessionId = authority.calls[0].sessionId

    const destOpened = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, destReq.attemptId)
      ],
      {
        accountId: world.accountId,
        attemptId: destReq.attemptId,
        challenge: destReq.challenge,
        probeObjectToken: destReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    expect(destOpened.afterBinding).toBeNull()
    expect(destOpened.afterFloor).toBeNull()
    expect(destOpened.probeOutcome).toBeNull()
    expect(destOpened.probeBinding).toBeNull()
    expect(destOpened.reloadAudit.afterReloadCount).toBe(0)
    expect(destOpened.reloadAudit.probeReloadCount).toBe(0)
    expect(destOpened.reloadAudit.seenSessionIds).toContain(oldAfterSessionId)
    expect(destOpened.reloadAudit.seenSessionIds).toContain(handoffSessionId)
    expect(destOpened.baselineHandoff?.stickyIncidentPresent).toBe(true)

    const clearingAuthority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
      stickyIncidentPresent: false,
      stickyIncidentCount: 0,
    })
    const clearAttemptRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: clearingAuthority.port,
      sessionPrefix: 'clear-sticky-verify',
    })
    const clearAttemptRes = await clearAttemptRunner.verifyAfter(destReq)
    expect(clearAttemptRes.verdict.verdict).toBe('fail')
    expect(clearAttemptRes.verdict.reasons).toContain('invalid_attempt_binding')

    const destReqFresh = makeAttemptRequest(world.accountId, 'noreuse_dst_3')
    authority.setActiveDestinationAttemptId(destReqFresh.attemptId)
    const handoffFresh = await handoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReqFresh)
    )
    expect(handoffFresh.ok).toBe(true)

    const noProbeRes = await createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'noprobe-verify',
    }).verifyAfter(destReqFresh, { runProbe: false })
    expect(noProbeRes.verdict.verdict).toBe('incomplete')
    expect(noProbeRes.verdict.reasons).toContain('probe_incomplete')

    const replaySessionRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionId: oldAfterSessionId,
      }),
    })
    const replaySessionRes = await replaySessionRunner.verifyAfter(destReqFresh)
    expect(replaySessionRes.verdict.verdict).toBe('incomplete')
    expect(replaySessionRes.verdict.reasons).toContain(
      'fresh_session_reload_unverified'
    )

    authority.setActiveDestinationAttemptId(chainReq.attemptId)
    authority.setAllowedSourceAttemptId(destReqFresh.attemptId)
    authority.setStickyIncident(false, 0)
    const blockedClearChain = await handoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, destReqFresh, chainReq)
    )
    expect(blockedClearChain).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'sticky_incident_blocked',
    })

    authority.setStickyIncident(true, 2)
    const cycleBack = await handoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, destReqFresh, sourceReq)
    )
    expect(cycleBack).toEqual({ ok: false, code: 'non_distinct_attempt' })

    const okChain = await handoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(world, destReqFresh, chainReq)
    )
    expect(okChain.ok).toBe(true)
    if (!okChain.ok) throw new Error('Expected ok chain')
    expect(okChain.originAttemptId).toBe(sourceReq.attemptId)
    expect(okChain.sourceAttemptId).toBe(destReqFresh.attemptId)
    expect(okChain.stickyIncidentPresent).toBe(true)

    const chainVerify = await createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'chain-verify',
    }).verifyAfter(chainReq)
    expect(chainVerify.verdict.verdict).toBe('pass')
    expect(chainVerify.verdict.commitEligible).toBe(true)
  })

  it('never claims clean-device success on a cached device and requires fresh recovery provenance on both handoff and verification', async () => {
    const returningWorld = await buildSyntheticLegacyFixture(
      'handoff-clean-returning'
    )
    const retSrc = makeAttemptRequest(
      returningWorld.accountId,
      'ret_src_1',
      'returning_device'
    )
    const cleanDst = makeAttemptRequest(
      returningWorld.accountId,
      'clean_dst_1',
      'clean_device_restore'
    )
    await prepareOrphanCleanedSource(returningWorld, retSrc)

    const retAuth = createFakeServerAuthority(returningWorld, {
      activeDestinationAttemptId: cleanDst.attemptId,
      allowedSourceAttemptId: retSrc.attemptId,
    })
    const retRunner = createWorldRunner(returningWorld, {
      recoveryHandoffAuthority: retAuth.port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyProvenance: 'fresh_recovery_key',
        usedCachedKey: false,
      }),
    })
    expect(
      await retRunner.handoffRecoveryBaseline(
        makeHandoffRequest(returningWorld, retSrc, cleanDst)
      )
    ).toEqual({ ok: false, code: 'clean_device_disallowed' })

    const cleanWorld = await buildSyntheticLegacyFixture('handoff-clean-mode')
    const cleanSrc = makeAttemptRequest(
      cleanWorld.accountId,
      'clean_src_1',
      'clean_device_restore'
    )
    const cleanDst2 = makeAttemptRequest(
      cleanWorld.accountId,
      'clean_dst_2',
      'clean_device_restore'
    )
    const cleanDst3 = makeAttemptRequest(
      cleanWorld.accountId,
      'clean_dst_3',
      'clean_device_restore'
    )
    await prepareOrphanCleanedSource(cleanWorld, cleanSrc)

    const cleanAuth = createFakeServerAuthority(cleanWorld, {
      activeDestinationAttemptId: cleanDst2.attemptId,
      allowedSourceAttemptId: cleanSrc.attemptId,
    })

    const keystoreHandoffRunner = createWorldRunner(cleanWorld, {
      recoveryHandoffAuthority: cleanAuth.port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyProvenance: 'device_keystore',
        usedCachedKey: false,
      }),
    })
    expect(
      await keystoreHandoffRunner.handoffRecoveryBaseline(
        makeHandoffRequest(cleanWorld, cleanSrc, cleanDst2)
      )
    ).toEqual({ ok: false, code: 'clean_device_disallowed' })

    const freshCleanHandoffRunner = createWorldRunner(cleanWorld, {
      recoveryHandoffAuthority: cleanAuth.port,
      sessionPrefix: 'clean-handoff',
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyProvenance: 'fresh_recovery_key',
        usedCachedKey: false,
      }),
    })
    const cleanHandoff = await freshCleanHandoffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(cleanWorld, cleanSrc, cleanDst2)
    )
    expect(cleanHandoff.ok).toBe(true)

    const keystoreVerifyRunner = createWorldRunner(cleanWorld, {
      recoveryHandoffAuthority: cleanAuth.port,
      sessionPrefix: 'clean-bad-verify',
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyProvenance: 'device_keystore',
        usedCachedKey: false,
      }),
    })
    const keystoreVerify = await keystoreVerifyRunner.verifyAfter(cleanDst2)
    expect(keystoreVerify.verdict.verdict).toBe('fail')
    expect(keystoreVerify.verdict.commitEligible).toBe(false)
    expect(keystoreVerify.verdict.reasons).toContain(
      'clean_device_recovery_unverified'
    )

    cleanAuth.setActiveDestinationAttemptId(cleanDst3.attemptId)
    expect(
      (
        await freshCleanHandoffRunner.handoffRecoveryBaseline(
          makeHandoffRequest(cleanWorld, cleanSrc, cleanDst3)
        )
      ).ok
    ).toBe(true)

    const freshCleanVerifyRunner = createWorldRunner(cleanWorld, {
      recoveryHandoffAuthority: cleanAuth.port,
      sessionPrefix: 'clean-good-verify',
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyProvenance: 'fresh_recovery_key',
        usedCachedKey: false,
      }),
    })
    const cleanVerify = await freshCleanVerifyRunner.verifyAfter(cleanDst3)
    expect(cleanVerify.verdict.verdict).toBe('pass')
    expect(cleanVerify.verdict.commitEligible).toBe(true)
    expect(cleanVerify.verdict.deviceMode).toBe('clean_device_restore')
    expect(cleanVerify.verdict.recovery.cleanDeviceFreshRecoveryVerified).toBe(
      true
    )
    expect(cleanVerify.verdict.recovery.cleanDeviceRecoveryMethod).toBe(
      'recovery_key'
    )
  })

  it('never silently permits a retry or handoff to erase a prior identity or floor failure', async () => {
    const floorWorld = await buildSyntheticLegacyFixture(
      'handoff-identity-floor'
    )
    const floorSrc = makeAttemptRequest(floorWorld.accountId, 'floor_src_1')
    const floorDst = makeAttemptRequest(floorWorld.accountId, 'floor_dst_1')
    const floorRunner = createWorldRunner(floorWorld, {
      sessionPrefix: 'floor-a1',
    })
    await floorRunner.captureBefore(floorSrc)
    floorWorld.commitProtocolV2()

    const downgradeRunner = createWorldRunner(floorWorld, {
      sessionPrefix: 'floor-downgrade',
      onLoadSession: (_ctx, base) => ({
        ...base,
        floor: { ...base.floor, protocolFloor: 1, committedProtocolFloor: 1 },
      }),
    })
    const failedFloor = await downgradeRunner.verifyAfter(floorSrc)
    expect(failedFloor.verdict.verdict).toBe('fail')
    expect(failedFloor.verdict.reasons).toContain(
      'postcommit_floor_not_committed'
    )

    const floorAuth = createFakeServerAuthority(floorWorld, {
      activeDestinationAttemptId: floorDst.attemptId,
      allowedSourceAttemptId: floorSrc.attemptId,
    })
    const handoffAfterFloorFail = await createWorldRunner(floorWorld, {
      recoveryHandoffAuthority: floorAuth.port,
      sessionPrefix: 'floor-handoff',
    }).handoffRecoveryBaseline(
      makeHandoffRequest(floorWorld, floorSrc, floorDst)
    )
    expect(handoffAfterFloorFail).toEqual({
      ok: false,
      code: 'source_identity_or_floor_failure',
    })
    expect(floorAuth.calls).toHaveLength(0)

    const rejectWorld = await buildSyntheticLegacyFixture(
      'handoff-source-rejected'
    )
    const rejSrc = makeAttemptRequest(rejectWorld.accountId, 'rej_src_1')
    const rejDst = makeAttemptRequest(rejectWorld.accountId, 'rej_dst_1')
    const rejRunner = createWorldRunner(rejectWorld, {
      sessionPrefix: 'rej-a1',
    })
    await rejRunner.captureBefore(rejSrc)
    rejectWorld.commitProtocolV2()

    const wrongAccountRunner = createWorldRunner(rejectWorld, {
      sessionPrefix: 'rej-wrong-acct',
      onLoadSession: (_ctx, base) => ({
        ...base,
        accountId: 'wrong-account-id',
      }),
    })
    const wrongAcctRes = await wrongAccountRunner.verifyAfter(rejSrc)
    expect(wrongAcctRes.verdict.reasons).toContain('account_binding_mismatch')

    const rejAuth = createFakeServerAuthority(rejectWorld, {
      activeDestinationAttemptId: rejDst.attemptId,
      allowedSourceAttemptId: rejSrc.attemptId,
    })
    const handoffAfterReject = await createWorldRunner(rejectWorld, {
      recoveryHandoffAuthority: rejAuth.port,
      sessionPrefix: 'rej-handoff',
    }).handoffRecoveryBaseline(makeHandoffRequest(rejectWorld, rejSrc, rejDst))
    expect(handoffAfterReject).toEqual({
      ok: false,
      code: 'source_identity_or_floor_failure',
    })
  })

  it('handles crash/retry idempotently and enforces existing-destination and replay safety while preserving source', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-crash-idempotent')
    const sourceReq = makeAttemptRequest(world.accountId, 'crash_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'crash_dst_1')
    const destKey = checkpointStorageKey(world.accountId, destReq.attemptId)
    const sourceKey = checkpointStorageKey(world.accountId, sourceReq.attemptId)

    await prepareOrphanCleanedSource(world, sourceReq)
    const sourceRawBefore = world.checkpointStore.rawEntries()[sourceKey]

    let crashNextDestWrite = true
    const flakyStore: CheckpointStore = {
      read: (key) => world.checkpointStore.read(key),
      write: async (key, value) => {
        if (key === destKey && crashNextDestWrite) {
          crashNextDestWrite = false
          throw new Error('simulated_disk_write_crash')
        }
        return world.checkpointStore.write(key, value)
      },
      remove: (key) => world.checkpointStore.remove(key),
    }

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      checkpointStore: flakyStore,
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'crash-handoff',
    })

    await expect(
      runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, destReq)
      )
    ).rejects.toThrow('simulated_disk_write_crash')
    expect(world.checkpointStore.rawEntries()[destKey]).toBeUndefined()
    expect(world.checkpointStore.rawEntries()[sourceKey]).toBe(sourceRawBefore)

    const firstSuccess = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(firstSuccess.ok).toBe(true)
    if (!firstSuccess.ok) throw new Error('Expected ok')
    expect(firstSuccess.deduplicated).toBe(false)

    const retrySuccess = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(retrySuccess.ok).toBe(true)
    if (!retrySuccess.ok) throw new Error('Expected ok')
    expect(retrySuccess.deduplicated).toBe(true)
    expect(authority.calls).toHaveLength(3)

    const freshVerify = await createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'crash-verify',
    }).verifyAfter(destReq)
    expect(freshVerify.verdict.verdict).toBe('pass')

    const replayAfterVerify = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(replayAfterVerify).toEqual({
      ok: false,
      code: 'destination_conflict',
    })

    const corruptDst = makeAttemptRequest(world.accountId, 'corrupt_dst_1')
    const corruptDstKey = checkpointStorageKey(
      world.accountId,
      corruptDst.attemptId
    )
    await world.checkpointStore.write(corruptDstKey, 'not-valid-ciphertext')
    authority.setActiveDestinationAttemptId(corruptDst.attemptId)
    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, sourceReq, corruptDst)
      )
    ).toEqual({ ok: false, code: 'destination_conflict' })
    expect(world.checkpointStore.rawEntries()[corruptDstKey]).toBe(
      'not-valid-ciphertext'
    )

    const existingBeforeWorld = await buildSyntheticLegacyFixture(
      'handoff-existing-before-dst'
    )
    const existingSrc = makeAttemptRequest(
      existingBeforeWorld.accountId,
      'ex_bef_src_1'
    )
    const existingBeforeDst = makeAttemptRequest(
      existingBeforeWorld.accountId,
      'existing_bef_1'
    )
    const preCommitRunner = createWorldRunner(existingBeforeWorld, {
      sessionPrefix: 'ex-bef-pre',
    })
    await preCommitRunner.captureBefore(existingSrc)
    await preCommitRunner.captureBefore(existingBeforeDst)
    existingBeforeWorld.commitProtocolV2()

    const existingBeforeKey = checkpointStorageKey(
      existingBeforeWorld.accountId,
      existingBeforeDst.attemptId
    )
    const existingBeforeRaw =
      existingBeforeWorld.checkpointStore.rawEntries()[existingBeforeKey]
    const exBefAuth = createFakeServerAuthority(existingBeforeWorld, {
      activeDestinationAttemptId: existingBeforeDst.attemptId,
      allowedSourceAttemptId: existingSrc.attemptId,
    })
    const exBefRunner = createWorldRunner(existingBeforeWorld, {
      recoveryHandoffAuthority: exBefAuth.port,
      sessionPrefix: 'ex-bef-handoff',
    })
    expect(
      await exBefRunner.handoffRecoveryBaseline(
        makeHandoffRequest(existingBeforeWorld, existingSrc, existingBeforeDst)
      )
    ).toEqual({ ok: false, code: 'destination_conflict' })
    expect(
      existingBeforeWorld.checkpointStore.rawEntries()[existingBeforeKey]
    ).toBe(existingBeforeRaw)

    const otherSrcWorld = await buildSyntheticLegacyFixture(
      'handoff-diff-source-conflict'
    )
    const srcA0 = makeAttemptRequest(otherSrcWorld.accountId, 'diff_src_a0')
    const srcA1 = makeAttemptRequest(otherSrcWorld.accountId, 'diff_src_a1')
    const sharedDst = makeAttemptRequest(otherSrcWorld.accountId, 'diff_dst_a2')
    const diffRunnerBase = createWorldRunner(otherSrcWorld, {
      sessionPrefix: 'diff-pre',
    })
    await diffRunnerBase.captureBefore(srcA0)
    await diffRunnerBase.captureBefore(srcA1)
    otherSrcWorld.commitProtocolV2()

    const diffAuth = createFakeServerAuthority(otherSrcWorld, {
      activeDestinationAttemptId: sharedDst.attemptId,
    })
    const diffRunner = createWorldRunner(otherSrcWorld, {
      recoveryHandoffAuthority: diffAuth.port,
      sessionPrefix: 'diff-handoff',
    })
    expect(
      (
        await diffRunner.handoffRecoveryBaseline(
          makeHandoffRequest(otherSrcWorld, srcA0, sharedDst)
        )
      ).ok
    ).toBe(true)
    const sharedDstKey = checkpointStorageKey(
      otherSrcWorld.accountId,
      sharedDst.attemptId
    )
    const sharedDstRaw =
      otherSrcWorld.checkpointStore.rawEntries()[sharedDstKey]
    expect(
      await diffRunner.handoffRecoveryBaseline(
        makeHandoffRequest(otherSrcWorld, srcA1, sharedDst)
      )
    ).toEqual({ ok: false, code: 'destination_conflict' })
    expect(otherSrcWorld.checkpointStore.rawEntries()[sharedDstKey]).toBe(
      sharedDstRaw
    )

    diffAuth.setStickyIncident(true, 1, false)
    const monotonicRetry = await diffRunner.handoffRecoveryBaseline(
      makeHandoffRequest(otherSrcWorld, srcA0, sharedDst)
    )
    expect(monotonicRetry.ok).toBe(true)
    if (!monotonicRetry.ok) throw new Error('Expected monotonic retry ok')
    expect(monotonicRetry.deduplicated).toBe(true)
    expect(monotonicRetry.stickyIncidentPresent).toBe(true)

    diffAuth.setStickyIncident(false, 0, false)
    const blockedVerifyAfterMonotonic = await createWorldRunner(otherSrcWorld, {
      recoveryHandoffAuthority: diffAuth.port,
      sessionPrefix: 'diff-verify-blocked',
    }).verifyAfter(sharedDst)
    expect(blockedVerifyAfterMonotonic.verdict.verdict).toBe('fail')
    expect(blockedVerifyAfterMonotonic.verdict.reasons).toContain(
      'invalid_attempt_binding'
    )

    expect(world.checkpointStore.rawEntries()[sourceKey]).toBe(sourceRawBefore)
  })

  it('serializes interleaved opposite-direction, duplicate, verify, and clear operations without deadlock', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-interleaving')
    const attemptA = makeAttemptRequest(world.accountId, 'interleave_aaa_1')
    const attemptB = makeAttemptRequest(world.accountId, 'interleave_bbb_1')
    const attemptC = makeAttemptRequest(world.accountId, 'interleave_ccc_1')

    await prepareOrphanCleanedSource(world, attemptA)

    const delayedAuthority: ContinuityRecoveryHandoffAuthorityPort = {
      authorizeRecoveryBaselineHandoff: async (req) => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        return {
          authorized: true,
          accountId: req.accountId,
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
          sessionId: req.sessionId,
          source: { ...req.source },
          destination: { ...req.destination },
          deviceMode: req.deviceMode,
          targetKeyEpoch: req.targetKeyEpoch,
          targetKeyGeneration: req.targetKeyGeneration,
          isRecovery: true,
          isCurrentAttempt: true,
          attemptStatus: 'started',
          deadlineAt: world.now() + 900_000,
          rolloutStatus: 'active',
          verificationAndRecoveryOpen: true,
          stickyIncidentPresent: false,
          stickyIncidentCount: 0,
          unremediatedIncidentBlocking: false,
        }
      },
    }

    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: delayedAuthority,
      sessionPrefix: 'interleave-run',
    })

    const [abFirst, baOpposite, abDuplicate] = await Promise.all([
      runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, attemptA, attemptB)
      ),
      runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, attemptB, attemptA)
      ),
      runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, attemptA, attemptB)
      ),
    ])

    expect(abFirst.ok).toBe(true)
    expect(abDuplicate.ok).toBe(true)
    if (abFirst.ok && abDuplicate.ok) {
      expect([abFirst.deduplicated, abDuplicate.deduplicated].sort()).toEqual([
        false,
        true,
      ])
    }
    expect(baOpposite).toEqual({ ok: false, code: 'non_distinct_attempt' })

    const [acHandoff, verifyB, clearA] = await Promise.all([
      runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, attemptA, attemptC)
      ),
      runner.verifyAfter(attemptB),
      runner.clearCheckpoint({
        accountId: world.accountId,
        attemptId: attemptA.attemptId,
      }),
    ])

    expect(clearA).toBeUndefined()
    expect(verifyB.verdict.verdict).toBe('pass')
    expect(acHandoff.ok || acHandoff.code === 'source_baseline_missing').toBe(
      true
    )
  })

  it('normalizes legacy checkpoints without baselineHandoff and rejects malformed or self-referential baselineHandoff metadata', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-checkpoint-schema')
    const req = makeAttemptRequest(world.accountId, 'schema_chk_1')

    const initial = createInitialCheckpoint({
      accountId: world.accountId,
      attemptId: req.attemptId,
      challenge: req.challenge,
      probeObjectToken: req.probeObjectToken,
      deviceMode: req.deviceMode,
      now: world.now(),
    })
    const withoutHandoff = { ...initial } as Record<string, unknown>
    delete withoutHandoff.baselineHandoff
    const legacySealed = sealCheckpoint(
      world.currentKey,
      withoutHandoff as typeof initial,
      world.randomBytes(24)
    )
    const openedLegacy = openCheckpoint(world.currentKey, legacySealed, {
      accountId: world.accountId,
      attemptId: req.attemptId,
      challenge: req.challenge,
      probeObjectToken: req.probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
    })
    expect(openedLegacy.baselineHandoff).toBeNull()

    const runner = createWorldRunner(world, { sessionPrefix: 'schema-run' })
    await runner.captureBefore(req)
    const rawKey = checkpointStorageKey(world.accountId, req.attemptId)
    const committed = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[rawKey],
      {
        accountId: world.accountId,
        attemptId: req.attemptId,
        challenge: req.challenge,
        probeObjectToken: req.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )

    const selfReferential = {
      ...committed,
      baselineHandoff: {
        originAttemptId: req.attemptId,
        originBeforeBaselineSeal: 'other-seal',
        sourceAttemptId: req.attemptId,
        sourceChallenge: validChallenge('other_src_chal'),
        sourceProbeObjectToken: validProbeObjectToken('other_src_tok'),
        sourceBeforeBaselineSeal: 'other-seal',
        lineage: [
          {
            attemptId: req.attemptId,
            challenge: validChallenge('other_src_chal'),
            probeObjectToken: validProbeObjectToken('other_src_tok'),
          },
        ],
        handedOffAt: world.now(),
        targetKeyEpoch: world.keyEpoch,
        targetKeyGeneration: world.keyGeneration,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
      },
    }
    selfReferential.beforeBaselineSeal =
      computeBeforeBaselineSeal(selfReferential)
    const badSealed = sealCheckpoint(
      world.currentKey,
      selfReferential,
      world.randomBytes(24)
    )
    expect(() =>
      openCheckpoint(world.currentKey, badSealed, {
        accountId: world.accountId,
        attemptId: req.attemptId,
        challenge: req.challenge,
        probeObjectToken: req.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      })
    ).toThrow(ContinuityCheckpointError)

    const inconsistentSticky = {
      ...committed,
      baselineHandoff: {
        originAttemptId: validAttemptId('other_orig_1'),
        originBeforeBaselineSeal: 'other-seal',
        sourceAttemptId: validAttemptId('other_src_1'),
        sourceChallenge: validChallenge('other_src_chal'),
        sourceProbeObjectToken: validProbeObjectToken('other_src_tok'),
        sourceBeforeBaselineSeal: 'other-seal',
        lineage: [
          {
            attemptId: validAttemptId('other_src_1'),
            challenge: validChallenge('other_src_chal'),
            probeObjectToken: validProbeObjectToken('other_src_tok'),
          },
        ],
        handedOffAt: world.now(),
        targetKeyEpoch: world.keyEpoch,
        targetKeyGeneration: world.keyGeneration,
        stickyIncidentPresent: true,
        stickyIncidentCount: 0,
      },
    }
    inconsistentSticky.beforeBaselineSeal =
      computeBeforeBaselineSeal(inconsistentSticky)
    const badStickySealed = sealCheckpoint(
      world.currentKey,
      inconsistentSticky,
      world.randomBytes(24)
    )
    expect(() =>
      openCheckpoint(world.currentKey, badStickySealed, {
        accountId: world.accountId,
        attemptId: req.attemptId,
        challenge: req.challenge,
        probeObjectToken: req.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      })
    ).toThrow(ContinuityCheckpointError)
  })

  it('rejects expiry during the final checkpoint write and retires the probe', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-save-expiry')
    const source = makeAttemptRequest(world.accountId, 'save_exp_src')
    const destination = makeAttemptRequest(world.accountId, 'save_exp_dst')
    await prepareOrphanCleanedSource(world, source)
    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destination.attemptId,
      allowedSourceAttemptId: source.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'save-exp',
    })
    const handoff = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, source, destination)
    )
    expect(handoff.ok).toBe(true)
    const key = checkpointStorageKey(world.accountId, destination.attemptId)
    const deadline = world.now() + 90_000
    authority.setDeadlineAt(deadline)
    const write = world.checkpointStore.write.bind(world.checkpointStore)
    vi.spyOn(world.checkpointStore, 'write').mockImplementation(
      async (k, v) => {
        await write(k, v)
        if (k !== key) return
        const saved = openCheckpoint(world.currentKey, v, {
          ...destination,
          migrationVersion: CONTINUITY_MIGRATION_VERSION,
        })
        if (
          saved.stage === 'complete' &&
          saved.probeOutcome?.status === 'pass'
        ) {
          world.advanceClock(deadline - world.now())
        }
      }
    )
    const result = await runner.verifyAfter(destination)
    expect(world.now()).toBe(deadline)
    expect(result.verdict.verdict).toBe('fail')
    expect(result.verdict.commitEligible).toBe(false)
    expect(result.verdict.reasons).toContain('invalid_attempt_binding')
    expect(result.probeRecovery.requiresFreshAttempt).toBe(true)
    const saved = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[key],
      {
        ...destination,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    expect(saved.probeOutcome?.status).not.toBe('pass')
    expect(saved.probeRecovery.requiresFreshAttempt).toBe(true)
  })

  it('rechecks authority after awaited operations, blocks pass on probe-delete expiry/revocation, keeps orphan cleanup possible, and preserves 426 and hard failures', async () => {
    const expiryWorld = await buildSyntheticLegacyFixture(
      'handoff-probe-delete-expiry'
    )
    const expSrc = makeAttemptRequest(expiryWorld.accountId, 'pdel_exp_src_1')
    const expDst = makeAttemptRequest(expiryWorld.accountId, 'pdel_exp_dst_1')
    await prepareOrphanCleanedSource(expiryWorld, expSrc)

    const expAuth = createFakeServerAuthority(expiryWorld, {
      activeDestinationAttemptId: expDst.attemptId,
      allowedSourceAttemptId: expSrc.attemptId,
    })
    const expRunner = createWorldRunner(expiryWorld, {
      recoveryHandoffAuthority: expAuth.port,
      sessionPrefix: 'pdel-exp-run',
    })
    expect(
      (
        await expRunner.handoffRecoveryBaseline(
          makeHandoffRequest(expiryWorld, expSrc, expDst)
        )
      ).ok
    ).toBe(true)

    const origDelete = expiryWorld.probePort.delete.bind(expiryWorld.probePort)
    vi.spyOn(expiryWorld.probePort, 'delete').mockImplementationOnce(
      async (...args) => {
        const res = await origDelete(...args)
        expiryWorld.advanceClock(1_000_000)
        return res
      }
    )
    const expRes = await expRunner.verifyAfter(expDst)
    expect(expRes.verdict.verdict).toBe('fail')
    expect(expRes.verdict.commitEligible).toBe(false)
    expect(expRes.verdict.reasons).toContain('invalid_attempt_binding')
    expect(expRes.probeRecovery.status).toBe('fresh_recovery_attempt_required')
    expect(expiryWorld.probePort.handles()).toEqual([])

    const revokeWorld = await buildSyntheticLegacyFixture(
      'handoff-probe-delete-revoke'
    )
    const revSrc = makeAttemptRequest(revokeWorld.accountId, 'pdel_rev_src_1')
    const revDst = makeAttemptRequest(revokeWorld.accountId, 'pdel_rev_dst_1')
    await prepareOrphanCleanedSource(revokeWorld, revSrc)
    const revAuth = createFakeServerAuthority(revokeWorld, {
      activeDestinationAttemptId: revDst.attemptId,
      allowedSourceAttemptId: revSrc.attemptId,
    })
    const revRunner = createWorldRunner(revokeWorld, {
      recoveryHandoffAuthority: revAuth.port,
      sessionPrefix: 'pdel-rev-run',
    })
    expect(
      (
        await revRunner.handoffRecoveryBaseline(
          makeHandoffRequest(revokeWorld, revSrc, revDst)
        )
      ).ok
    ).toBe(true)
    const origRevDelete = revokeWorld.probePort.delete.bind(
      revokeWorld.probePort
    )
    vi.spyOn(revokeWorld.probePort, 'delete').mockImplementationOnce(
      async (...args) => {
        const res = await origRevDelete(...args)
        revAuth.revoke('stale_attempt')
        return res
      }
    )
    const revRes = await revRunner.verifyAfter(revDst)
    expect(revRes.verdict.verdict).toBe('fail')
    expect(revRes.verdict.reasons).toContain('invalid_attempt_binding')
    expect(revRes.probeRecovery.status).toBe('fresh_recovery_attempt_required')

    const upgradeAfterProbeWorld = await buildSyntheticLegacyFixture(
      'handoff-probe-post-426'
    )
    const upgSrc = makeAttemptRequest(
      upgradeAfterProbeWorld.accountId,
      'p426_src_1'
    )
    const upgDst = makeAttemptRequest(
      upgradeAfterProbeWorld.accountId,
      'p426_dst_1'
    )
    await prepareOrphanCleanedSource(upgradeAfterProbeWorld, upgSrc)
    let authCalls = 0
    const upgAuth = createFakeServerAuthority(upgradeAfterProbeWorld, {
      activeDestinationAttemptId: upgDst.attemptId,
      allowedSourceAttemptId: upgSrc.attemptId,
      overrideResponse: (_req, base) => {
        authCalls += 1
        if (authCalls === 5) {
          throw new HttpError(
            'client',
            426,
            'upgrade_required',
            null,
            'Upgrade required'
          )
        }
        return base
      },
    })
    const upgRunner = createWorldRunner(upgradeAfterProbeWorld, {
      recoveryHandoffAuthority: upgAuth.port,
      sessionPrefix: 'p426-run',
    })
    expect(
      (
        await upgRunner.handoffRecoveryBaseline(
          makeHandoffRequest(upgradeAfterProbeWorld, upgSrc, upgDst)
        )
      ).ok
    ).toBe(true)
    await expect(upgRunner.verifyAfter(upgDst)).rejects.toThrow(HttpError)

    const cleanupWorld = await buildSyntheticLegacyFixture(
      'handoff-expired-orphan-cleanup'
    )
    const clnSrc = makeAttemptRequest(cleanupWorld.accountId, 'cln_src_1')
    const clnDst = makeAttemptRequest(cleanupWorld.accountId, 'cln_dst_1')
    await prepareOrphanCleanedSource(cleanupWorld, clnSrc)
    const clnAuth = createFakeServerAuthority(cleanupWorld, {
      activeDestinationAttemptId: clnDst.attemptId,
      allowedSourceAttemptId: clnSrc.attemptId,
    })
    let failGetOnce = true
    let failDeleteOnce = true
    const flakyProbePort: ContinuityProbePort = {
      put: (handle, blob, meta) =>
        cleanupWorld.probePort.put(handle, blob, meta),
      get: async (handle, ctx) => {
        if (failGetOnce) {
          failGetOnce = false
          const entry = await cleanupWorld.probePort.get(handle, ctx)
          if (!entry) return null
          const corrupted = new Uint8Array(entry.blob)
          corrupted[corrupted.length - 1] ^= 0xff
          return { ...entry, blob: corrupted }
        }
        return cleanupWorld.probePort.get(handle, ctx)
      },
      delete: async (handle, ctx) => {
        if (failDeleteOnce) {
          failDeleteOnce = false
          throw new Error('simulated_delete_fail')
        }
        return cleanupWorld.probePort.delete(handle, ctx)
      },
    }
    const clnRunner = createWorldRunner(cleanupWorld, {
      recoveryHandoffAuthority: clnAuth.port,
      probePort: flakyProbePort,
      sessionPrefix: 'cln-run',
    })
    expect(
      (
        await clnRunner.handoffRecoveryBaseline(
          makeHandoffRequest(cleanupWorld, clnSrc, clnDst)
        )
      ).ok
    ).toBe(true)

    const failedProbe = await clnRunner.verifyAfter(clnDst)
    expect(failedProbe.verdict.verdict).toBe('fail')
    expect(failedProbe.verdict.reasons).toContain('probe_failed')
    expect(failedProbe.verdict.reasons).toContain('probe_cleanup_failed')
    expect(failedProbe.probeRecovery.status).toBe('cleanup_pending')
    expect(cleanupWorld.probePort.handles()).toHaveLength(1)

    cleanupWorld.advanceClock(1_000_000)
    cleanupWorld.adapterCallLog.length = 0
    const cleanedAfterExpiry = await clnRunner.verifyAfter(clnDst)
    expect(cleanedAfterExpiry.verdict.verdict).toBe('fail')
    expect(cleanedAfterExpiry.verdict.reasons).toContain(
      'invalid_attempt_binding'
    )
    expect(cleanedAfterExpiry.verdict.reasons).toContain('probe_failed')
    expect(cleanedAfterExpiry.probeRecovery.status).toBe(
      'fresh_recovery_attempt_required'
    )
    expect(cleanupWorld.probePort.handles()).toEqual([])
    expect(cleanupWorld.adapterCallLog).toEqual([])
  })

  it('blocks captureBefore and resume precommit under committed v2 even after clearCheckpoint while preserving historical committed baseline reads and normal precommit v1', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-no-v2-recapture')
    const sourceReq = makeAttemptRequest(world.accountId, 'v2recap_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'v2recap_dst_1')
    const freshReq = makeAttemptRequest(world.accountId, 'v2recap_new_1')

    await prepareOrphanCleanedSource(world, sourceReq)

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'v2recap-run',
    })

    world.adapterCallLog.length = 0
    const historicalRead = await runner.captureBefore(sourceReq)
    expect(historicalRead.baselineComplete).toBe(true)
    expect(historicalRead.beforeCommitted).toBe(true)
    expect(world.adapterCallLog).toEqual([])

    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, sourceReq, destReq)
        )
      ).ok
    ).toBe(true)

    await runner.clearCheckpoint(destReq)

    world.adapterCallLog.length = 0
    await expect(runner.captureBefore(destReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    await expect(
      runner.resume({
        ...destReq,
        authoritativePhase: 'precommit',
      })
    ).rejects.toThrow(ContinuityCheckpointError)
    await expect(runner.captureBefore(freshReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    expect(world.adapterCallLog).toEqual([])
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, destReq.attemptId)
      ]
    ).toBeUndefined()
  })

  it('durably latches sticky incident state and monotonic sticky counts first observed during verifyAfter and rejects rollback or declining counts', async () => {
    const world = await buildSyntheticLegacyFixture(
      'handoff-sticky-verify-latch'
    )
    const sourceReq = makeAttemptRequest(world.accountId, 'stickyl_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'stickyl_dst_1')
    const chainReq = makeAttemptRequest(world.accountId, 'stickyl_dst_2')

    await prepareOrphanCleanedSource(world, sourceReq)

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
      stickyIncidentPresent: false,
      stickyIncidentCount: 0,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'stickyl-run',
    })

    const initialHandoff = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, destReq)
    )
    expect(initialHandoff.ok).toBe(true)
    if (!initialHandoff.ok) throw new Error('Expected ok')
    expect(initialHandoff.stickyIncidentPresent).toBe(false)
    expect(initialHandoff.stickyIncidentCount).toBe(0)

    authority.setStickyIncident(true, 1)
    const partialVerify1 = await runner.verifyAfter(destReq, {
      runProbe: false,
    })
    expect(partialVerify1.verdict.verdict).toBe('incomplete')

    authority.setStickyIncident(false, 0)
    const clearedAttempt = await runner.verifyAfter(destReq)
    expect(clearedAttempt.verdict.verdict).toBe('fail')
    expect(clearedAttempt.verdict.reasons).toContain('invalid_attempt_binding')

    authority.setStickyIncident(true, 3)
    const partialVerify2 = await runner.verifyAfter(destReq, {
      runProbe: false,
    })
    expect(partialVerify2.verdict.verdict).toBe('incomplete')

    authority.setStickyIncident(true, 2)
    const declinedVerify = await runner.verifyAfter(destReq)
    expect(declinedVerify.verdict.verdict).toBe('fail')
    expect(declinedVerify.verdict.reasons).toContain('invalid_attempt_binding')

    authority.setActiveDestinationAttemptId(chainReq.attemptId)
    authority.setAllowedSourceAttemptId(destReq.attemptId)
    const declinedChain = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, destReq, chainReq)
    )
    expect(declinedChain).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'sticky_incident_blocked',
    })

    authority.setStickyIncident(true, 3)
    const validChain = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, destReq, chainReq)
    )
    expect(validChain.ok).toBe(true)
    if (!validChain.ok) throw new Error('Expected valid chain')
    expect(validChain.stickyIncidentPresent).toBe(true)
    expect(validChain.stickyIncidentCount).toBe(3)
  })

  it('snapshots request fields against mutation during authority/loader awaits, prevents destination or verification redirection, and allowlists authority denial codes', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-request-snapshot')
    const sourceReq = makeAttemptRequest(world.accountId, 'snap_src_1')
    const destReq = makeAttemptRequest(world.accountId, 'snap_dst_1')
    const otherDst = makeAttemptRequest(world.accountId, 'snap_other_2')
    const spoofedDst = makeAttemptRequest(world.accountId, 'snap_spoof_3')

    await prepareOrphanCleanedSource(world, sourceReq)

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: destReq.attemptId,
      allowedSourceAttemptId: sourceReq.attemptId,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'snap-run',
    })

    const mutableHandoffReq = makeHandoffRequest(world, sourceReq, destReq)
    authority.setOverride((_req, base) => {
      mutableHandoffReq.destination = { ...otherDst }
      mutableHandoffReq.source.attemptId = otherDst.attemptId
      return base
    })
    const snapResult = await runner.handoffRecoveryBaseline(mutableHandoffReq)
    expect(snapResult.ok).toBe(true)
    if (!snapResult.ok) throw new Error('Expected ok')
    expect(snapResult.destinationAttemptId).toBe(destReq.attemptId)
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, otherDst.attemptId)
      ]
    ).toBeUndefined()
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, destReq.attemptId)
      ]
    ).toBeDefined()

    const mutableVerifyReq = { ...destReq }
    authority.setOverride((_req, base) => {
      mutableVerifyReq.attemptId = otherDst.attemptId
      mutableVerifyReq.challenge = otherDst.challenge
      mutableVerifyReq.probeObjectToken = otherDst.probeObjectToken
      return base
    })
    const verifyRes = await runner.verifyAfter(mutableVerifyReq)
    expect(verifyRes.verdict.verdict).toBe('pass')
    expect(verifyRes.verdict.attemptId).toBe(destReq.attemptId)
    expect(verifyRes.verdict.challenge).toBe(destReq.challenge)
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, otherDst.attemptId)
      ]
    ).toBeUndefined()

    authority.setActiveDestinationAttemptId(spoofedDst.attemptId)
    authority.setOverride((req, base) => {
      req.destination.attemptId = otherDst.attemptId
      return {
        ...base,
        destination: {
          ...base.destination,
          attemptId: otherDst.attemptId,
        },
      }
    })
    const mutatedArgRes = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, spoofedDst)
    )
    expect(mutatedArgRes).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'binding_mismatch',
    })
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, otherDst.attemptId)
      ]
    ).toBeUndefined()
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, spoofedDst.attemptId)
      ]
    ).toBeUndefined()

    authority.setOverride(
      () =>
        ({
          authorized: false,
          code: 'arbitrary-untrusted-server-message-secret',
        }) as unknown as ContinuityRecoveryHandoffAuthorization
    )
    const arbitraryCodeRes = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, sourceReq, spoofedDst)
    )
    expect(arbitraryCodeRes).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'not_authorized',
    })
  })

  it('refuses clearCheckpoint while probe cleanup is pending and preserves rejection, spent, superseded, and sticky tombstones across clearCheckpoint', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-clear-tombstones')
    const srcReq = makeAttemptRequest(world.accountId, 'clr_src_1')
    const dstReq = makeAttemptRequest(world.accountId, 'clr_dst_1')
    const dst2Req = makeAttemptRequest(world.accountId, 'clr_dst_2')

    let failDelete = true
    const stickyCleanupPort: ContinuityProbePort = {
      put: (h, b, m) => world.probePort.put(h, b, m),
      get: (h, c) => world.probePort.get(h, c),
      delete: async (h, c) => {
        if (failDelete) {
          failDelete = false
          throw new Error('simulated_delete_error')
        }
        return world.probePort.delete(h, c)
      },
    }
    const baseRunner = createWorldRunner(world, {
      probePort: stickyCleanupPort,
      sessionPrefix: 'clr-base',
    })
    await baseRunner.captureBefore(srcReq)
    world.commitProtocolV2()

    const pendingRes = await baseRunner.verifyAfter(srcReq)
    expect(pendingRes.probeRecovery.status).toBe('cleanup_pending')
    await expect(baseRunner.clearCheckpoint(srcReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    const cleanedRes = await baseRunner.verifyAfter(srcReq)
    expect(cleanedRes.probeRecovery.status).toBe(
      'fresh_recovery_attempt_required'
    )

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: dstReq.attemptId,
      allowedSourceAttemptId: srcReq.attemptId,
      stickyIncidentPresent: true,
      stickyIncidentCount: 2,
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'clr-handoff',
    })
    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, srcReq, dstReq)
        )
      ).ok
    ).toBe(true)

    await runner.clearCheckpoint(dstReq)

    const reuseClearedDst = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, srcReq, dstReq)
    )
    expect(reuseClearedDst).toEqual({ ok: false, code: 'destination_conflict' })

    authority.setActiveDestinationAttemptId(dst2Req.attemptId)
    authority.setStickyIncident(false, 0)
    const stickyPreservedAfterClear = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, srcReq, dst2Req)
    )
    expect(stickyPreservedAfterClear).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'sticky_incident_blocked',
    })

    authority.setStickyIncident(true, 1)
    const decliningCountAfterClear = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, srcReq, dst2Req)
    )
    expect(decliningCountAfterClear).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'sticky_incident_blocked',
    })

    const rejWorld = await buildSyntheticLegacyFixture('handoff-clear-reject')
    const rejSrc = makeAttemptRequest(rejWorld.accountId, 'clr_rej_src')
    const rejDst = makeAttemptRequest(rejWorld.accountId, 'clr_rej_dst')
    const rejBase = createWorldRunner(rejWorld, { sessionPrefix: 'clr-rej' })
    await rejBase.captureBefore(rejSrc)
    rejWorld.commitProtocolV2()
    await createWorldRunner(rejWorld, {
      onLoadSession: (_ctx, base) => ({ ...base, accountId: 'other-acct' }),
    }).verifyAfter(rejSrc)

    await rejBase.clearCheckpoint(rejSrc)
    const rejAuth = createFakeServerAuthority(rejWorld, {
      activeDestinationAttemptId: rejDst.attemptId,
      allowedSourceAttemptId: rejSrc.attemptId,
    })
    const afterClearRej = await createWorldRunner(rejWorld, {
      recoveryHandoffAuthority: rejAuth.port,
    }).handoffRecoveryBaseline(makeHandoffRequest(rejWorld, rejSrc, rejDst))
    expect(afterClearRej).toEqual({
      ok: false,
      code: 'source_identity_or_floor_failure',
    })
  })

  it('rechecks authority on probe-read fresh session and rejects revocation or 426 during probe read', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-probe-read-auth')
    const srcReq = makeAttemptRequest(world.accountId, 'pread_src_1')
    const dstReq = makeAttemptRequest(world.accountId, 'pread_dst_1')
    const dst2Req = makeAttemptRequest(world.accountId, 'pread_dst_2')

    await prepareOrphanCleanedSource(world, srcReq)

    let calls = 0
    const auth = createFakeServerAuthority(world, {
      activeDestinationAttemptId: dstReq.attemptId,
      allowedSourceAttemptId: srcReq.attemptId,
      overrideResponse: (_req, base) => {
        calls += 1
        if (calls === 4) {
          return { authorized: false, code: 'stale_attempt' }
        }
        return base
      },
    })
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: auth.port,
      sessionPrefix: 'pread-run',
    })
    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, srcReq, dstReq)
        )
      ).ok
    ).toBe(true)

    const revokedRead = await runner.verifyAfter(dstReq)
    expect(revokedRead.verdict.verdict).toBe('fail')
    expect(revokedRead.verdict.commitEligible).toBe(false)
    expect(revokedRead.verdict.reasons).toContain('invalid_attempt_binding')
    expect(revokedRead.verdict.reasons).toContain('probe_failed')
    expect(world.probePort.handles()).toEqual([])

    calls = 0
    auth.setActiveDestinationAttemptId(dst2Req.attemptId)
    auth.setOverride((_req, base) => {
      calls += 1
      if (calls === 4) {
        throw new AccountSessionError('upgrade', { status: 426 })
      }
      return base
    })
    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, srcReq, dst2Req)
        )
      ).ok
    ).toBe(true)
    await expect(runner.verifyAfter(dst2Req)).rejects.toThrow(
      AccountSessionError
    )
  })

  it('rejects ancestor attemptId, challenge, and probeObjectToken reuse across A->B->C->D->B even after clearCheckpoint and fails closed on lineage overflow', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-multihop-lineage')
    const reqA = makeAttemptRequest(world.accountId, 'hop_aaa_1')
    const reqB = makeAttemptRequest(world.accountId, 'hop_bbb_2')
    const reqC = makeAttemptRequest(world.accountId, 'hop_ccc_3')
    const reqD = makeAttemptRequest(world.accountId, 'hop_ddd_4')

    await prepareOrphanCleanedSource(world, reqA)

    const authority = createFakeServerAuthority(world)
    const runner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'hop-run',
    })

    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, reqA, reqB)
        )
      ).ok
    ).toBe(true)
    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, reqB, reqC)
        )
      ).ok
    ).toBe(true)
    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, reqC, reqD)
        )
      ).ok
    ).toBe(true)

    await runner.clearCheckpoint(reqB)

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, reqD, reqB)
      )
    ).toEqual({ ok: false, code: 'non_distinct_attempt' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, reqD, {
          ...makeAttemptRequest(world.accountId, 'hop_eee_5'),
          challenge: reqB.challenge,
        })
      )
    ).toEqual({ ok: false, code: 'non_distinct_attempt' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, reqD, {
          ...makeAttemptRequest(world.accountId, 'hop_fff_6'),
          probeObjectToken: reqB.probeObjectToken,
        })
      )
    ).toEqual({ ok: false, code: 'non_distinct_attempt' })

    let prev = reqD
    for (let depth = 4; depth <= MAX_HANDOFF_LINEAGE_DEPTH; depth += 1) {
      const next = makeAttemptRequest(world.accountId, `hop_depth_${depth}`)
      const step = await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, prev, next)
      )
      expect(step.ok, `depth ${depth}`).toBe(true)
      prev = next
    }
    const overflowDst = makeAttemptRequest(world.accountId, 'hop_overflow_17')
    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, prev, overflowDst)
      )
    ).toEqual({ ok: false, code: 'handoff_lineage_exceeded' })
  })

  it('prevents superseded source A from ever returning pass on verifyAfter/resume after A->B without overwriting source baseline and supports idempotent interrupted retry', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-superseded-source')
    const reqA = makeAttemptRequest(world.accountId, 'sup_aaa_1')
    const reqB = makeAttemptRequest(world.accountId, 'sup_bbb_2')
    const keyA = checkpointStorageKey(world.accountId, reqA.attemptId)
    const keyB = checkpointStorageKey(world.accountId, reqB.attemptId)

    const initialRunner = createWorldRunner(world, {
      sessionPrefix: 'sup-init',
    })
    await initialRunner.captureBefore(reqA)
    world.commitProtocolV2()
    const passedA = await initialRunner.verifyAfter(reqA)
    expect(passedA.verdict.verdict).toBe('pass')
    expect(passedA.verdict.commitEligible).toBe(true)
    const rawABeforeHandoff = world.checkpointStore.rawEntries()[keyA]

    let failDestSaveOnce = true
    const crashBeforeDestStore: CheckpointStore = {
      read: (k) => world.checkpointStore.read(k),
      write: async (k, v) => {
        if (k === keyB && failDestSaveOnce) {
          failDestSaveOnce = false
          throw new Error('simulated_crash_after_supersede_before_dest')
        }
        return world.checkpointStore.write(k, v)
      },
      remove: (k) => world.checkpointStore.remove(k),
    }

    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: reqB.attemptId,
      allowedSourceAttemptId: reqA.attemptId,
    })
    const runner = createWorldRunner(world, {
      checkpointStore: crashBeforeDestStore,
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'sup-run',
    })

    await expect(
      runner.handoffRecoveryBaseline(makeHandoffRequest(world, reqA, reqB))
    ).rejects.toThrow('simulated_crash_after_supersede_before_dest')

    expect(world.checkpointStore.rawEntries()[keyA]).toBe(rawABeforeHandoff)
    expect(world.checkpointStore.rawEntries()[keyB]).toBeUndefined()

    const blockedADuringCrash = await runner.verifyAfter(reqA)
    expect(blockedADuringCrash.verdict.verdict).toBe('fail')
    expect(blockedADuringCrash.verdict.commitEligible).toBe(false)
    expect(blockedADuringCrash.verdict.reasons).toContain(
      'invalid_attempt_binding'
    )

    const retryHandoff = await runner.handoffRecoveryBaseline(
      makeHandoffRequest(world, reqA, reqB)
    )
    expect(retryHandoff.ok).toBe(true)
    expect(world.checkpointStore.rawEntries()[keyB]).toBeDefined()

    const blockedAResume = await runner.resume({
      ...reqA,
      authoritativePhase: 'postcommit',
    })
    expect(blockedAResume.phase).toBe('postcommit')
    if (blockedAResume.phase === 'postcommit') {
      expect(blockedAResume.after.verdict.verdict).toBe('fail')
      expect(blockedAResume.after.verdict.commitEligible).toBe(false)
      expect(blockedAResume.after.verdict.reasons).toContain(
        'invalid_attempt_binding'
      )
    }

    const passB = await createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'sup-verify-b',
    }).verifyAfter(reqB)
    expect(passB.verdict.verdict).toBe('pass')
    expect(passB.verdict.commitEligible).toBe(true)
  })

  it('disqualifies source with prior recovery credentialChecks floor/capability failure and unions source seenSessionIds on dedup handoff', async () => {
    const capWorld = await buildSyntheticLegacyFixture(
      'handoff-recovery-checks-fail'
    )
    const capSrc = makeAttemptRequest(capWorld.accountId, 'cap_src_1')
    const capDst = makeAttemptRequest(capWorld.accountId, 'cap_dst_1')

    const capBaseRunner = createWorldRunner(capWorld, {
      sessionPrefix: 'cap-base',
    })
    await capBaseRunner.captureBefore(capSrc)
    capWorld.commitProtocolV2()

    const badRecoveryRunner = createContinuityRunner({
      loader: {
        loadFresh: async (ctx) => {
          capWorld.reloadLog.push(ctx)
          return {
            accountId: capWorld.accountId,
            accountKey: new Uint8Array(capWorld.currentKey),
            keyEpoch: capWorld.keyEpoch,
            keyGeneration: capWorld.keyGeneration,
            keyHistory: capWorld.keyHistory,
            sessionId: `cap-bad-sess-${capWorld.reloadLog.length}`,
            sessionProtocolVersion: 2,
            sessionAccepted: true,
            keyProvenance: 'device_keystore',
            usedCachedKey: false,
            freshSessionReload: true,
            freshKeyReload: true,
            plaintextCacheBypassed: true,
            floor: { ...capWorld.floor },
          }
        },
      },
      adapters: {
        backup: createBackupContinuityAdapter({
          slots: {
            list: async () =>
              [...capWorld.backupSlots.values()].map((e) => e.slot),
            get: async (slotId) => {
              const entry = capWorld.backupSlots.get(slotId)!
              return { blob: new Uint8Array(entry.blob), etag: entry.etag }
            },
          },
          localFiles: async () => capWorld.localBackupFiles,
        }),
        sync: createSyncContinuityAdapter({
          reader: {
            listSlots: async () => ({
              seq: capWorld.syncChanges.length,
              slots: [...capWorld.syncSlots.values()].map((e) => e.slot),
            }),
            getSlot: async (slotId) =>
              new Uint8Array(capWorld.syncSlots.get(slotId)!.blob),
            listChanges: async (callerSlotId, afterSequence) => ({
              sequence: capWorld.syncChanges.at(-1)?.sequence ?? 0,
              slots: [],
              changes: capWorld.syncChanges.filter(
                (c) => c.sequence > afterSequence && c.slotId !== callerSlotId
              ),
              more: false,
              snapshotReaders: false,
              requestedAt: null,
              photos: true,
            }),
          },
          sealedSnapshots: async () => capWorld.sealedSnapshots,
          localUnsyncedEdits: async () => capWorld.localUnsyncedEdits,
        }),
        photos: createPhotoContinuityAdapter({
          reader: {
            list: async () => ({
              photos: [...capWorld.photos.values()].map((e) => e.meta),
              cursor: null,
            }),
            get: async (name) => ({
              blob: new Uint8Array(capWorld.photos.get(name)!.blob),
            }),
          },
          sealedPhotos: async () => capWorld.sealedPhotos,
          localUnsyncedPhotos: async () => capWorld.localUnsyncedPhotos,
          expectedAttachmentFilenames: async () => capWorld.expectedAttachments,
        }),
        shared: createSharedDataContinuityAdapter({
          readSpaces: async () => capWorld.spaces,
          readBuddies: async () => capWorld.buddies,
        }),
        recovery: createRecoveryContinuityAdapter({
          readRecoveryInputs: async () => ({
            recoveryKeyText: capWorld.recoveryKeyText,
            passkey: {
              credentialId: capWorld.passkey.credentialId,
              prfOutput: capWorld.passkey.prfOutput,
              wraps: capWorld.passkey.wraps,
            },
            sealedKeyHistory: capWorld.sealedKeyHistory,
            protocolFloor: 1,
            serverCapabilities: ['legacy_v1', 'old_only'],
          }),
        }),
      },
      checkpointStore: capWorld.checkpointStore,
      probePort: capWorld.probePort,
      randomBytes: capWorld.randomBytes,
      now: capWorld.now,
    })

    const badCredRes = await badRecoveryRunner.verifyAfter(capSrc, {
      runProbe: false,
    })
    expect(badCredRes.verdict.verdict).toBe('fail')
    expect(badCredRes.verdict.reasons).toContain('old_only_server_forbidden')
    expect(badCredRes.verdict.reasons).toContain(
      'postcommit_floor_not_committed'
    )

    const capAuth = createFakeServerAuthority(capWorld, {
      activeDestinationAttemptId: capDst.attemptId,
      allowedSourceAttemptId: capSrc.attemptId,
    })
    const capHandoffRes = await createWorldRunner(capWorld, {
      recoveryHandoffAuthority: capAuth.port,
      sessionPrefix: 'cap-handoff',
    }).handoffRecoveryBaseline(makeHandoffRequest(capWorld, capSrc, capDst))
    expect(capHandoffRes).toEqual({
      ok: false,
      code: 'source_identity_or_floor_failure',
    })

    const unionWorld = await buildSyntheticLegacyFixture(
      'handoff-dedup-union-sessions'
    )
    const uSrc = makeAttemptRequest(unionWorld.accountId, 'uni_src_1')
    const uDst = makeAttemptRequest(unionWorld.accountId, 'uni_dst_1')
    await prepareOrphanCleanedSource(unionWorld, uSrc)

    const uAuth = createFakeServerAuthority(unionWorld, {
      activeDestinationAttemptId: uDst.attemptId,
      allowedSourceAttemptId: uSrc.attemptId,
    })
    const uRunner = createWorldRunner(unionWorld, {
      recoveryHandoffAuthority: uAuth.port,
      sessionPrefix: 'uni-handoff',
    })
    expect(
      (
        await uRunner.handoffRecoveryBaseline(
          makeHandoffRequest(unionWorld, uSrc, uDst)
        )
      ).ok
    ).toBe(true)

    const lateSourceSessionId = 'late-source-session-id'
    await createWorldRunner(unionWorld, {
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionId: lateSourceSessionId,
      }),
    }).verifyAfter(uSrc)

    const dedupRes = await uRunner.handoffRecoveryBaseline(
      makeHandoffRequest(unionWorld, uSrc, uDst)
    )
    expect(dedupRes.ok).toBe(true)
    if (!dedupRes.ok) throw new Error('Expected ok dedup')
    expect(dedupRes.deduplicated).toBe(true)

    const replayLateSession = await createWorldRunner(unionWorld, {
      recoveryHandoffAuthority: uAuth.port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionId: lateSourceSessionId,
      }),
    }).verifyAfter(uDst)
    expect(replayLateSession.verdict.reasons).toContain(
      'fresh_session_reload_unverified'
    )
  })

  it('persists cleared tombstone before removing checkpoint and rejects cleared attempts in verifyAfter, captureBefore, and handoff even when checkpoint data survives', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-interrupted-clear')
    const srcReq = makeAttemptRequest(world.accountId, 'iclr_src_1')
    const dstReq = makeAttemptRequest(world.accountId, 'iclr_dst_1')
    const nextReq = makeAttemptRequest(world.accountId, 'iclr_dst_2')
    const dstKey = checkpointStorageKey(world.accountId, dstReq.attemptId)

    await prepareOrphanCleanedSource(world, srcReq)

    const authority = createFakeServerAuthority(world)
    let failRemoveOnce = true
    const flakyRemoveStore: CheckpointStore = {
      read: (k) => world.checkpointStore.read(k),
      write: (k, v) => world.checkpointStore.write(k, v),
      remove: async (k) => {
        if (k === dstKey && failRemoveOnce) {
          failRemoveOnce = false
          throw new Error('simulated_clear_remove_crash')
        }
        return world.checkpointStore.remove(k)
      },
    }

    const runner = createWorldRunner(world, {
      checkpointStore: flakyRemoveStore,
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'iclr-run',
    })

    expect(
      (
        await runner.handoffRecoveryBaseline(
          makeHandoffRequest(world, srcReq, dstReq)
        )
      ).ok
    ).toBe(true)

    await runner.verifyAfter(dstReq, { runProbe: false })

    await expect(runner.clearCheckpoint(dstReq)).rejects.toThrow(
      'simulated_clear_remove_crash'
    )
    expect(world.checkpointStore.rawEntries()[dstKey]).toBeDefined()
    expect(world.checkpointStore.rawEntries()[dstKey + ':cleared']).toBe('1')

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, srcReq, dstReq)
      )
    ).toEqual({ ok: false, code: 'destination_conflict' })

    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(world, dstReq, nextReq)
      )
    ).toEqual({ ok: false, code: 'source_baseline_missing' })

    const verifySurvived = await runner.verifyAfter(dstReq)
    expect(verifySurvived.verdict.verdict).toBe('fail')
    expect(verifySurvived.verdict.commitEligible).toBe(false)
    expect(verifySurvived.verdict.reasons).toContain('invalid_attempt_binding')

    await expect(runner.captureBefore(dstReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    const v1DowngradeRunner = createWorldRunner(world, {
      checkpointStore: flakyRemoveStore,
      sessionPrefix: 'iclr-v1',
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionProtocolVersion: 1,
        floor: { ...base.floor, protocolFloor: 1, committedProtocolFloor: 1 },
      }),
    })
    await expect(v1DowngradeRunner.captureBefore(dstReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    await expect(runner.clearCheckpoint(dstReq)).resolves.toBeUndefined()
    expect(world.checkpointStore.rawEntries()[dstKey]).toBeUndefined()

    const verifyAfterClear = await runner.verifyAfter(dstReq)
    expect(verifyAfterClear.verdict.verdict).toBe('fail')
    expect(verifyAfterClear.verdict.reasons).toContain(
      'invalid_attempt_binding'
    )
  })

  it('writes probe-spent before clearing cleanup-pending, keeps cleanup possible on interrupted cleanup saves, and clears stale cleanup-pending markers without allowing state reset', async () => {
    const world = await buildSyntheticLegacyFixture(
      'handoff-interrupted-cleanup-order'
    )
    const srcReq = makeAttemptRequest(world.accountId, 'icln_src_1')
    const dstReq = makeAttemptRequest(world.accountId, 'icln_dst_1')
    const srcKey = checkpointStorageKey(world.accountId, srcReq.attemptId)
    const pendingKey = srcKey + ':cleanup-pending'
    const spentKey = srcKey + ':probe-spent'

    let failFirstDelete = true
    const probePort: ContinuityProbePort = {
      put: (h, b, m) => world.probePort.put(h, b, m),
      get: (h, c) => world.probePort.get(h, c),
      delete: async (h, c) => {
        if (failFirstDelete) {
          failFirstDelete = false
          throw new Error('simulated_initial_delete_fail')
        }
        return world.probePort.delete(h, c)
      },
    }

    let failCheckpointSaveAfterSpent = false
    let failRemovePendingOnce = false
    const crashingCleanupStore: CheckpointStore = {
      read: (k) => world.checkpointStore.read(k),
      write: async (k, v) => {
        if (
          failCheckpointSaveAfterSpent &&
          k === srcKey &&
          world.checkpointStore.rawEntries()[spentKey] !== undefined
        ) {
          failCheckpointSaveAfterSpent = false
          throw new Error('simulated_save_crash_after_spent')
        }
        return world.checkpointStore.write(k, v)
      },
      remove: async (k) => {
        if (failRemovePendingOnce && k === pendingKey) {
          failRemovePendingOnce = false
          throw new Error('simulated_remove_pending_crash')
        }
        return world.checkpointStore.remove(k)
      },
    }

    const runner = createWorldRunner(world, {
      checkpointStore: crashingCleanupStore,
      probePort,
      sessionPrefix: 'icln-run',
    })

    await runner.captureBefore(srcReq)
    world.commitProtocolV2()

    const firstCleanupFail = await runner.verifyAfter(srcReq)
    expect(firstCleanupFail.probeRecovery.status).toBe('cleanup_pending')
    expect(world.checkpointStore.rawEntries()[pendingKey]).toBe('1')

    failCheckpointSaveAfterSpent = true
    await expect(runner.verifyAfter(srcReq)).rejects.toThrow(
      'simulated_save_crash_after_spent'
    )
    expect(world.checkpointStore.rawEntries()[spentKey]).toBeDefined()
    expect(world.checkpointStore.rawEntries()[pendingKey]).toBe('1')
    await expect(runner.clearCheckpoint(srcReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    failRemovePendingOnce = true
    await expect(runner.verifyAfter(srcReq)).rejects.toThrow(
      'simulated_remove_pending_crash'
    )
    expect(world.checkpointStore.rawEntries()[spentKey]).toBeDefined()
    expect(world.checkpointStore.rawEntries()[pendingKey]).toBe('1')
    await expect(runner.clearCheckpoint(srcReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    const recovered = await runner.verifyAfter(srcReq)
    expect(recovered.verdict.verdict).toBe('incomplete')
    expect(recovered.verdict.reasons).toEqual(['probe_incomplete'])
    expect(recovered.probeRecovery.status).toBe(
      'fresh_recovery_attempt_required'
    )
    expect(world.checkpointStore.rawEntries()[pendingKey]).toBeUndefined()
    expect(world.checkpointStore.rawEntries()[spentKey]).toBeDefined()

    const v1Runner = createWorldRunner(world, {
      checkpointStore: crashingCleanupStore,
      sessionPrefix: 'icln-v1',
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionProtocolVersion: 1,
        floor: { ...base.floor, protocolFloor: 1, committedProtocolFloor: 1 },
      }),
    })
    await expect(runner.clearCheckpoint(srcReq)).resolves.toBeUndefined()
    await expect(v1Runner.captureBefore(srcReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    const authority = createFakeServerAuthority(world)
    const handoffRunner = createWorldRunner(world, {
      checkpointStore: crashingCleanupStore,
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'icln-handoff',
    })
    await expect(
      handoffRunner.handoffRecoveryBaseline(
        makeHandoffRequest(world, dstReq, srcReq)
      )
    ).resolves.toEqual({ ok: false, code: 'source_baseline_missing' })
  })

  it('rejects sessionProtocolVersion >= 2 baselines symmetrically and blocks v1 captureBefore when postcommit tombstones exist', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-v2-session-sym')
    const srcReq = makeAttemptRequest(world.accountId, 'v2sym_src_1')
    const dstReq = makeAttemptRequest(world.accountId, 'v2sym_dst_1')
    const srcKey = checkpointStorageKey(world.accountId, srcReq.attemptId)

    const baseRunner = createWorldRunner(world, { sessionPrefix: 'v2sym-base' })
    await baseRunner.captureBefore(srcReq)
    const opened = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[srcKey],
      {
        ...srcReq,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    opened.beforeBinding = {
      ...opened.beforeBinding!,
      sessionProtocolVersion: 2,
    }
    opened.beforeBaselineSeal = computeBeforeBaselineSeal(opened)
    await world.checkpointStore.write(
      srcKey,
      sealCheckpoint(world.currentKey, opened, world.randomBytes(24))
    )

    await expect(baseRunner.captureBefore(srcReq)).rejects.toThrow(
      ContinuityCheckpointError
    )

    world.commitProtocolV2()
    const authority = createFakeServerAuthority(world, {
      activeDestinationAttemptId: dstReq.attemptId,
      allowedSourceAttemptId: srcReq.attemptId,
    })
    const handoffRunner = createWorldRunner(world, {
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'v2sym-handoff',
    })
    expect(
      await handoffRunner.handoffRecoveryBaseline(
        makeHandoffRequest(world, srcReq, dstReq)
      )
    ).toEqual({ ok: false, code: 'source_baseline_invalid' })

    const forgedV2Handoff = {
      ...opened,
      attemptId: dstReq.attemptId,
      challenge: dstReq.challenge,
      probeObjectToken: dstReq.probeObjectToken,
      baselineHandoff: {
        originAttemptId: srcReq.attemptId,
        originBeforeBaselineSeal: opened.beforeBaselineSeal!,
        sourceAttemptId: srcReq.attemptId,
        sourceChallenge: srcReq.challenge,
        sourceProbeObjectToken: srcReq.probeObjectToken,
        sourceBeforeBaselineSeal: opened.beforeBaselineSeal!,
        lineage: [
          {
            attemptId: srcReq.attemptId,
            challenge: srcReq.challenge,
            probeObjectToken: srcReq.probeObjectToken,
          },
        ],
        handedOffAt: world.now(),
        targetKeyEpoch: world.keyEpoch,
        targetKeyGeneration: world.keyGeneration,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
      },
    }
    forgedV2Handoff.beforeBaselineSeal =
      computeBeforeBaselineSeal(forgedV2Handoff)
    const badSealed = sealCheckpoint(
      world.currentKey,
      forgedV2Handoff,
      world.randomBytes(24)
    )
    expect(() =>
      openCheckpoint(world.currentKey, badSealed, {
        ...dstReq,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      })
    ).toThrow(ContinuityCheckpointError)

    const v1TombWorld = await buildSyntheticLegacyFixture(
      'handoff-v1-tombstone-block'
    )
    const tSrc = makeAttemptRequest(v1TombWorld.accountId, 'v1tomb_src_1')
    const tDst = makeAttemptRequest(v1TombWorld.accountId, 'v1tomb_dst_1')
    const tBase = createWorldRunner(v1TombWorld, { sessionPrefix: 'v1tomb' })
    await tBase.captureBefore(tSrc)
    v1TombWorld.commitProtocolV2()
    const tAuth = createFakeServerAuthority(v1TombWorld, {
      activeDestinationAttemptId: tDst.attemptId,
      allowedSourceAttemptId: tSrc.attemptId,
    })
    const tHandoffRunner = createWorldRunner(v1TombWorld, {
      recoveryHandoffAuthority: tAuth.port,
      sessionPrefix: 'v1tomb-ho',
    })
    expect(
      (
        await tHandoffRunner.handoffRecoveryBaseline(
          makeHandoffRequest(v1TombWorld, tSrc, tDst)
        )
      ).ok
    ).toBe(true)
    await v1TombWorld.checkpointStore.remove(
      checkpointStorageKey(v1TombWorld.accountId, tSrc.attemptId)
    )
    v1TombWorld.sessionState.sessionProtocolVersion = 1
    v1TombWorld.floor.protocolFloor = 1
    v1TombWorld.floor.committedProtocolFloor = 1
    await expect(tBase.captureBefore(tSrc)).rejects.toThrow(
      ContinuityCheckpointError
    )
  })

  it('serializes concurrent account sticky floor updates across distinct attempts on an async store without losing increments or deadlocking', async () => {
    const world = await buildSyntheticLegacyFixture('handoff-async-sticky-race')
    const srcA = makeAttemptRequest(world.accountId, 'stkrace_src_a')
    const dstB = makeAttemptRequest(world.accountId, 'stkrace_dst_b')
    const dstC = makeAttemptRequest(world.accountId, 'stkrace_dst_c')
    const dstD = makeAttemptRequest(world.accountId, 'stkrace_dst_d')
    const stickyKey = `continuity:${world.accountId}:sticky`

    await prepareOrphanCleanedSource(world, srcA)

    let stickyWriteSeq = 0
    const asyncStore: CheckpointStore = {
      read: async (k) => {
        if (k === stickyKey) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        return world.checkpointStore.read(k)
      },
      write: async (k, v) => {
        if (k === stickyKey) {
          stickyWriteSeq += 1
          const delayMs = stickyWriteSeq === 1 ? 35 : 5
          await new Promise((resolve) => setTimeout(resolve, delayMs))
        }
        return world.checkpointStore.write(k, v)
      },
      remove: (k) => world.checkpointStore.remove(k),
    }

    const authority = createFakeServerAuthority(world)
    const setupRunner = createWorldRunner(world, {
      checkpointStore: asyncStore,
      recoveryHandoffAuthority: authority.port,
      sessionPrefix: 'stkrace-setup',
    })

    authority.setOverride((req, base) => {
      const count = req.destination.attemptId === dstB.attemptId ? 1 : 4
      return {
        ...base,
        stickyIncidentPresent: true,
        stickyIncidentCount: count,
      }
    })

    const [hoB, hoC] = await Promise.all([
      setupRunner.handoffRecoveryBaseline(
        makeHandoffRequest(world, srcA, dstB)
      ),
      setupRunner.handoffRecoveryBaseline(
        makeHandoffRequest(world, srcA, dstC)
      ),
    ])
    expect(hoB.ok || hoC.ok).toBe(true)
    expect(JSON.parse(world.checkpointStore.rawEntries()[stickyKey])).toEqual({
      present: true,
      count: 4,
    })

    authority.setOverride((_req, base) => ({
      ...base,
      stickyIncidentPresent: true,
      stickyIncidentCount: 4,
    }))
    if (!hoB.ok) {
      expect(
        (
          await setupRunner.handoffRecoveryBaseline(
            makeHandoffRequest(world, srcA, dstB)
          )
        ).ok
      ).toBe(true)
    }

    let stickyCount = 4
    authority.setOverride((req, base) => {
      stickyCount = Math.max(
        stickyCount,
        req.destination.attemptId === dstB.attemptId ? 5 : 7
      )
      return {
        ...base,
        stickyIncidentPresent: true,
        stickyIncidentCount: stickyCount,
      }
    })
    const [resB, resC] = await Promise.all([
      setupRunner.verifyAfter(dstB, { runProbe: false }),
      setupRunner.verifyAfter(dstC, { runProbe: false }),
    ])
    expect(resB.verdict.verdict).toBe('incomplete')
    expect(resC.verdict.verdict).toBe('incomplete')
    expect(JSON.parse(world.checkpointStore.rawEntries()[stickyKey])).toEqual({
      present: true,
      count: 7,
    })

    authority.setOverride((_req, base) => ({
      ...base,
      stickyIncidentPresent: true,
      stickyIncidentCount: 6,
    }))
    expect(
      await setupRunner.handoffRecoveryBaseline(
        makeHandoffRequest(world, srcA, dstD)
      )
    ).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'sticky_incident_blocked',
    })
  })
})
