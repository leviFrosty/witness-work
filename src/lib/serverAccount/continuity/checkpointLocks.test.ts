import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackupContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/backupAdapter'
import { createPhotoContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/photoAdapter'
import { createRecoveryContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/recoveryAdapter'
import { createSharedDataContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/sharedDataAdapter'
import { createSyncContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/syncAdapter'
import {
  accountStickyStorageKey,
  checkpointStorageKey,
  ContinuityCheckpointError,
  createEncryptedCheckpointRepository,
  createInitialCheckpoint,
  createMemoryCheckpointStore,
  openCheckpoint,
  sealCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import { ContinuityBindingValidationError } from '@/lib/serverAccount/continuity/crypto'
import {
  createKeyedAsyncLock,
  getContinuityCheckpointLocks,
  resolveCheckpointStoreLockScope,
} from '@/lib/serverAccount/continuity/locks'
import {
  createMmkvCheckpointStore,
  mmkvCheckpointLockScope,
} from '@/lib/serverAccount/continuity/mmkvCheckpointStore'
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
  type ContinuityRecoveryHandoffAuthorityPort,
  type ContinuityRecoveryHandoffAuthorityRequest,
  type ContinuityRecoveryHandoffAuthorization,
  type ContinuitySessionKeyLoader,
  type LoadedContinuitySession,
} from '@/lib/serverAccount/continuity/types'

const mmkvNamespaces = new Map<string, Map<string, string>>()

vi.mock('react-native-mmkv', () => {
  class MockMMKV {
    private readonly bucket: Map<string, string>
    constructor(config?: { id?: string }) {
      const id = config?.id ?? 'default'
      let bucket = mmkvNamespaces.get(id)
      if (!bucket) {
        bucket = new Map<string, string>()
        mmkvNamespaces.set(id, bucket)
      }
      this.bucket = bucket
    }
    getString(key: string) {
      return this.bucket.get(key)
    }
    set(key: string, value: string) {
      this.bucket.set(key, value)
    }
    delete(key: string) {
      this.bucket.delete(key)
    }
  }
  return { MMKV: MockMMKV }
})

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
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
  accountId: string,
  source: ReturnType<typeof makeAttemptRequest>,
  destination: ReturnType<typeof makeAttemptRequest>,
  targetKeyEpoch: number,
  targetKeyGeneration: number
): ContinuityRecoveryBaselineHandoffRequest {
  return {
    accountId,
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
    targetKeyEpoch,
    targetKeyGeneration,
  }
}

function createFakeAuthority(
  world: SyntheticContinuityWorld,
  onAuthorize?: (
    request: ContinuityRecoveryHandoffAuthorityRequest,
    base: Extract<ContinuityRecoveryHandoffAuthorization, { authorized: true }>
  ) =>
    | Promise<ContinuityRecoveryHandoffAuthorization>
    | ContinuityRecoveryHandoffAuthorization
): ContinuityRecoveryHandoffAuthorityPort {
  return {
    authorizeRecoveryBaselineHandoff: async (request) => {
      const base: Extract<
        ContinuityRecoveryHandoffAuthorization,
        { authorized: true }
      > = {
        authorized: true,
        accountId: request.accountId,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
        sessionId: request.sessionId,
        source: { ...request.source },
        destination: { ...request.destination },
        deviceMode: request.deviceMode,
        targetKeyEpoch: request.targetKeyEpoch,
        targetKeyGeneration: request.targetKeyGeneration,
        isRecovery: true,
        isCurrentAttempt: true,
        attemptStatus: 'verifying',
        deadlineAt: world.now() + 60_000,
        rolloutStatus: 'active',
        verificationAndRecoveryOpen: true,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
        unremediatedIncidentBlocking: false,
      }
      return onAuthorize ? onAuthorize(request, base) : base
    },
  }
}

function createRunnerForWorld(
  world: SyntheticContinuityWorld,
  options: {
    checkpointStore?: CheckpointStore
    recoveryHandoffAuthority?: ContinuityRecoveryHandoffAuthorityPort
    sessionPrefix?: string
    onBeforeDomainCapture?: (domain: ContinuityDomain) => Promise<void> | void
  } = {}
) {
  let sessionCounter = 0
  const prefix = options.sessionPrefix ?? 'lock-runner'

  const loader: ContinuitySessionKeyLoader = {
    loadFresh: async (context) => {
      world.reloadLog.push(context)
      sessionCounter += 1
      const loaded: LoadedContinuitySession = {
        accountId: world.accountId,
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
      return loaded
    },
  }

  const backupAdapter = createBackupContinuityAdapter({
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
      list: async () => ({
        photos: [...world.photos.values()].map((e) => e.meta),
        cursor: null,
      }),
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
      serverCapabilities: ['legacy_v1', 'pq_dual_v2'],
    }),
  })

  const wrap = <T extends ReturnType<typeof createBackupContinuityAdapter>>(
    adapter: T
  ): T => ({
    ...adapter,
    capture: async (ctx) => {
      if (ctx.phase === 'before' && options.onBeforeDomainCapture) {
        await options.onBeforeDomainCapture(adapter.domain)
      }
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
    checkpointStore: options.checkpointStore ?? world.checkpointStore,
    probePort: world.probePort,
    recoveryHandoffAuthority: options.recoveryHandoffAuthority,
    randomBytes: world.randomBytes,
    now: world.now,
  })
}

beforeEach(() => {
  mmkvNamespaces.clear()
})

describe('shared continuity checkpoint locks across runner instances', () => {
  it('serializes clearCheckpoint against an in-flight captureBefore save on the same shared store', async () => {
    const world = await buildSyntheticLegacyFixture('lock-clear-vs-save')
    const req = makeAttemptRequest(world.accountId, 'clear_vs_save_1')
    const enteredBackup = createDeferred()
    const releaseBackup = createDeferred()
    const events: string[] = []
    let backupGated = false

    const runnerA = createRunnerForWorld(world, {
      sessionPrefix: 'runner-a',
      onBeforeDomainCapture: async (domain) => {
        if (domain === 'backup' && !backupGated) {
          backupGated = true
          events.push('save:entered')
          enteredBackup.resolve()
          await releaseBackup.promise
          events.push('save:resumed')
        }
      },
    })
    const runnerB = createRunnerForWorld(world, {
      sessionPrefix: 'runner-b',
    })

    const savePromise = runnerA.captureBefore(req).then((res) => {
      events.push('save:done')
      return res
    })
    await enteredBackup.promise

    let clearSettled = false
    const clearPromise = runnerB
      .clearCheckpoint({ accountId: req.accountId, attemptId: req.attemptId })
      .then(() => {
        clearSettled = true
        events.push('clear:done')
      })

    await flushMicrotasks()
    expect(clearSettled).toBe(false)

    releaseBackup.resolve()
    const beforeResult = await savePromise
    await clearPromise

    expect(beforeResult.beforeCommitted).toBe(true)
    expect(events).toEqual([
      'save:entered',
      'save:resumed',
      'save:done',
      'clear:done',
    ])

    const key = checkpointStorageKey(req.accountId, req.attemptId)
    expect(world.checkpointStore.rawEntries()[key]).toBeUndefined()
    expect(world.checkpointStore.rawEntries()[`${key}:cleared`]).toBe('1')
  })

  it('serializes simultaneous handoffRecoveryBaseline calls across two runner instances sharing a store', async () => {
    const world = await buildSyntheticLegacyFixture('lock-simultaneous-handoff')
    const src = makeAttemptRequest(world.accountId, 'sim_ho_src_1')
    const dst = makeAttemptRequest(world.accountId, 'sim_ho_dst_1')

    const setupRunner = createRunnerForWorld(world, { sessionPrefix: 'setup' })
    await setupRunner.captureBefore(src)
    world.commitProtocolV2()

    let activeAuthorityCalls = 0
    let maxConcurrentAuthorityCalls = 0
    const firstEntered = createDeferred()
    const releaseFirst = createDeferred()
    let callCount = 0

    const authority = createFakeAuthority(world, async (_req, base) => {
      callCount += 1
      activeAuthorityCalls += 1
      maxConcurrentAuthorityCalls = Math.max(
        maxConcurrentAuthorityCalls,
        activeAuthorityCalls
      )
      if (callCount === 1) {
        firstEntered.resolve()
        await releaseFirst.promise
      }
      activeAuthorityCalls -= 1
      return base
    })

    const runnerA = createRunnerForWorld(world, {
      recoveryHandoffAuthority: authority,
      sessionPrefix: 'ho-a',
    })
    const runnerB = createRunnerForWorld(world, {
      recoveryHandoffAuthority: authority,
      sessionPrefix: 'ho-b',
    })

    const req = makeHandoffRequest(
      world.accountId,
      src,
      dst,
      world.keyEpoch,
      world.keyGeneration
    )
    const pA = runnerA.handoffRecoveryBaseline(req)
    await firstEntered.promise
    const pB = runnerB.handoffRecoveryBaseline(req)

    await flushMicrotasks()
    expect(callCount).toBe(1)

    releaseFirst.resolve()
    const [resA, resB] = await Promise.all([pA, pB])

    expect(maxConcurrentAuthorityCalls).toBe(1)
    expect(resA.ok).toBe(true)
    expect(resB.ok).toBe(true)
    if (resA.ok && resB.ok) {
      expect([resA.deduplicated, resB.deduplicated].sort()).toEqual([
        false,
        true,
      ])
    }

    const sealed =
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(world.accountId, dst.attemptId)
      ]
    expect(sealed).toBeDefined()
    const reopened = openCheckpoint(world.currentKey, sealed, {
      accountId: world.accountId,
      attemptId: dst.attemptId,
      challenge: dst.challenge,
      probeObjectToken: dst.probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
    })
    expect(reopened.reloadAudit.seenSessionIds).toContain('ho-a-session-1')
    expect(reopened.reloadAudit.seenSessionIds).toContain('ho-b-session-1')
  })

  it('serializes separate MMKV wrappers over the same namespace while isolating distinct namespaces', async () => {
    const world = await buildSyntheticLegacyFixture('lock-mmkv-wrappers')
    const req = makeAttemptRequest(world.accountId, 'mmkv_wrap_1')
    const storeA = createMmkvCheckpointStore('shared-continuity-ns')
    const storeB = createMmkvCheckpointStore('shared-continuity-ns')
    const storeOtherNs = createMmkvCheckpointStore('other-continuity-ns')

    expect(storeA).not.toBe(storeB)

    const enteredA = createDeferred()
    const releaseA = createDeferred()

    const runnerA = createRunnerForWorld(world, {
      checkpointStore: storeA,
      sessionPrefix: 'mmkv-a',
      onBeforeDomainCapture: async (domain) => {
        if (domain === 'backup') {
          enteredA.resolve()
          await releaseA.promise
        }
      },
    })
    const runnerB = createRunnerForWorld(world, {
      checkpointStore: storeB,
      sessionPrefix: 'mmkv-b',
    })
    const runnerOtherNs = createRunnerForWorld(world, {
      checkpointStore: storeOtherNs,
      sessionPrefix: 'mmkv-other',
    })

    const saveA = runnerA.captureBefore(req)
    await enteredA.promise

    let clearBSettled = false
    const clearB = runnerB
      .clearCheckpoint({ accountId: req.accountId, attemptId: req.attemptId })
      .then(() => {
        clearBSettled = true
      })

    const otherNsResult = await runnerOtherNs.captureBefore(req)
    expect(otherNsResult.beforeCommitted).toBe(true)

    await flushMicrotasks()
    expect(clearBSettled).toBe(false)

    releaseA.resolve()
    await saveA
    await clearB

    const key = checkpointStorageKey(req.accountId, req.attemptId)
    expect(await storeA.read(key)).toBeNull()
    expect(await storeB.read(`${key}:cleared`)).toBe('1')
    expect(await storeOtherNs.read(key)).not.toBeNull()
  })

  it('preserves sticky incident floor monotonicity across two runners on disjoint attempts sharing the same store or MMKV namespace', async () => {
    const world = await buildSyntheticLegacyFixture('lock-sticky-monotonic')
    const otherWorld = await buildSyntheticLegacyFixture(
      'lock-sticky-other-acct'
    )
    const srcA = makeAttemptRequest(world.accountId, 'sticky_src_a')
    const srcX = makeAttemptRequest(world.accountId, 'sticky_src_x')
    const dstB = makeAttemptRequest(world.accountId, 'sticky_dst_b')
    const dstC = makeAttemptRequest(world.accountId, 'sticky_dst_c')
    const dstD = makeAttemptRequest(world.accountId, 'sticky_dst_d')
    const otherSrc = makeAttemptRequest(otherWorld.accountId, 'sticky_oth_src')
    const otherDst = makeAttemptRequest(otherWorld.accountId, 'sticky_oth_dst')
    const stickyKey = accountStickyStorageKey(world.accountId)

    const setupRunner = createRunnerForWorld(world, { sessionPrefix: 'setup' })
    await setupRunner.captureBefore(srcA)
    await setupRunner.captureBefore(srcX)
    world.commitProtocolV2()

    const otherSetup = createRunnerForWorld(otherWorld, {
      checkpointStore: world.checkpointStore,
      sessionPrefix: 'other-setup',
    })
    await otherSetup.captureBefore(otherSrc)
    otherWorld.commitProtocolV2()

    const firstStickyWriteStarted = createDeferred()
    const releaseFirstStickyWrite = createDeferred()
    let stickyWriteCalls = 0

    const wrapGated = (): CheckpointStore => ({
      lockScope: world.checkpointStore,
      read: (k) => world.checkpointStore.read(k),
      write: async (k, v) => {
        if (k === stickyKey) {
          stickyWriteCalls += 1
          if (stickyWriteCalls === 1) {
            firstStickyWriteStarted.resolve()
            await releaseFirstStickyWrite.promise
          }
        }
        return world.checkpointStore.write(k, v)
      },
      remove: (k) => world.checkpointStore.remove(k),
    })

    const wrapperA = wrapGated()
    const wrapperB = wrapGated()
    expect(wrapperA).not.toBe(wrapperB)

    const authA = createFakeAuthority(world, (_req, base) => ({
      ...base,
      stickyIncidentPresent: true,
      stickyIncidentCount: 2,
    }))
    const authB = createFakeAuthority(world, (_req, base) => ({
      ...base,
      stickyIncidentPresent: true,
      stickyIncidentCount: 5,
    }))
    const authOther = createFakeAuthority(otherWorld, (_req, base) => ({
      ...base,
      stickyIncidentPresent: true,
      stickyIncidentCount: 1,
    }))

    const runnerA = createRunnerForWorld(world, {
      checkpointStore: wrapperA,
      recoveryHandoffAuthority: authA,
      sessionPrefix: 'sticky-a',
    })
    const runnerB = createRunnerForWorld(world, {
      checkpointStore: wrapperB,
      recoveryHandoffAuthority: authB,
      sessionPrefix: 'sticky-b',
    })
    const runnerOther = createRunnerForWorld(otherWorld, {
      checkpointStore: wrapperB,
      recoveryHandoffAuthority: authOther,
      sessionPrefix: 'sticky-other',
    })

    const hoA = runnerA.handoffRecoveryBaseline(
      makeHandoffRequest(
        world.accountId,
        srcA,
        dstB,
        world.keyEpoch,
        world.keyGeneration
      )
    )
    await firstStickyWriteStarted.promise

    const hoB = runnerB.handoffRecoveryBaseline(
      makeHandoffRequest(
        world.accountId,
        srcX,
        dstC,
        world.keyEpoch,
        world.keyGeneration
      )
    )

    const otherRes = await runnerOther.handoffRecoveryBaseline(
      makeHandoffRequest(
        otherWorld.accountId,
        otherSrc,
        otherDst,
        otherWorld.keyEpoch,
        otherWorld.keyGeneration
      )
    )
    expect(otherRes.ok).toBe(true)

    await flushMicrotasks()
    expect(stickyWriteCalls).toBe(1)

    releaseFirstStickyWrite.resolve()
    const [resA, resB] = await Promise.all([hoA, hoB])
    expect(resA.ok).toBe(true)
    expect(resB.ok).toBe(true)
    expect(JSON.parse(world.checkpointStore.rawEntries()[stickyKey])).toEqual({
      present: true,
      count: 5,
    })

    const authLower = createFakeAuthority(world, (_req, base) => ({
      ...base,
      stickyIncidentPresent: true,
      stickyIncidentCount: 4,
    }))
    const runnerCheck = createRunnerForWorld(world, {
      checkpointStore: wrapperA,
      recoveryHandoffAuthority: authLower,
      sessionPrefix: 'sticky-check',
    })
    expect(
      await runnerCheck.handoffRecoveryBaseline(
        makeHandoffRequest(
          world.accountId,
          srcA,
          dstD,
          world.keyEpoch,
          world.keyGeneration
        )
      )
    ).toEqual({
      ok: false,
      code: 'authority_denied',
      authorityCode: 'sticky_incident_blocked',
    })
  })

  it('blocks captureBefore behind an in-flight clearCheckpoint on a separate runner and releases locks after rejection', async () => {
    const world = await buildSyntheticLegacyFixture('lock-clear-first-reject')
    const req = makeAttemptRequest(world.accountId, 'clear_first_1')
    const clearedKey = `${checkpointStorageKey(req.accountId, req.attemptId)}:cleared`

    const clearWriteEntered = createDeferred()
    const releaseClearWrite = createDeferred()

    const gatedStore: CheckpointStore = {
      lockScope: world.checkpointStore,
      read: (k) => world.checkpointStore.read(k),
      write: async (k, v) => {
        if (k === clearedKey) {
          clearWriteEntered.resolve()
          await releaseClearWrite.promise
        }
        return world.checkpointStore.write(k, v)
      },
      remove: (k) => world.checkpointStore.remove(k),
    }

    const runnerA = createRunnerForWorld(world, {
      checkpointStore: gatedStore,
      sessionPrefix: 'clear-first-a',
    })
    const runnerB = createRunnerForWorld(world, {
      checkpointStore: { ...world.checkpointStore },
      sessionPrefix: 'clear-first-b',
    })

    const clearPromise = runnerA.clearCheckpoint({
      accountId: req.accountId,
      attemptId: req.attemptId,
    })
    await clearWriteEntered.promise

    let saveSettled = false
    const savePromise = runnerB.captureBefore(req).then(
      () => {
        saveSettled = true
        return 'ok'
      },
      (err) => {
        saveSettled = true
        return err
      }
    )

    await flushMicrotasks()
    expect(saveSettled).toBe(false)

    releaseClearWrite.resolve()
    await clearPromise
    const saveOutcome = await savePromise
    expect(saveOutcome).toBeInstanceOf(ContinuityCheckpointError)
    expect(
      world.checkpointStore.rawEntries()[
        checkpointStorageKey(req.accountId, req.attemptId)
      ]
    ).toBeUndefined()

    const failReq = makeAttemptRequest(world.accountId, 'release_on_fail_1')
    const failingRunner = createRunnerForWorld(world, {
      checkpointStore: world.checkpointStore,
      sessionPrefix: 'fail-a',
      onBeforeDomainCapture: async (domain) => {
        if (domain === 'backup') {
          throw new Error('simulated_adapter_failure')
        }
      },
    })
    const recoveringRunner = createRunnerForWorld(world, {
      checkpointStore: { ...world.checkpointStore },
      sessionPrefix: 'recover-b',
    })

    await expect(failingRunner.captureBefore(failReq)).rejects.toThrow(
      'simulated_adapter_failure'
    )
    const recovered = await recoveringRunner.captureBefore(failReq)
    expect(recovered.beforeCommitted).toBe(true)
  })

  it('isolates unrelated accounts on the same store and independent in-memory stores', async () => {
    const worldA = await buildSyntheticLegacyFixture('lock-iso-account-a')
    const worldB = await buildSyntheticLegacyFixture('lock-iso-account-b')
    const sharedStore = createMemoryCheckpointStore()
    const independentStore = createMemoryCheckpointStore()

    const sharedAttemptId = validAttemptId('shared_iso_attempt')
    const sharedChallenge = validChallenge('shared_iso_attempt')
    const sharedToken = validProbeObjectToken('shared_iso_attempt')

    const reqA = {
      accountId: worldA.accountId,
      attemptId: sharedAttemptId,
      challenge: sharedChallenge,
      probeObjectToken: sharedToken,
      deviceMode: 'returning_device' as const,
    }
    const reqB = {
      accountId: worldB.accountId,
      attemptId: sharedAttemptId,
      challenge: sharedChallenge,
      probeObjectToken: sharedToken,
      deviceMode: 'returning_device' as const,
    }

    const enteredA = createDeferred()
    const releaseA = createDeferred()

    const runnerA = createRunnerForWorld(worldA, {
      checkpointStore: sharedStore,
      sessionPrefix: 'iso-a',
      onBeforeDomainCapture: async (domain) => {
        if (domain === 'backup') {
          enteredA.resolve()
          await releaseA.promise
        }
      },
    })
    const runnerB = createRunnerForWorld(worldB, {
      checkpointStore: sharedStore,
      sessionPrefix: 'iso-b',
    })
    const runnerIndependent = createRunnerForWorld(worldA, {
      checkpointStore: independentStore,
      sessionPrefix: 'iso-indep',
    })

    const saveA = runnerA.captureBefore(reqA)
    await enteredA.promise

    const [resB, resIndep] = await Promise.all([
      runnerB.captureBefore(reqB),
      runnerIndependent.captureBefore(reqA),
    ])
    expect(resB.beforeCommitted).toBe(true)
    expect(resIndep.beforeCommitted).toBe(true)

    releaseA.resolve()
    const resA = await saveA
    expect(resA.beforeCommitted).toBe(true)
  })
})

describe('hardened checkpoint key construction and clearing', () => {
  it('rejects reserved delimiters and marker-aliasing identifiers without modifying valid persisted keys', async () => {
    const world = await buildSyntheticLegacyFixture('key-hardening-fixture')
    const validAttempt = validAttemptId('hardened_valid_1')
    const validChal = validChallenge('hardened_valid_1')
    const validToken = validProbeObjectToken('hardened_valid_1')

    expect(checkpointStorageKey(world.accountId, validAttempt)).toBe(
      `continuity:${world.accountId}:${validAttempt}`
    )
    expect(checkpointStorageKey('acct-probe-1', validAttempt)).toBe(
      `continuity:acct-probe-1:${validAttempt}`
    )
    expect(checkpointStorageKey('acct-test-000000000001', validAttempt)).toBe(
      `continuity:acct-test-000000000001:${validAttempt}`
    )

    const state = createInitialCheckpoint({
      accountId: 'acct-probe-1',
      attemptId: validAttempt,
      challenge: validChal,
      probeObjectToken: validToken,
      deviceMode: 'returning_device',
      now: 1_760_000_000_000,
    })
    const sealed = sealCheckpoint(
      world.currentKey,
      state,
      world.randomBytes(24)
    )
    expect(
      openCheckpoint(world.currentKey, sealed, {
        accountId: 'acct-probe-1',
        attemptId: validAttempt,
        challenge: validChal,
        probeObjectToken: validToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      })
    ).toEqual(state)

    const badPairs: Array<[string, string]> = [
      [world.accountId, 'sticky'],
      [world.accountId, 'rejected'],
      [world.accountId, 'cleared'],
      [world.accountId, 'superseded'],
      [world.accountId, 'probe-spent'],
      [world.accountId, 'cleanup-pending'],
      [world.accountId, `${validAttempt}:rejected`],
      [world.accountId, `${validAttempt}:cleanup-pending`],
      [world.accountId, `${validAttempt}:sticky`],
      [`${world.accountId}:${validAttempt}`, 'rejected'],
      [`${world.accountId}:${validAttempt}`, 'cleanup-pending'],
      [`${world.accountId}:extra`, validAttempt],
      [`${world.accountId}\nevil`, validAttempt],
      ['', validAttempt],
      ['acct/slash', validAttempt],
      ['acct space', validAttempt],
      ['a'.repeat(129), validAttempt],
    ]

    for (const [badAccount, badAttempt] of badPairs) {
      let caught: unknown = null
      try {
        checkpointStorageKey(badAccount, badAttempt)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ContinuityBindingValidationError)
      if (badAccount.length > 0) {
        expect((caught as Error).message).not.toContain(badAccount)
      }
      if (badAttempt.length > 0) {
        expect((caught as Error).message).not.toContain(badAttempt)
      }
    }
  })

  it('leaves sticky, rejected, cleanup-pending, and other markers intact when clearCheckpoint or repository.clear receives invalid identifiers', async () => {
    const world = await buildSyntheticLegacyFixture('invalid-clear-markers')
    const validAttempt = validAttemptId('marker_safe_1')
    const baseKey = checkpointStorageKey(world.accountId, validAttempt)
    const stickyKey = `continuity:${world.accountId}:sticky`

    await world.checkpointStore.write(baseKey, 'sealed-checkpoint-data')
    await world.checkpointStore.write(
      stickyKey,
      JSON.stringify({ present: true, count: 3 })
    )
    await world.checkpointStore.write(`${baseKey}:rejected`, 'digest-r')
    await world.checkpointStore.write(`${baseKey}:cleanup-pending`, '1')
    await world.checkpointStore.write(`${baseKey}:probe-spent`, 'digest-p')
    await world.checkpointStore.write(`${baseKey}:superseded`, 'digest-s')
    await world.checkpointStore.write(`${baseKey}:cleared`, '1')

    const snapshotBefore = { ...world.checkpointStore.rawEntries() }

    const runner = createRunnerForWorld(world, { sessionPrefix: 'clear-guard' })
    const repo = createEncryptedCheckpointRepository({
      store: world.checkpointStore,
      randomBytes: world.randomBytes,
    })

    const invalidClearBindings = [
      { accountId: world.accountId, attemptId: 'sticky' },
      { accountId: world.accountId, attemptId: `${validAttempt}:rejected` },
      {
        accountId: world.accountId,
        attemptId: `${validAttempt}:cleanup-pending`,
      },
      { accountId: world.accountId, attemptId: `${validAttempt}:probe-spent` },
      { accountId: world.accountId, attemptId: `${validAttempt}:superseded` },
      { accountId: world.accountId, attemptId: `${validAttempt}:cleared` },
      {
        accountId: `${world.accountId}:${validAttempt}`,
        attemptId: 'rejected',
      },
      {
        accountId: `${world.accountId}:${validAttempt}`,
        attemptId: 'cleanup-pending',
      },
      { accountId: `${world.accountId}:other`, attemptId: validAttempt },
      { accountId: `${world.accountId}\nother`, attemptId: validAttempt },
      { accountId: '', attemptId: validAttempt },
    ]

    for (const binding of invalidClearBindings) {
      await expect(runner.clearCheckpoint(binding)).rejects.toThrow(
        ContinuityBindingValidationError
      )
      await expect(repo.clear(binding)).rejects.toThrow(
        ContinuityBindingValidationError
      )
    }

    expect(world.checkpointStore.rawEntries()).toEqual(snapshotBefore)

    expect(() => accountStickyStorageKey('')).toThrow(
      ContinuityBindingValidationError
    )
    expect(() =>
      accountStickyStorageKey(`${world.accountId}:${validAttempt}`)
    ).toThrow(ContinuityBindingValidationError)
    expect(() =>
      accountStickyStorageKey(`${world.accountId}\ninjected`)
    ).toThrow(ContinuityBindingValidationError)

    const badAccountReq = makeAttemptRequest(
      `${world.accountId}:injected`,
      'bad_acct_run_1'
    )
    await expect(runner.captureBefore(badAccountReq)).rejects.toThrow(
      ContinuityBindingValidationError
    )
    await expect(runner.verifyAfter(badAccountReq)).rejects.toThrow(
      ContinuityBindingValidationError
    )
    await expect(
      runner.resume({ ...badAccountReq, authoritativePhase: 'precommit' })
    ).rejects.toThrow(ContinuityBindingValidationError)

    const badHandoffDest = makeAttemptRequest(
      `${world.accountId}:injected`,
      'bad_acct_run_2'
    )
    expect(
      await runner.handoffRecoveryBaseline(
        makeHandoffRequest(
          `${world.accountId}:injected`,
          badAccountReq,
          badHandoffDest,
          world.keyEpoch,
          world.keyGeneration
        )
      )
    ).toEqual({ ok: false, code: 'invalid_binding' })
  })
})

describe('keyed async lock utility and runtime lock scope resolution', () => {
  it('enforces FIFO serialization, sorted unique multi-key acquisition, deadlock safety, and release on rejection or throw', async () => {
    let idleCount = 0
    const lock = createKeyedAsyncLock({
      onIdle: () => {
        idleCount += 1
      },
    })
    const events: string[] = []
    const gate = createDeferred()

    const first = lock.withLock('k1', async () => {
      events.push('k1:1:start')
      await gate.promise
      events.push('k1:1:end')
      return 'first'
    })
    const parallelOther = lock.withLock('k2', async () => {
      events.push('k2:start')
      return 'other'
    })
    const second = lock.withLock('k1', async () => {
      events.push('k1:2:start')
      return 'second'
    })

    expect(await parallelOther).toBe('other')
    await flushMicrotasks()
    expect(events).toEqual(['k1:1:start', 'k2:start'])

    gate.resolve()
    expect(await first).toBe('first')
    expect(await second).toBe('second')
    expect(events).toEqual(['k1:1:start', 'k2:start', 'k1:1:end', 'k1:2:start'])
    expect(lock.isIdle()).toBe(true)
    expect(lock.size()).toBe(0)
    expect(idleCount).toBeGreaterThanOrEqual(1)

    await expect(
      lock.withLock('k-err', async () => {
        throw new Error('async_boom')
      })
    ).rejects.toThrow('async_boom')
    await expect(
      lock.withLock('k-err', () => {
        throw new Error('sync_boom')
      })
    ).rejects.toThrow('sync_boom')
    expect(await lock.withLock('k-err', async () => 'recovered')).toBe(
      'recovered'
    )
    expect(lock.isIdle()).toBe(true)

    const multiEvents: string[] = []
    const multiGate = createDeferred()
    const opBA = lock.withLocks(['b', 'a', 'a'], async () => {
      multiEvents.push('ba:start')
      await multiGate.promise
      multiEvents.push('ba:end')
      return 'ba'
    })
    const opAB = lock.withLocks(['a', 'b'], async () => {
      multiEvents.push('ab:start')
      return 'ab'
    })

    await flushMicrotasks()
    expect(multiEvents).toEqual(['ba:start'])
    multiGate.resolve()
    expect(await Promise.all([opBA, opAB])).toEqual(['ba', 'ab'])
    expect(multiEvents).toEqual(['ba:start', 'ba:end', 'ab:start'])
    expect(await lock.withLocks([], async () => 'empty')).toBe('empty')
    expect(lock.isIdle()).toBe(true)
  })

  it('resolves nested and MMKV lock scopes safely and serializes opposite-order attempt locks without deadlock', async () => {
    const mmkvA = createMmkvCheckpointStore('scope-ns')
    const mmkvB = createMmkvCheckpointStore('scope-ns')
    const wrappedMmkv: CheckpointStore = {
      lockScope: mmkvA,
      read: (k) => mmkvA.read(k),
      write: (k, v) => mmkvA.write(k, v),
      remove: (k) => mmkvA.remove(k),
    }
    expect(resolveCheckpointStoreLockScope(mmkvA)).toBe(
      mmkvCheckpointLockScope('scope-ns')
    )
    expect(resolveCheckpointStoreLockScope(mmkvB)).toBe(
      mmkvCheckpointLockScope('scope-ns')
    )
    expect(resolveCheckpointStoreLockScope(wrappedMmkv)).toBe(
      mmkvCheckpointLockScope('scope-ns')
    )

    const cyclicStore = {
      read: async () => null,
      write: async () => {},
      remove: async () => {},
    } as CheckpointStore & { lockScope?: object }
    cyclicStore.lockScope = cyclicStore
    expect(resolveCheckpointStoreLockScope(cyclicStore)).toBe(cyclicStore)

    const locksA = getContinuityCheckpointLocks(mmkvA)
    const locksB = getContinuityCheckpointLocks(wrappedMmkv)
    const acct = 'acct-probe-1'
    const attempt1 = validAttemptId('multi_order_aaa')
    const attempt2 = validAttemptId('multi_order_zzz')

    const orderEvents: string[] = []
    const gate = createDeferred()

    const first = locksA.withAttemptLocks(
      acct,
      [attempt2, attempt1],
      async () => {
        orderEvents.push('first:start')
        await gate.promise
        orderEvents.push('first:end')
        return 1
      }
    )
    const second = locksB.withAttemptLocks(
      acct,
      [attempt1, attempt2],
      async () => {
        orderEvents.push('second:start')
        return 2
      }
    )

    await flushMicrotasks()
    expect(orderEvents).toEqual(['first:start'])
    gate.resolve()
    expect(await Promise.all([first, second])).toEqual([1, 2])
    expect(orderEvents).toEqual(['first:start', 'first:end', 'second:start'])
  })
})
