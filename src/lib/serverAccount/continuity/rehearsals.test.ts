import { sha256 } from '@noble/hashes/sha2.js'
import { describe, expect, it } from 'vitest'
import { concatBytes, toB64u } from '@/lib/bytes'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import {
  ContinuityCheckpointError,
  openCheckpoint,
  sealCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import {
  buildSyntheticLegacyFixture,
  type SyntheticContinuityWorld,
  validAttemptId,
  validChallenge,
  validProbeObjectToken,
} from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import {
  CONTINUITY_MIGRATION_VERSION,
  type ExportedContinuityVerdict,
} from '@/lib/serverAccount/continuity/types'
import {
  appendKeyHistory,
  keyHistoryEntry,
  sealKeyHistory,
} from '@/lib/serverAccount/keyHistory'
import { newSpaceKey } from '@/lib/sharedSpaces/crypto'
import { sealRecord } from '@/lib/sharedSpaces/records'
import { HttpError } from '@/lib/http/request'
import {
  derivePhotoKeys,
  photoName,
} from '@/lib/syncTransport/server/photoCrypto'
import { filenameForNoteImage } from '@/lib/syncTransport/imageNames'
import {
  newChangeId,
  sealChange,
} from '@/lib/syncTransport/server/changeCrypto'
import {
  deriveSyncKey,
  sealSyncBlob,
} from '@/lib/syncTransport/server/syncCrypto'

describe('synthetic legacy continuity & recovery rehearsals', () => {
  it('passes exact v1 precommit -> v2 postcommit transition while keeping root key, epoch, generation, and ciphertext unchanged', async () => {
    const world = await buildSyntheticLegacyFixture('v1-to-v2-returning')
    const initialRootKey = new Uint8Array(world.currentKey)
    const initialEpoch = world.keyEpoch
    const initialGeneration = world.keyGeneration
    const initialBackupBlobs = new Map(
      [...world.backupSlots.entries()].map(([id, entry]) => [
        id,
        new Uint8Array(entry.blob),
      ])
    )
    const runner = world.createRunner({ pageSize: 2 })
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('v1_to_v2_return1'),
      challenge: validChallenge('v1_to_v2_return1'),
      probeObjectToken: validProbeObjectToken('v1_to_v2_return1'),
      deviceMode: 'returning_device' as const,
    }

    expect(world.sessionState.sessionProtocolVersion).toBe(1)
    expect(world.floor.protocolFloor).toBe(1)
    expect(world.floor.committedProtocolFloor).toBe(1)

    const before = await runner.captureBefore(request)
    expect(before.ready).toBe(true)
    expect(before.baselineComplete).toBe(true)
    expect(before.beforeCommitted).toBe(true)
    expect(before.preExistingUnreadableTotal).toBe(0)
    expect(before.incompleteDomains).toEqual([])
    expect(before.stage).toBe('after')

    world.commitProtocolV2()
    expect(world.currentKey).toEqual(initialRootKey)
    expect(world.keyEpoch).toBe(initialEpoch)
    expect(world.keyGeneration).toBe(initialGeneration)

    const result = await runner.verifyAfter(request)
    expect(result.verdict.verdict).toBe('pass')
    expect(result.verdict.commitEligible).toBe(true)
    expect(result.verdict.deviceMode).toBe('returning_device')
    expect(result.verdict.keyEpoch).toBe(initialEpoch)
    expect(result.verdict.keyGeneration).toBe(initialGeneration)
    expect(result.verdict.freshSessionReloadVerified).toBe(true)
    expect(result.verdict.freshKeyReloadVerified).toBe(true)
    expect(result.verdict.keyFloorPreserved).toBe(true)
    expect(result.verdict.protocolFloorPreserved).toBe(true)
    expect(result.verdict.postcommitProtocolVerified).toBe(true)
    expect(result.verdict.postcommitFloorCommitted).toBe(true)
    expect(result.verdict.serverFloorCompatible).toBe(true)
    expect(result.verdict.probe).toEqual({
      status: 'pass',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: true,
    })
    expect(result.verdict.recovery).toEqual({
      recoveryKeyVerified: true,
      passkeyWrapVerified: true,
      deviceApprovalVerified: null,
      keyHistoryVerified: true,
      cleanDeviceFreshRecoveryVerified: null,
      cleanDeviceRecoveryMethod: null,
    })

    expect(result.verdict.domains.backup.matchedCount).toBe(4)
    expect(result.verdict.domains.sync.matchedCount).toBe(6)
    expect(result.verdict.domains.photos.matchedCount).toBe(6)
    expect(result.verdict.domains.shared.matchedCount).toBeGreaterThanOrEqual(
      14
    )
    expect(result.verdict.domains.recovery.matchedCount).toBe(3)

    for (const [id, original] of initialBackupBlobs) {
      expect(world.backupSlots.get(id)?.blob).toEqual(original)
    }
    expect(world.probePort.handles()).toEqual([])
    expect(world.reloadLog.map((entry) => entry.phase)).toEqual([
      'before',
      'after',
      'probe',
    ])
  })

  it('rejects unaccepted, incompatible, non-fresh, and nonfinite precommit sessions before touching adapters, including sealed baseline reuse', async () => {
    const unacceptedWorld = await buildSyntheticLegacyFixture(
      'precommit-unaccepted'
    )
    unacceptedWorld.sessionState.sessionAccepted = false
    const unacceptedRunner = unacceptedWorld.createRunner()
    const unacceptedReq = {
      accountId: unacceptedWorld.accountId,
      attemptId: validAttemptId('pre_unaccepted_1'),
      challenge: validChallenge('pre_unaccepted_1'),
      probeObjectToken: validProbeObjectToken('pre_unaccepted_1'),
      deviceMode: 'returning_device' as const,
    }
    await expect(unacceptedRunner.captureBefore(unacceptedReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    expect(unacceptedWorld.adapterCallLog).toEqual([])

    const sealedReuseWorld = await buildSyntheticLegacyFixture(
      'sealed-reuse-unaccepted'
    )
    const sealedReuseRunner = sealedReuseWorld.createRunner()
    const sealedReq = {
      accountId: sealedReuseWorld.accountId,
      attemptId: validAttemptId('pre_sealed_re1'),
      challenge: validChallenge('pre_sealed_re1'),
      probeObjectToken: validProbeObjectToken('pre_sealed_re1'),
      deviceMode: 'returning_device' as const,
    }
    const okBefore = await sealedReuseRunner.captureBefore(sealedReq)
    expect(okBefore.ready).toBe(true)

    sealedReuseWorld.adapterCallLog.length = 0
    sealedReuseWorld.sessionState.sessionAccepted = false
    await expect(sealedReuseRunner.captureBefore(sealedReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    expect(sealedReuseWorld.adapterCallLog).toEqual([])

    sealedReuseWorld.sessionState.sessionAccepted = true
    sealedReuseWorld.floor.serverMode = 'old_only'
    await expect(sealedReuseRunner.captureBefore(sealedReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    expect(sealedReuseWorld.adapterCallLog).toEqual([])

    const invalidNumericWorld = await buildSyntheticLegacyFixture(
      'precommit-invalid-numeric'
    )
    const invalidReq = {
      accountId: invalidNumericWorld.accountId,
      attemptId: validAttemptId('pre_nan_floor_1'),
      challenge: validChallenge('pre_nan_floor_1'),
      probeObjectToken: validProbeObjectToken('pre_nan_floor_1'),
      deviceMode: 'returning_device' as const,
    }
    const badFloorCases = [
      { protocolFloor: Number.NaN, committedProtocolFloor: 1 },
      { protocolFloor: Number.POSITIVE_INFINITY, committedProtocolFloor: 1 },
      { protocolFloor: 1, committedProtocolFloor: 2 },
      { protocolFloor: 3, committedProtocolFloor: 1 },
    ]
    for (const badFloor of badFloorCases) {
      const badRunner = invalidNumericWorld.createRunner({
        onLoadSession: (_ctx, base) => ({
          ...base,
          floor: { ...base.floor, ...badFloor },
        }),
      })
      await expect(badRunner.captureBefore(invalidReq)).rejects.toThrow(
        ContinuityCheckpointError
      )
    }
    const badVersionRunner = invalidNumericWorld.createRunner({
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionProtocolVersion: 99,
      }),
    })
    await expect(badVersionRunner.captureBefore(invalidReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    expect(invalidNumericWorld.adapterCallLog).toEqual([])
  })

  it('refuses verifyAfter before touching after adapters or probePort on wrong account, unaccepted/v1/old-only/nonfinite sessions, or bad clean provenance', async () => {
    const scenarios = [
      {
        name: 'unchanged v1',
        mutate: () => undefined,
        expectedReason: 'postcommit_protocol_not_v2' as const,
      },
      {
        name: 'unaccepted postcommit session',
        mutate: (
          w: Awaited<ReturnType<typeof buildSyntheticLegacyFixture>>
        ) => {
          w.commitProtocolV2()
          w.sessionState.sessionAccepted = false
        },
        expectedReason: 'postcommit_session_unaccepted' as const,
      },
      {
        name: 'uncommitted floor 1',
        mutate: (
          w: Awaited<ReturnType<typeof buildSyntheticLegacyFixture>>
        ) => {
          w.commitProtocolV2()
          w.floor.committedProtocolFloor = 1
        },
        expectedReason: 'postcommit_floor_not_committed' as const,
      },
      {
        name: 'foreign account substitution',
        mutate: (
          w: Awaited<ReturnType<typeof buildSyntheticLegacyFixture>>
        ) => {
          w.commitProtocolV2()
          w.sessionState.accountIdOverride = 'foreign-account-substituted'
        },
        expectedReason: 'account_binding_mismatch' as const,
      },
      {
        name: 'old_only server',
        mutate: (
          w: Awaited<ReturnType<typeof buildSyntheticLegacyFixture>>
        ) => {
          w.commitProtocolV2()
          w.floor.serverMode = 'old_only'
        },
        expectedReason: 'old_only_server_forbidden' as const,
      },
      {
        name: 'nonfinite protocolFloor',
        mutate: (
          w: Awaited<ReturnType<typeof buildSyntheticLegacyFixture>>
        ) => {
          w.commitProtocolV2()
          w.floor.protocolFloor = Number.NaN
        },
        expectedReason: 'invalid_session_metadata' as const,
      },
    ]

    for (const scenario of scenarios) {
      const world = await buildSyntheticLegacyFixture(
        `pre-action-refuse-${scenario.name}`
      )
      const runner = world.createRunner()
      const req = {
        accountId: world.accountId,
        attemptId: validAttemptId(`refuse_${scenario.name}`),
        challenge: validChallenge(`refuse_${scenario.name}`),
        probeObjectToken: validProbeObjectToken(`refuse_${scenario.name}`),
        deviceMode: 'returning_device' as const,
      }
      await runner.captureBefore(req)
      world.adapterCallLog.length = 0
      world.probeCallLog.length = 0
      scenario.mutate(world)

      const res = await runner.verifyAfter(req)
      expect(res.verdict.verdict).toBe('fail')
      expect(res.verdict.commitEligible).toBe(false)
      expect(res.verdict.reasons).toContain(scenario.expectedReason)
      world.sessionState.accountIdOverride = null
      world.commitProtocolV2()
      const retry = await world.createRunner().verifyAfter(req)
      expect(retry.verdict.commitEligible).toBe(false)
      expect(world.adapterCallLog).toEqual([])
      expect(world.probeCallLog).toEqual([])
    }
  })

  it('rejects session substitution during probe read reload without calling port.get under foreign session and cleans up via original authenticated session', async () => {
    const world = await buildSyntheticLegacyFixture('probe-substitution')
    const foreignSessionId = 'foreign-substituted-probe-session'
    let afterSessionId: string | null = null

    const runner = world.createRunner({
      onLoadSession: (context, base) => {
        if (context.phase === 'after') {
          afterSessionId = base.sessionId
          return base
        }
        if (context.phase === 'probe') {
          return {
            ...base,
            accountId: 'foreign-account-during-probe',
            sessionId: foreignSessionId,
          }
        }
        return base
      },
    })
    const req = {
      accountId: world.accountId,
      attemptId: validAttemptId('probe_subst_1'),
      challenge: validChallenge('probe_subst_1'),
      probeObjectToken: validProbeObjectToken('probe_subst_1'),
      deviceMode: 'returning_device' as const,
    }

    await runner.captureBefore(req)
    world.commitProtocolV2()
    world.probeCallLog.length = 0

    const res = await runner.verifyAfter(req)
    expect(res.verdict.verdict).toBe('fail')
    expect(res.verdict.commitEligible).toBe(false)
    expect(res.verdict.reasons).toContain('account_binding_mismatch')
    expect(res.verdict.reasons).toContain('probe_failed')
    expect(res.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
    })
    expect(world.probePort.handles()).toEqual([])

    expect(
      world.probeCallLog.some((entry) => entry.sessionId === foreignSessionId)
    ).toBe(false)
    const putEntry = world.probeCallLog.find((entry) => entry.op === 'put')
    const deleteEntry = world.probeCallLog.find(
      (entry) => entry.op === 'delete'
    )
    expect(putEntry?.sessionId).toBe(afterSessionId)
    expect(deleteEntry?.sessionId).toBe(afterSessionId)

    const v1ProbeWorld = await buildSyntheticLegacyFixture('probe-v1-reject')
    const v1ProbeSessionId = 'downgraded-v1-probe-session'
    const v1ProbeRunner = v1ProbeWorld.createRunner({
      onLoadSession: (context, base) =>
        context.phase === 'probe'
          ? {
              ...base,
              sessionId: v1ProbeSessionId,
              sessionProtocolVersion: 1,
              floor: {
                ...base.floor,
                protocolFloor: 1,
                committedProtocolFloor: 1,
              },
            }
          : base,
    })
    const v1ProbeReq = {
      accountId: v1ProbeWorld.accountId,
      attemptId: validAttemptId('probe_v1_rej_1'),
      challenge: validChallenge('probe_v1_rej_1'),
      probeObjectToken: validProbeObjectToken('probe_v1_rej_1'),
      deviceMode: 'returning_device' as const,
    }
    await v1ProbeRunner.captureBefore(v1ProbeReq)
    v1ProbeWorld.commitProtocolV2()
    v1ProbeWorld.probeCallLog.length = 0

    const v1ProbeRes = await v1ProbeRunner.verifyAfter(v1ProbeReq)
    expect(v1ProbeRes.verdict.verdict).toBe('fail')
    expect(v1ProbeRes.verdict.reasons).toContain('postcommit_protocol_not_v2')
    expect(v1ProbeRes.verdict.reasons).toContain(
      'postcommit_floor_not_committed'
    )
    expect(
      v1ProbeWorld.probeCallLog.some(
        (entry) => entry.sessionId === v1ProbeSessionId
      )
    ).toBe(false)
    expect(v1ProbeWorld.probePort.handles()).toEqual([])
    for (const [fixture, request] of [
      [world, req],
      [v1ProbeWorld, v1ProbeReq],
    ] as const) {
      fixture.adapterCallLog.length = 0
      fixture.probeCallLog.length = 0
      const retry = await fixture.createRunner().verifyAfter(request)
      expect(retry.verdict.commitEligible).toBe(false)
      expect(fixture.adapterCallLog).toEqual([])
      expect(fixture.probeCallLog).toEqual([])
    }
  })

  it('persists a malformed probe rejection and still cleans up using the write session', async () => {
    const world = await buildSyntheticLegacyFixture('bad-probe-metadata')
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('bad_probe_meta'),
      challenge: validChallenge('bad_probe_meta'),
      probeObjectToken: validProbeObjectToken('bad_probe_meta'),
      deviceMode: 'returning_device' as const,
    }
    const runner = world.createRunner({
      onLoadSession: (ctx, base) =>
        ctx.phase === 'probe'
          ? { ...base, sessionProtocolVersion: Number.NaN }
          : base,
    })
    await runner.captureBefore(request)
    world.commitProtocolV2()
    const result = await runner.verifyAfter(request)
    expect(result.verdict.reasons).toContain('invalid_session_metadata')
    expect(world.probePort.handles()).toEqual([])
    expect(world.probeCallLog.map((entry) => entry.op)).toEqual([
      'put',
      'delete',
      'get',
    ])
    expect(
      new Set(world.probeCallLog.map((entry) => entry.sessionId)).size
    ).toBe(1)
    expect(
      (await world.createRunner().verifyAfter(request)).verdict.commitEligible
    ).toBe(false)
  })

  it('stops before reads on a reused precommit session', async () => {
    const world = await buildSyntheticLegacyFixture('before-session-reused')
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('before_reused'),
      challenge: validChallenge('before_reused'),
      probeObjectToken: validProbeObjectToken('before_reused'),
      deviceMode: 'returning_device' as const,
    }
    const runner = world.createRunner({
      truncateSyncChanges: true,
      onLoadSession: (_, base) => ({ ...base, sessionId: 'repeat-before' }),
    })
    expect((await runner.captureBefore(request)).ready).toBe(false)
    world.adapterCallLog.length = 0
    await expect(runner.captureBefore(request)).rejects.toThrow(
      ContinuityCheckpointError
    )
    expect(world.adapterCallLog).toEqual([])
  })

  it('stops for reconciliation on unexpected keyEpoch/keyGeneration increase without touching after adapters or probe, and allows explicitly authorized targets', async () => {
    const world = await buildSyntheticLegacyFixture('unexpected-gen-advance')
    const runner = world.createRunner()
    const req = {
      accountId: world.accountId,
      attemptId: validAttemptId('unauth_gen_adv1'),
      challenge: validChallenge('unauth_gen_adv1'),
      probeObjectToken: validProbeObjectToken('unauth_gen_adv1'),
      deviceMode: 'returning_device' as const,
    }

    await runner.captureBefore(req)
    world.commitProtocolV2()
    world.keyGeneration = 3
    world.floor.keyGeneration = 3
    world.adapterCallLog.length = 0
    world.probeCallLog.length = 0

    const unauthRes = await runner.verifyAfter(req)
    expect(unauthRes.verdict.verdict).toBe('pending_reconcile')
    expect(unauthRes.verdict.commitEligible).toBe(false)
    expect(unauthRes.verdict.reasons).toContain(
      'unexpected_key_generation_advance'
    )
    expect(unauthRes.verdict.reasons).toContain('concurrent_change_pending')
    expect(world.adapterCallLog).toEqual([])
    expect(world.probeCallLog).toEqual([])

    const authWorld = await buildSyntheticLegacyFixture(
      'authorized-gen-advance'
    )
    const authRunner = authWorld.createRunner()
    const authBaseReq = {
      accountId: authWorld.accountId,
      attemptId: validAttemptId('auth_gen_adv_1'),
      challenge: validChallenge('auth_gen_adv_1'),
      probeObjectToken: validProbeObjectToken('auth_gen_adv_1'),
      deviceMode: 'returning_device' as const,
    }
    await authRunner.captureBefore(authBaseReq)
    authWorld.commitProtocolV2()
    authWorld.keyGeneration = 3
    authWorld.floor.keyGeneration = 3

    const authRes = await authRunner.verifyAfter({
      ...authBaseReq,
      expectedKeyEpoch: authWorld.keyEpoch,
      expectedKeyGeneration: 3,
    })
    expect(authRes.verdict.verdict).toBe('pass')
    expect(authRes.verdict.commitEligible).toBe(true)
    expect(authRes.verdict.keyGeneration).toBe(3)
  })

  it('blocks pass and commitEligible on unchanged pre-existing unreadable, recovered unreadable, and pre-existing missing without claiming new loss', async () => {
    const world = await buildSyntheticLegacyFixture('pre-existing-unchanged', {
      includePreExistingUnreadable: true,
    })
    const runner = world.createRunner()
    const req = {
      accountId: world.accountId,
      attemptId: validAttemptId('pre_existing_1'),
      challenge: validChallenge('pre_existing_1'),
      probeObjectToken: validProbeObjectToken('pre_existing_1'),
      deviceMode: 'returning_device' as const,
    }

    const before = await runner.captureBefore(req)
    expect(before.baselineComplete).toBe(true)
    expect(before.beforeCommitted).toBe(true)
    expect(before.ready).toBe(false)
    expect(before.preExistingUnreadableTotal).toBe(1)
    expect(before.preExistingUnreadableByDomain.backup).toBe(1)

    world.commitProtocolV2()
    const unchanged = await runner.verifyAfter(req)
    expect(unchanged.verdict.verdict).toBe('pre_existing_issue')
    expect(unchanged.verdict.commitEligible).toBe(false)
    expect(unchanged.verdict.reasons).toEqual(['pre_existing_issue'])
    expect(unchanged.verdict.domains.backup.preExistingUnreadableCount).toBe(1)
    expect(unchanged.verdict.domains.backup.newlyUnreadableCount).toBe(0)
    expect(unchanged.verdict.domains.backup.missingContentCount).toBe(0)
    expect(unchanged.verdict.domains.backup.changedContentCount).toBe(0)

    const recoveredWorld = await buildSyntheticLegacyFixture(
      'pre-existing-recovered',
      { includePreExistingUnreadable: true }
    )
    const recoveredRunner = recoveredWorld.createRunner()
    const recReq = {
      accountId: recoveredWorld.accountId,
      attemptId: validAttemptId('pre_existing_rec'),
      challenge: validChallenge('pre_existing_rec'),
      probeObjectToken: validProbeObjectToken('pre_existing_rec'),
      deviceMode: 'returning_device' as const,
    }
    await recoveredRunner.captureBefore(recReq)
    recoveredWorld.commitProtocolV2()
    const corruptId = recoveredWorld.preExistingCorruptSlotId!
    const repairedBlob = sealBackup(
      deriveBackupKey(recoveredWorld.currentKey),
      {
        v: BACKUP_PLAINTEXT_VERSION,
        deviceName: 'Repaired Backup',
        platform: 'ios',
        createdAt: recoveredWorld.now(),
        payload: { version: 1, repaired: true },
      },
      { accountId: recoveredWorld.accountId, slotId: corruptId },
      recoveredWorld.randomBytes(24)
    )
    recoveredWorld.backupSlots.set(corruptId, {
      slot: {
        slotId: corruptId,
        size: repairedBlob.length,
        uploadedAt: recoveredWorld.now(),
      },
      blob: repairedBlob,
      etag: toB64u(sha256(repairedBlob)),
    })

    const recovered = await recoveredRunner.verifyAfter(recReq)
    expect(recovered.verdict.verdict).toBe('pre_existing_issue')
    expect(recovered.verdict.commitEligible).toBe(false)
    expect(recovered.verdict.reasons).toEqual(['pre_existing_issue'])
    expect(recovered.verdict.domains.backup.recoveredUnreadableCount).toBe(1)
    expect(recovered.verdict.domains.backup.newlyUnreadableCount).toBe(0)
    expect(recovered.verdict.domains.backup.changedContentCount).toBe(0)

    const preMissingWorld = await buildSyntheticLegacyFixture(
      'pre-existing-missing'
    )
    preMissingWorld.expectedAttachments.push(
      filenameForNoteImage('premissing123456')
    )
    const preMissingRunner = preMissingWorld.createRunner()
    const preMissReq = {
      accountId: preMissingWorld.accountId,
      attemptId: validAttemptId('pre_missing_1'),
      challenge: validChallenge('pre_missing_1'),
      probeObjectToken: validProbeObjectToken('pre_missing_1'),
      deviceMode: 'returning_device' as const,
    }
    const preMissBefore = await preMissingRunner.captureBefore(preMissReq)
    expect(preMissBefore.ready).toBe(false)
    expect(preMissBefore.preExistingUnreadableByDomain.photos).toBe(1)

    preMissingWorld.commitProtocolV2()
    const preMissRes = await preMissingRunner.verifyAfter(preMissReq)
    expect(preMissRes.verdict.verdict).toBe('pre_existing_issue')
    expect(preMissRes.verdict.commitEligible).toBe(false)
    expect(preMissRes.verdict.reasons).toEqual(['pre_existing_issue'])
    expect(preMissRes.verdict.domains.photos.preExistingMissingCount).toBe(1)
    expect(preMissRes.verdict.domains.photos.missingAttachmentCount).toBe(0)

    const afterOnlyMissingWorld =
      await buildSyntheticLegacyFixture('after-only-missing')
    const afterOnlyRunner = afterOnlyMissingWorld.createRunner()
    const afterOnlyReq = {
      accountId: afterOnlyMissingWorld.accountId,
      attemptId: validAttemptId('after_only_miss1'),
      challenge: validChallenge('after_only_miss1'),
      probeObjectToken: validProbeObjectToken('after_only_miss1'),
      deviceMode: 'returning_device' as const,
    }
    await afterOnlyRunner.captureBefore(afterOnlyReq)
    afterOnlyMissingWorld.commitProtocolV2()
    afterOnlyMissingWorld.expectedAttachments.push(
      filenameForNoteImage('aftermissing9999')
    )
    const afterOnlyRes = await afterOnlyRunner.verifyAfter(afterOnlyReq)
    expect(afterOnlyRes.verdict.verdict).toBe('fail')
    expect(afterOnlyRes.verdict.commitEligible).toBe(false)
    expect(afterOnlyRes.verdict.reasons).toContain('missing_attachment')
    expect(afterOnlyRes.verdict.domains.photos.missingAttachmentCount).toBe(1)
  })

  it.each(['missing', 'partial', 'truncated'])(
    'keeps %s shared pages incomplete until the full space is available',
    async (mode) => {
      const world = await buildSyntheticLegacyFixture('shared-pages-missing')
      const runner = world.createRunner()
      const request = {
        accountId: world.accountId,
        attemptId: validAttemptId('absent_pages_1'),
        challenge: validChallenge('absent_pages_1'),
        probeObjectToken: validProbeObjectToken('absent_pages_1'),
        deviceMode: 'returning_device' as const,
      }
      expect((await runner.captureBefore(request)).ready).toBe(true)
      world.commitProtocolV2()
      const pages = world.spaces[0].pages
      const page = pages[0]
      const first = {
        ...page,
        seq: 2,
        cursor: 2,
        records: page.records.slice(0, 2),
        more: mode === 'partial',
      }
      world.spaces[0] = {
        ...world.spaces[0],
        pages: mode === 'missing' ? [] : [first],
        truncated: mode === 'truncated',
      }
      const incomplete = await runner.verifyAfter(request)
      expect(incomplete.verdict.verdict).toBe('incomplete')
      expect(incomplete.verdict.commitEligible).toBe(false)
      expect(incomplete.verdict.reasons).toContain('truncated_inventory')
      expect(incomplete.verdict.reasons).not.toContain('missing_permission')
      expect(world.probeCallLog).toEqual([])
      world.spaces[0] = {
        ...world.spaces[0],
        pages: [
          { ...first, more: true },
          { ...page, records: page.records.slice(2) },
        ],
        truncated: false,
      }
      expect((await runner.verifyAfter(request)).verdict.commitEligible).toBe(
        true
      )
    }
  )

  it('retains a confirmed permission failure when a separate space is incomplete', async () => {
    const world = await buildSyntheticLegacyFixture('failed-and-truncated')
    const runner = world.createRunner()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('failed_and_truncated'),
      challenge: validChallenge('failed_and_truncated'),
      probeObjectToken: validProbeObjectToken('failed_and_truncated'),
      deviceMode: 'returning_device' as const,
    }
    expect((await runner.captureBefore(request)).ready).toBe(true)
    world.commitProtocolV2()
    const page = world.spaces[0].pages[0]
    world.spaces[0] = {
      ...world.spaces[0],
      pages: [
        {
          ...page,
          seq: page.seq + 1,
          members: [
            ...page.members,
            {
              memberId: world.memberIds.removedMemberId,
              dhPub: page.members[0].dhPub,
              joinedAt: world.now(),
            },
          ],
        },
      ],
    }
    world.spaces[1] = { ...world.spaces[1], pages: [] }
    const result = await runner.verifyAfter(request)
    expect(result.verdict.verdict).toBe('fail')
    expect(result.verdict.commitEligible).toBe(false)
    expect(result.verdict.reasons).toContain('removed_member_reappeared')
    expect(result.verdict.reasons).toContain('truncated_inventory')
    expect(world.probeCallLog).toEqual([])
  })

  it.each([
    {
      label: 'missing remote photo bytes',
      seed: 'cross-photo-missing-shared-trunc',
      tag: 'cross_photo_trunc',
      expectedReason: 'missing_attachment' as const,
      mutate: (world: SyntheticContinuityWorld) => {
        const filename = filenameForNoteImage('noteimg-12345678')
        const name = photoName(
          derivePhotoKeys(world.keys.epoch2).nameKey,
          filename
        )
        const photo = world.photos.get(name)!
        world.photos.set(name, {
          meta: photo.meta,
          get blob(): Uint8Array {
            throw new HttpError('client', 404, 'not_found')
          },
        })
      },
      assertFailure: (verdict: ExportedContinuityVerdict) => {
        expect(verdict.domains.photos.status).toBe('fail')
        expect(verdict.domains.photos.missingAttachmentCount).toBe(1)
      },
    },
    {
      label: 'corrupted backup ciphertext',
      seed: 'cross-backup-corrupt-shared-trunc',
      tag: 'cross_backup_trunc',
      expectedReason: 'newly_unreadable' as const,
      mutate: (world: SyntheticContinuityWorld) => {
        const [slotId, entry] = [...world.backupSlots.entries()][1]
        const corrupted = new Uint8Array(entry.blob)
        corrupted[corrupted.length - 1] ^= 0xff
        world.backupSlots.set(slotId, { ...entry, blob: corrupted })
      },
      assertFailure: (verdict: ExportedContinuityVerdict) => {
        expect(verdict.domains.backup.status).toBe('fail')
        expect(verdict.domains.backup.newlyUnreadableCount).toBe(1)
      },
    },
    {
      label: 'recovery credential failure captured after shared',
      seed: 'cross-recovery-fail-shared-trunc',
      tag: 'cross_recov_trunc',
      expectedReason: 'recovery_credential_failed' as const,
      mutate: (world: SyntheticContinuityWorld) => {
        world.recoveryKeyText = world.retiredRecoveryKeyText
      },
      assertFailure: (verdict: ExportedContinuityVerdict) => {
        expect(verdict.domains.recovery.status).toBe('fail')
        expect(verdict.domains.recovery.newlyUnreadableCount).toBe(1)
        expect(verdict.recovery.recoveryKeyVerified).toBe(false)
      },
    },
  ])(
    'retains confirmed cross-domain failure ($label) while shared is truncated, skips probe, and keeps failure after full-page retry',
    async ({ seed, tag, expectedReason, mutate, assertFailure }) => {
      const world = await buildSyntheticLegacyFixture(seed)
      const runner = world.createRunner()
      const request = {
        accountId: world.accountId,
        attemptId: validAttemptId(tag),
        challenge: validChallenge(tag),
        probeObjectToken: validProbeObjectToken(tag),
        deviceMode: 'returning_device' as const,
      }
      expect((await runner.captureBefore(request)).ready).toBe(true)
      world.commitProtocolV2()

      const fullPage = world.spaces[0].pages[0]
      const firstPage = {
        ...fullPage,
        seq: 2,
        cursor: 2,
        records: fullPage.records.slice(0, 2),
        more: false,
      }
      world.spaces[0] = {
        ...world.spaces[0],
        pages: [firstPage],
        truncated: true,
      }
      mutate(world)
      world.adapterCallLog.length = 0
      world.probeCallLog.length = 0

      const truncatedResult = await runner.verifyAfter(request)
      expect(truncatedResult.verdict.verdict).toBe('fail')
      expect(truncatedResult.verdict.commitEligible).toBe(false)
      expect(truncatedResult.verdict.domains.shared.status).toBe('incomplete')
      expect(truncatedResult.verdict.reasons).toContain(expectedReason)
      expect(truncatedResult.verdict.reasons).toContain('truncated_inventory')
      expect(truncatedResult.verdict.reasons).toContain('incomplete_domain')
      expect(truncatedResult.verdict.reasons).toContain('probe_incomplete')
      expect(truncatedResult.verdict.probe.status).toBe('incomplete')
      expect(truncatedResult.verdict.probe.cleanup).toBe('not_created')
      expect(world.probeCallLog).toEqual([])
      assertFailure(truncatedResult.verdict)

      const afterDomains = world.adapterCallLog
        .filter((entry) => entry.phase === 'after')
        .map((entry) => entry.domain)
      expect(afterDomains.indexOf('shared')).toBeGreaterThanOrEqual(0)
      expect(afterDomains.indexOf('recovery')).toBeGreaterThan(
        afterDomains.indexOf('shared')
      )

      world.spaces[0] = {
        ...world.spaces[0],
        pages: [
          { ...firstPage, more: true },
          { ...fullPage, records: fullPage.records.slice(2) },
        ],
        truncated: false,
      }

      const retryResult = await runner.verifyAfter(request)
      expect(retryResult.verdict.verdict).toBe('fail')
      expect(retryResult.verdict.commitEligible).toBe(false)
      expect(retryResult.verdict.domains.shared.status).toBe('pass')
      expect(retryResult.verdict.reasons).toContain(expectedReason)
      expect(retryResult.verdict.reasons).not.toContain('truncated_inventory')
      expect(retryResult.verdict.reasons).not.toContain('incomplete_domain')
      expect(retryResult.verdict.reasons).not.toContain('probe_incomplete')
      expect(retryResult.verdict.probe.status).toBe('pass')
      expect(retryResult.verdict.probe.cleanup).toBe('cleaned')
      expect(world.probePort.handles()).toEqual([])
      assertFailure(retryResult.verdict)
    }
  )

  it('blocks a clean restore when a previously local photo is now listed but its bytes are missing', async () => {
    const world = await buildSyntheticLegacyFixture('clean-missing-remote')
    const filename = filenameForNoteImage('noteimg-12345678')
    const name = photoName(derivePhotoKeys(world.keys.epoch2).nameKey, filename)
    const photo = world.photos.get(name)!
    expect(world.photos.delete(name)).toBe(true)
    world.localUnsyncedPhotos[0].filename = filename
    const runner = world.createRunner()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('clean_missing_1'),
      challenge: validChallenge('clean_missing_1'),
      probeObjectToken: validProbeObjectToken('clean_missing_1'),
      deviceMode: 'clean_device_restore' as const,
    }
    expect((await runner.captureBefore(request)).ready).toBe(true)
    world.commitProtocolV2({
      keyProvenance: 'fresh_recovery_key',
      usedCachedKey: false,
    })
    world.localUnsyncedPhotos = []
    world.photos.set(name, {
      meta: photo.meta,
      get blob(): Uint8Array {
        throw new HttpError('client', 404, 'not_found')
      },
    })
    const result = await runner.verifyAfter(request)
    expect(result.verdict.verdict).toBe('fail')
    expect(result.verdict.commitEligible).toBe(false)
    expect(result.verdict.reasons).toContain('missing_attachment')
    expect(result.verdict.domains.photos.missingAttachmentCount).toBe(1)
  })

  it('requires fresh recovery provenance without cached keys for clean_device_restore and distinguishes returning_device', async () => {
    const world = await buildSyntheticLegacyFixture('clean-restore-fresh')
    const runner = world.createRunner()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('clean_restore_1'),
      challenge: validChallenge('clean_restore_1'),
      probeObjectToken: validProbeObjectToken('clean_restore_1'),
      deviceMode: 'clean_device_restore' as const,
    }

    await runner.captureBefore(request)
    world.commitProtocolV2({
      keyProvenance: 'fresh_recovery_key',
      usedCachedKey: false,
    })
    world.localUnsyncedEdits = []
    world.localUnsyncedPhotos = []
    world.spaces[0] = {
      ...world.spaces[0],
      localPendingEdits: [],
      localPendingInvites: [],
    }
    world.buddies = {
      ...world.buddies,
      localUnsyncedEdits: [],
    }

    const cleanResult = await runner.verifyAfter(request)
    expect(cleanResult.verdict.verdict).toBe('pass')
    expect(cleanResult.verdict.commitEligible).toBe(true)
    expect(cleanResult.verdict.deviceMode).toBe('clean_device_restore')
    expect(cleanResult.verdict.recovery.cleanDeviceFreshRecoveryVerified).toBe(
      true
    )
    expect(
      cleanResult.verdict.domains.sync.expectedCleanDeviceOmissionCount
    ).toBe(1)
    expect(
      cleanResult.verdict.domains.photos.expectedCleanDeviceOmissionCount
    ).toBe(1)
    expect(
      cleanResult.verdict.domains.shared.expectedCleanDeviceOmissionCount
    ).toBe(3)

    const keystoreCleanWorld = await buildSyntheticLegacyFixture(
      'clean-restore-keystore-rejected'
    )
    const keystoreRunner = keystoreCleanWorld.createRunner()
    const keystoreReq = {
      accountId: keystoreCleanWorld.accountId,
      attemptId: validAttemptId('clean_keystore_1'),
      challenge: validChallenge('clean_keystore_1'),
      probeObjectToken: validProbeObjectToken('clean_keystore_1'),
      deviceMode: 'clean_device_restore' as const,
    }
    await keystoreRunner.captureBefore(keystoreReq)
    keystoreCleanWorld.commitProtocolV2({ keyProvenance: 'device_keystore' })
    keystoreCleanWorld.adapterCallLog.length = 0
    keystoreCleanWorld.probeCallLog.length = 0
    const keystoreRes = await keystoreRunner.verifyAfter(keystoreReq)
    expect(keystoreRes.verdict.verdict).toBe('fail')
    expect(keystoreRes.verdict.commitEligible).toBe(false)
    expect(keystoreRes.verdict.recovery.cleanDeviceFreshRecoveryVerified).toBe(
      false
    )
    expect(keystoreRes.verdict.reasons).toContain(
      'clean_device_recovery_unverified'
    )
    expect(keystoreCleanWorld.adapterCallLog).toEqual([])
    expect(keystoreCleanWorld.probeCallLog).toEqual([])

    const cachedKeyWorld = await buildSyntheticLegacyFixture(
      'clean-restore-cached-key'
    )
    const cachedKeyRunner = cachedKeyWorld.createRunner()
    const cachedReq = {
      accountId: cachedKeyWorld.accountId,
      attemptId: validAttemptId('clean_cached_key'),
      challenge: validChallenge('clean_cached_key'),
      probeObjectToken: validProbeObjectToken('clean_cached_key'),
      deviceMode: 'clean_device_restore' as const,
    }
    await cachedKeyRunner.captureBefore(cachedReq)
    cachedKeyWorld.commitProtocolV2({
      keyProvenance: 'fresh_passkey_unwrap',
      usedCachedKey: true,
    })
    cachedKeyWorld.adapterCallLog.length = 0
    cachedKeyWorld.probeCallLog.length = 0
    const cachedKeyRes = await cachedKeyRunner.verifyAfter(cachedReq)
    expect(cachedKeyRes.verdict.verdict).toBe('fail')
    expect(cachedKeyRes.verdict.commitEligible).toBe(false)
    expect(cachedKeyRes.verdict.reasons).toContain('cached_key_detected')
    expect(cachedKeyRes.verdict.reasons).toContain(
      'clean_device_recovery_unverified'
    )
    expect(cachedKeyWorld.adapterCallLog).toEqual([])
    expect(cachedKeyWorld.probeCallLog).toEqual([])

    const returningWorld = await buildSyntheticLegacyFixture(
      'returning-loses-unsynced'
    )
    const returningRunner = returningWorld.createRunner()
    const retReq = {
      accountId: returningWorld.accountId,
      attemptId: validAttemptId('returning_loss_1'),
      challenge: validChallenge('returning_loss_1'),
      probeObjectToken: validProbeObjectToken('returning_loss_1'),
      deviceMode: 'returning_device' as const,
    }
    await returningRunner.captureBefore(retReq)
    returningWorld.commitProtocolV2()
    returningWorld.localUnsyncedEdits = []
    const returningLoss = await returningRunner.verifyAfter(retReq)
    expect(returningLoss.verdict.verdict).toBe('fail')
    expect(returningLoss.verdict.commitEligible).toBe(false)
    expect(returningLoss.verdict.reasons).toContain('missing_content')
    expect(returningLoss.verdict.domains.sync.missingContentCount).toBe(1)
  })

  it('rejects modified key history and invalidates stale cached results after floor drop', async () => {
    const histWorld = await buildSyntheticLegacyFixture('mutated-key-history')
    const histRunner = histWorld.createRunner()
    const histReq = {
      accountId: histWorld.accountId,
      attemptId: validAttemptId('mut_key_hist_1'),
      challenge: validChallenge('mut_key_hist_1'),
      probeObjectToken: validProbeObjectToken('mut_key_hist_1'),
      deviceMode: 'returning_device' as const,
    }
    await histRunner.captureBefore(histReq)
    histWorld.commitProtocolV2()
    const tamperedHistory = appendKeyHistory(
      appendKeyHistory(
        null,
        keyHistoryEntry(
          histWorld.randomBytes(32),
          0,
          histWorld.keyHistory.entries[0].retiredAt
        )
      ),
      histWorld.keyHistory.entries[1]
    )
    histWorld.sealedKeyHistory = sealKeyHistory(
      histWorld.currentKey,
      histWorld.accountId,
      histWorld.keyEpoch,
      tamperedHistory,
      histWorld.randomBytes(24)
    )
    const histRes = await histRunner.verifyAfter(histReq)
    expect(histRes.verdict.verdict).toBe('fail')
    expect(histRes.verdict.commitEligible).toBe(false)
    expect(histRes.verdict.reasons).toContain('recovery_credential_failed')

    const staleCacheWorld = await buildSyntheticLegacyFixture(
      'no-stale-pass-on-change'
    )
    const staleRunner = staleCacheWorld.createRunner()
    const staleReq = {
      accountId: staleCacheWorld.accountId,
      attemptId: validAttemptId('stale_cache_1'),
      challenge: validChallenge('stale_cache_1'),
      probeObjectToken: validProbeObjectToken('stale_cache_1'),
      deviceMode: 'returning_device' as const,
    }
    await staleRunner.captureBefore(staleReq)
    staleCacheWorld.commitProtocolV2()
    const passFirst = await staleRunner.verifyAfter(staleReq)
    expect(passFirst.verdict.verdict).toBe('pass')

    staleCacheWorld.adapterCallLog.length = 0
    staleCacheWorld.probeCallLog.length = 0
    staleCacheWorld.floor.committedProtocolFloor = 1
    const afterFloorDrop = await staleRunner.verifyAfter(staleReq)
    expect(afterFloorDrop.verdict.verdict).toBe('fail')
    expect(afterFloorDrop.verdict.commitEligible).toBe(false)
    expect(afterFloorDrop.verdict.reasons).toContain(
      'postcommit_floor_not_committed'
    )
    expect(staleCacheWorld.adapterCallLog).toEqual([])
    expect(staleCacheWorld.probeCallLog).toEqual([])
  })

  it('distinguishes concurrent advances and reseals (pending_reconcile) from same-order tampering (fail), and reconciles cleanly', async () => {
    const world = await buildSyntheticLegacyFixture('concurrent-changes')
    const runner = world.createRunner()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('concurrent_1'),
      challenge: validChallenge('concurrent_1'),
      probeObjectToken: validProbeObjectToken('concurrent_1'),
      deviceMode: 'returning_device' as const,
    }

    await runner.captureBefore(request)
    world.commitProtocolV2()
    world.advanceClock(5_000)

    const [ownSlotId, ownEntry] = [...world.syncSlots.entries()][0]
    const updatedBlob = sealSyncBlob(
      deriveSyncKey(world.currentKey),
      {
        v: BACKUP_PLAINTEXT_VERSION,
        deviceName: 'Synthetic iPhone',
        platform: 'ios',
        createdAt: world.now(),
        payload: { version: 1, writtenAt: world.now(), updated: true },
      },
      { accountId: world.accountId, slotId: ownSlotId },
      world.randomBytes(24)
    )
    world.syncSlots.set(ownSlotId, {
      slot: {
        ...ownEntry.slot,
        etag: toB64u(sha256(updatedBlob)),
        size: updatedBlob.length,
        updatedAt: world.now(),
      },
      blob: updatedBlob,
    })

    const newChId = newChangeId(world.randomBytes)
    const newChBlob = sealChange(
      deriveSyncKey(world.currentKey),
      { op: 'upsert', recordId: 'syn-contact-2' },
      { accountId: world.accountId, slotId: ownSlotId, changeId: newChId },
      world.randomBytes(24)
    )
    world.syncChanges.push({
      sequence: 3,
      slotId: ownSlotId,
      changeId: newChId,
      createdAt: world.now(),
      blob: toB64u(newChBlob),
    })

    const pendingResult = await runner.verifyAfter(request)
    expect(pendingResult.verdict.verdict).toBe('pending_reconcile')
    expect(pendingResult.verdict.commitEligible).toBe(false)
    expect(pendingResult.verdict.reasons).toContain('concurrent_change_pending')
    expect(pendingResult.verdict.domains.sync.concurrentCount).toBe(2)

    const reconcileRequest = {
      ...request,
      attemptId: validAttemptId('concurrent_rec_2'),
      challenge: validChallenge('concurrent_rec_2'),
      probeObjectToken: validProbeObjectToken('concurrent_rec_2'),
    }
    await runner.captureBefore(reconcileRequest)
    const reconciled = await runner.verifyAfter(reconcileRequest)
    expect(reconciled.verdict.verdict).toBe('pass')
    expect(reconciled.verdict.commitEligible).toBe(true)

    const sameOrderTamperWorld = await buildSyntheticLegacyFixture(
      'same-order-new-etag'
    )
    const tamperRunner = sameOrderTamperWorld.createRunner()
    const tamperReq = {
      accountId: sameOrderTamperWorld.accountId,
      attemptId: validAttemptId('same_order_tamp'),
      challenge: validChallenge('same_order_tamp'),
      probeObjectToken: validProbeObjectToken('same_order_tamp'),
      deviceMode: 'returning_device' as const,
    }
    await tamperRunner.captureBefore(tamperReq)
    sameOrderTamperWorld.commitProtocolV2()
    const [slotId, entry] = [...sameOrderTamperWorld.backupSlots.entries()][1]
    const tamperedBlob = sealBackup(
      deriveBackupKey(sameOrderTamperWorld.currentKey),
      {
        v: BACKUP_PLAINTEXT_VERSION,
        deviceName: 'Synthetic iPhone',
        platform: 'ios',
        createdAt: entry.slot.uploadedAt,
        payload: { version: 1, silentlyAltered: true },
      },
      { accountId: sameOrderTamperWorld.accountId, slotId },
      sameOrderTamperWorld.randomBytes(24)
    )
    sameOrderTamperWorld.backupSlots.set(slotId, {
      slot: { ...entry.slot, size: tamperedBlob.length },
      blob: tamperedBlob,
      etag: toB64u(sha256(tamperedBlob)),
    })
    const tamperRes = await tamperRunner.verifyAfter(tamperReq)
    expect(tamperRes.verdict.verdict).toBe('fail')
    expect(tamperRes.verdict.commitEligible).toBe(false)
    expect(tamperRes.verdict.reasons).toContain('changed_content')
    expect(tamperRes.verdict.domains.backup.changedContentCount).toBe(1)

    const resealWorld = await buildSyntheticLegacyFixture(
      'reseal-new-etag-same-content'
    )
    const resealRunner = resealWorld.createRunner()
    const resealReq = {
      accountId: resealWorld.accountId,
      attemptId: validAttemptId('reseal_reconcile'),
      challenge: validChallenge('reseal_reconcile'),
      probeObjectToken: validProbeObjectToken('reseal_reconcile'),
      deviceMode: 'returning_device' as const,
    }
    await resealRunner.captureBefore(resealReq)
    resealWorld.commitProtocolV2()
    const [rSlotId, rEntry] = [...resealWorld.backupSlots.entries()][1]
    resealWorld.backupSlots.set(rSlotId, {
      ...rEntry,
      etag: 'new-reseal-etag-identity',
    })
    const resealRes = await resealRunner.verifyAfter(resealReq)
    expect(resealRes.verdict.verdict).toBe('pending_reconcile')
    expect(resealRes.verdict.commitEligible).toBe(false)
    expect(resealRes.verdict.reasons).toContain('concurrent_change_pending')
  })

  it('detects permission/member/scope/link/rekey regressions while allowing concurrent invite expiry at newer revision to reconcile', async () => {
    const removedWorld = await buildSyntheticLegacyFixture('removed-reappeared')
    const removedRunner = removedWorld.createRunner()
    const removedReq = {
      accountId: removedWorld.accountId,
      attemptId: validAttemptId('removed_member_1'),
      challenge: validChallenge('removed_member_1'),
      probeObjectToken: validProbeObjectToken('removed_member_1'),
      deviceMode: 'returning_device' as const,
    }
    await removedRunner.captureBefore(removedReq)
    removedWorld.commitProtocolV2()
    const carPage = removedWorld.spaces[0].pages[0]
    removedWorld.spaces[0] = {
      ...removedWorld.spaces[0],
      pages: [
        {
          ...carPage,
          seq: carPage.seq + 1,
          members: [
            ...carPage.members,
            {
              memberId: removedWorld.memberIds.removedMemberId,
              dhPub: carPage.members[0].dhPub,
              joinedAt: removedWorld.now(),
            },
          ],
        },
      ],
    }
    const removedRes = await removedRunner.verifyAfter(removedReq)
    expect(removedRes.verdict.verdict).toBe('fail')
    expect(removedRes.verdict.reasons).toContain('removed_member_reappeared')
    expect(removedRes.verdict.reasons).toContain('changed_permission')

    const scopeWorld = await buildSyntheticLegacyFixture('scope-and-link-loss')
    const scopeRunner = scopeWorld.createRunner()
    const scopeReq = {
      accountId: scopeWorld.accountId,
      attemptId: validAttemptId('scope_link_loss1'),
      challenge: validChallenge('scope_link_loss1'),
      probeObjectToken: validProbeObjectToken('scope_link_loss1'),
      deviceMode: 'returning_device' as const,
    }
    await scopeRunner.captureBefore(scopeReq)
    scopeWorld.commitProtocolV2()
    const terrPage = scopeWorld.spaces[1].pages[0]
    scopeWorld.spaces[1] = {
      ...scopeWorld.spaces[1],
      pages: [
        {
          ...terrPage,
          seq: terrPage.seq + 1,
          rekeyNeeded: true,
          members: [terrPage.members[0]],
          scoped: {
            ...terrPage.scoped!,
            members: [
              {
                ...terrPage.scoped!.members[0],
                scopes: ['restricted-scope-only'],
              },
            ],
            holders: [],
            links: [],
          },
        },
      ],
    }
    const scopeRes = await scopeRunner.verifyAfter(scopeReq)
    expect(scopeRes.verdict.verdict).toBe('fail')
    expect(scopeRes.verdict.commitEligible).toBe(false)
    expect(scopeRes.verdict.reasons).toContain('changed_permission')

    const expiredInviteWorld = await buildSyntheticLegacyFixture(
      'concurrent-invite-expiry'
    )
    const expRunner = expiredInviteWorld.createRunner()
    const expReq = {
      accountId: expiredInviteWorld.accountId,
      attemptId: validAttemptId('invite_expiry_1'),
      challenge: validChallenge('invite_expiry_1'),
      probeObjectToken: validProbeObjectToken('invite_expiry_1'),
      deviceMode: 'returning_device' as const,
    }
    await expRunner.captureBefore(expReq)
    expiredInviteWorld.commitProtocolV2()
    const carPage2 = expiredInviteWorld.spaces[0].pages[0]
    expiredInviteWorld.spaces[0] = {
      ...expiredInviteWorld.spaces[0],
      pages: [
        {
          ...carPage2,
          seq: carPage2.seq + 1,
          invites: [],
          records: carPage2.records.map((record) =>
            record.recordId.startsWith('i.')
              ? {
                  ...record,
                  seq: carPage2.seq + 1,
                  deleted: true,
                  blob: sealRecord(
                    newSpaceKey(expiredInviteWorld.randomBytes),
                    {
                      spaceId: expiredInviteWorld.spaceIds.carSpaceId,
                      epoch: 2,
                      recordId: record.recordId,
                      deleted: true,
                      stamp: record.stamp + 1000,
                    },
                    { kind: 'invite' },
                    expiredInviteWorld.randomBytes(24)
                  ),
                }
              : record
          ),
        },
      ],
    }
    const expRes = await expRunner.verifyAfter(expReq)
    const permComparison = expRes.localComparison.items.find(
      (item) =>
        item.itemId ===
        `shared:permissions:${expiredInviteWorld.spaceIds.carSpaceId}`
    )
    expect(permComparison?.outcome).toBe('concurrent_change')

    const mutCorruptWorld = await buildSyntheticLegacyFixture(
      'mutated-preexisting-unreadable',
      { includePreExistingUnreadable: true }
    )
    const mutCorruptRunner = mutCorruptWorld.createRunner()
    const mutReq = {
      accountId: mutCorruptWorld.accountId,
      attemptId: validAttemptId('mut_corrupt_1'),
      challenge: validChallenge('mut_corrupt_1'),
      probeObjectToken: validProbeObjectToken('mut_corrupt_1'),
      deviceMode: 'returning_device' as const,
    }
    await mutCorruptRunner.captureBefore(mutReq)
    mutCorruptWorld.commitProtocolV2()
    const corruptId = mutCorruptWorld.preExistingCorruptSlotId!
    const corruptEntry = mutCorruptWorld.backupSlots.get(corruptId)!
    mutCorruptWorld.backupSlots.set(corruptId, {
      ...corruptEntry,
      blob: concatBytes(
        new Uint8Array([1]),
        mutCorruptWorld.randomBytes(24 + 48)
      ),
    })
    const mutRes = await mutCorruptRunner.verifyAfter(mutReq)
    expect(mutRes.verdict.verdict).toBe('fail')
    expect(mutRes.verdict.reasons).toContain(
      'changed_ciphertext_still_unreadable'
    )
  })

  it('rehearses isolated rollback while enforcing monotonic floors and forbidding old-only server', async () => {
    const world = await buildSyntheticLegacyFixture('rollback-safe')
    const runner = world.createRunner()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('rollback_safe_1'),
      challenge: validChallenge('rollback_safe_1'),
      probeObjectToken: validProbeObjectToken('rollback_safe_1'),
      deviceMode: 'returning_device' as const,
    }

    await runner.captureBefore(request)
    world.commitProtocolV2()
    world.advanceClock(2_000)

    const safeRollback = await runner.verifyAfter(request)
    expect(safeRollback.verdict.verdict).toBe('pass')
    expect(safeRollback.verdict.commitEligible).toBe(true)

    const floorDropWorld = await buildSyntheticLegacyFixture(
      'rollback-epoch-drop'
    )
    const floorRunner = floorDropWorld.createRunner()
    const floorReq = {
      accountId: floorDropWorld.accountId,
      attemptId: validAttemptId('rollback_epoch_1'),
      challenge: validChallenge('rollback_epoch_1'),
      probeObjectToken: validProbeObjectToken('rollback_epoch_1'),
      deviceMode: 'returning_device' as const,
    }
    await floorRunner.captureBefore(floorReq)
    floorDropWorld.commitProtocolV2()
    floorDropWorld.keyEpoch = 1
    floorDropWorld.floor.keyEpoch = 1
    floorDropWorld.adapterCallLog.length = 0
    floorDropWorld.probeCallLog.length = 0
    const epochDropRes = await floorRunner.verifyAfter(floorReq)
    expect(epochDropRes.verdict.verdict).toBe('fail')
    expect(epochDropRes.verdict.keyFloorPreserved).toBe(false)
    expect(epochDropRes.verdict.reasons).toContain('epoch_floor_reduced')
    expect(floorDropWorld.adapterCallLog).toEqual([])
    expect(floorDropWorld.probeCallLog).toEqual([])
  })

  it('rehearses interrupted retries with explicit authoritativePhase, immutable baseline, orphan probe cleanup, and non-leaking failed orphan cleanup', async () => {
    const world = await buildSyntheticLegacyFixture('interrupted-retry')
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('retry_auth_1'),
      challenge: validChallenge('retry_auth_1'),
      probeObjectToken: validProbeObjectToken('retry_auth_1'),
      deviceMode: 'returning_device' as const,
    }

    const runner1 = world.createRunner({
      pageSize: 1,
      failOn: { phase: 'before', domain: 'photos', once: true },
    })
    await expect(runner1.captureBefore(request)).rejects.toThrow(
      'Simulated interruption during before:photos'
    )

    world.commitProtocolV2()
    const prematurePostcommit = await runner1.resume({
      ...request,
      authoritativePhase: 'postcommit',
    })
    expect(prematurePostcommit.phase).toBe('postcommit')
    if (prematurePostcommit.phase === 'postcommit') {
      expect(prematurePostcommit.after.verdict.verdict).toBe('incomplete')
      expect(prematurePostcommit.after.verdict.reasons).toContain(
        'incomplete_before_baseline'
      )
    }

    world.sessionState.sessionProtocolVersion = 1
    world.floor.protocolFloor = 1
    world.floor.committedProtocolFloor = 1
    const reloadsBeforePrecommit = world.reloadLog.length
    const runnerPre = world.createRunner({ pageSize: 1 })
    const resumedBefore = await runnerPre.resume({
      ...request,
      authoritativePhase: 'precommit',
    })
    expect(resumedBefore.phase).toBe('precommit')
    if (resumedBefore.phase === 'precommit') {
      expect(resumedBefore.before.ready).toBe(true)
      expect(resumedBefore.before.beforeCommitted).toBe(true)
    }
    expect(
      world.reloadLog
        .slice(reloadsBeforePrecommit)
        .every((entry) => entry.phase === 'before')
    ).toBe(true)

    const idempotentPrecommit = await runnerPre.resume({
      ...request,
      authoritativePhase: 'precommit',
    })
    expect(idempotentPrecommit.phase).toBe('precommit')
    expect(
      world.reloadLog
        .slice(reloadsBeforePrecommit)
        .every((entry) => entry.phase === 'before')
    ).toBe(true)

    world.commitProtocolV2()
    const runner2 = world.createRunner({
      pageSize: 1,
      failOn: { phase: 'after', domain: 'shared', once: true },
    })
    await expect(
      runner2.resume({ ...request, authoritativePhase: 'postcommit' })
    ).rejects.toThrow('Simulated interruption during after:shared')

    const storedKeys = Object.keys(world.checkpointStore.rawEntries())
    const orphanedHandle = `pq-probe-${request.attemptId}-orphaned`
    await world.probePort.put(orphanedHandle, new Uint8Array([1, 2, 3, 4]), {
      attemptId: request.attemptId,
      challenge: request.challenge,
      probeObjectToken: request.probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
    })
    const midAfterState = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[storedKeys[0]],
      {
        accountId: request.accountId,
        attemptId: request.attemptId,
        challenge: request.challenge,
        probeObjectToken: request.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    midAfterState.pendingProbeHandle = orphanedHandle
    await world.checkpointStore.write(
      storedKeys[0],
      sealCheckpoint(world.currentKey, midAfterState, world.randomBytes(24))
    )

    const runner3 = world.createRunner({ pageSize: 1 })
    const wrongChallengeRes = await runner3.verifyAfter({
      ...request,
      challenge: validChallenge('wrong_resume_challenge'),
    })
    expect(wrongChallengeRes.verdict.verdict).toBe('fail')
    expect(wrongChallengeRes.verdict.reasons).toContain(
      'checkpoint_binding_mismatch'
    )

    const finalRes = await runner3.resume({
      ...request,
      authoritativePhase: 'postcommit',
    })
    expect(finalRes.phase).toBe('postcommit')
    if (finalRes.phase === 'postcommit') {
      expect(finalRes.after.verdict.verdict).toBe('pass')
      expect(finalRes.after.verdict.commitEligible).toBe(true)
      expect(finalRes.after.verdict.probe).toEqual({
        status: 'pass',
        cleanup: 'cleaned',
        objectGeneration: 2,
        checksumMatched: true,
        cleanupConfirmed: true,
      })
    }
    expect(world.probePort.handles()).toEqual([])

    const orphanLeakWorld = await buildSyntheticLegacyFixture(
      'orphan-cleanup-preserved'
    )
    const orphanReq = {
      accountId: orphanLeakWorld.accountId,
      attemptId: validAttemptId('orphan_keep_1'),
      challenge: validChallenge('orphan_keep_1'),
      probeObjectToken: validProbeObjectToken('orphan_keep_1'),
      deviceMode: 'returning_device' as const,
    }
    const orphanRunner = orphanLeakWorld.createRunner()
    await orphanRunner.captureBefore(orphanReq)
    orphanLeakWorld.commitProtocolV2()
    const orphanKey = Object.keys(
      orphanLeakWorld.checkpointStore.rawEntries()
    )[0]
    const stuckHandle = `pq-probe-${orphanReq.attemptId}-stuck`
    await orphanLeakWorld.probePort.put(
      stuckHandle,
      new Uint8Array([9, 9, 9]),
      {
        attemptId: orphanReq.attemptId,
        challenge: orphanReq.challenge,
        probeObjectToken: orphanReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    const originalDelete = orphanLeakWorld.probePort.delete
    orphanLeakWorld.probePort.delete = async () => undefined
    const stateWithOrphan = openCheckpoint(
      orphanLeakWorld.currentKey,
      orphanLeakWorld.checkpointStore.rawEntries()[orphanKey],
      {
        accountId: orphanReq.accountId,
        attemptId: orphanReq.attemptId,
        challenge: orphanReq.challenge,
        probeObjectToken: orphanReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    stateWithOrphan.pendingProbeHandle = stuckHandle
    await orphanLeakWorld.checkpointStore.write(
      orphanKey,
      sealCheckpoint(
        orphanLeakWorld.currentKey,
        stateWithOrphan,
        orphanLeakWorld.randomBytes(24)
      )
    )
    const stuckRes = await orphanRunner.verifyAfter(orphanReq)
    expect(stuckRes.verdict.verdict).toBe('fail')
    expect(stuckRes.verdict.reasons).toContain('probe_cleanup_failed')
    const afterStuckState = openCheckpoint(
      orphanLeakWorld.currentKey,
      orphanLeakWorld.checkpointStore.rawEntries()[orphanKey],
      {
        accountId: orphanReq.accountId,
        attemptId: orphanReq.attemptId,
        challenge: orphanReq.challenge,
        probeObjectToken: orphanReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    expect(afterStuckState.pendingProbeHandle).toBe(stuckHandle)
    expect(orphanLeakWorld.probePort.handles()).toEqual([stuckHandle])
    orphanLeakWorld.probePort.delete = originalDelete
  })

  it('prevents retry erasure of afterBinding drift, never serves stale cached after passes, and unblocks pending_reconcile/transient retries', async () => {
    const driftWorld = await buildSyntheticLegacyFixture('after-binding-drift')
    const driftRunner = driftWorld.createRunner()
    const driftReq = {
      accountId: driftWorld.accountId,
      attemptId: validAttemptId('after_drift_1'),
      challenge: validChallenge('after_drift_1'),
      probeObjectToken: validProbeObjectToken('after_drift_1'),
      deviceMode: 'returning_device' as const,
    }
    await driftRunner.captureBefore(driftReq)
    driftWorld.commitProtocolV2()
    const initialPass = await driftRunner.verifyAfter(driftReq)
    expect(initialPass.verdict.verdict).toBe('pass')

    driftWorld.keyGeneration = 3
    driftWorld.floor.keyGeneration = 3
    const call1 = await driftRunner.verifyAfter({
      ...driftReq,
      expectedKeyEpoch: driftWorld.keyEpoch,
      expectedKeyGeneration: 3,
    })
    expect(call1.verdict.verdict).toBe('fail')
    expect(call1.verdict.reasons).toContain('key_generation_mismatch')

    const call2 = await driftRunner.verifyAfter({
      ...driftReq,
      expectedKeyEpoch: driftWorld.keyEpoch,
      expectedKeyGeneration: 3,
    })
    expect(call2.verdict.verdict).toBe('fail')
    expect(call2.verdict.commitEligible).toBe(false)
    expect(call2.verdict.reasons).toContain('key_generation_mismatch')

    const staleWorld = await buildSyntheticLegacyFixture('stale-after-reverify')
    const staleRunner = staleWorld.createRunner()
    const staleReq = {
      accountId: staleWorld.accountId,
      attemptId: validAttemptId('stale_reverify1'),
      challenge: validChallenge('stale_reverify1'),
      probeObjectToken: validProbeObjectToken('stale_reverify1'),
      deviceMode: 'returning_device' as const,
    }
    await staleRunner.captureBefore(staleReq)
    staleWorld.commitProtocolV2()
    const firstPass = await staleRunner.verifyAfter(staleReq)
    expect(firstPass.verdict.verdict).toBe('pass')

    staleWorld.adapterCallLog.length = 0
    staleWorld.probeCallLog.length = 0
    staleWorld.localUnsyncedEdits = []
    const afterDegradation = await staleRunner.verifyAfter(staleReq)
    expect(afterDegradation.verdict.verdict).toBe('fail')
    expect(afterDegradation.verdict.commitEligible).toBe(false)
    expect(afterDegradation.verdict.reasons).toContain('missing_content')
    expect(staleWorld.adapterCallLog.length).toBeGreaterThan(0)
    expect(staleWorld.probeCallLog.length).toBeGreaterThan(0)

    const retryWorld = await buildSyntheticLegacyFixture(
      'retry-after-transient'
    )
    const retryRunner = retryWorld.createRunner()
    const retryReq = {
      accountId: retryWorld.accountId,
      attemptId: validAttemptId('retry_transient1'),
      challenge: validChallenge('retry_transient1'),
      probeObjectToken: validProbeObjectToken('retry_transient1'),
      deviceMode: 'returning_device' as const,
    }
    await retryRunner.captureBefore(retryReq)
    retryWorld.commitProtocolV2()
    const savedLocal = [...retryWorld.localUnsyncedEdits]
    retryWorld.localUnsyncedEdits = []
    const transientFail = await retryRunner.verifyAfter(retryReq)
    expect(transientFail.verdict.verdict).toBe('fail')

    retryWorld.localUnsyncedEdits = savedLocal
    const recoveredPass = await retryRunner.verifyAfter(retryReq)
    expect(recoveredPass.verdict.verdict).toBe('pass')
    expect(recoveredPass.verdict.commitEligible).toBe(true)
  })

  it('detects scoped member/link/invite/transfer permission regressions, handles localPendingInvites advance, and rejects repeated after sessionId', async () => {
    const permWorld = await buildSyntheticLegacyFixture(
      'scoped-perm-regressions'
    )
    const permRunner = permWorld.createRunner()
    const permReq = {
      accountId: permWorld.accountId,
      attemptId: validAttemptId('scoped_perm_reg1'),
      challenge: validChallenge('scoped_perm_reg1'),
      probeObjectToken: validProbeObjectToken('scoped_perm_reg1'),
      deviceMode: 'returning_device' as const,
    }
    await permRunner.captureBefore(permReq)
    permWorld.commitProtocolV2()
    const terr = permWorld.spaces[1].pages[0]
    permWorld.spaces[1] = {
      ...permWorld.spaces[1],
      pages: [
        {
          ...terr,
          seq: terr.seq + 1,
          pendingTransfer: {
            transferId: 'xfer-unexpected-1',
            fromOwnerId: terr.ownerId,
            targetMemberId: terr.members[1].memberId,
            createdAt: permWorld.now(),
            expiresAt: permWorld.now() + 60_000,
          },
          scoped: {
            ...terr.scoped!,
            members: [
              terr.scoped!.members[0],
              { ...terr.scoped!.members[1], scopes: ['tampered-scope'] },
            ],
            links: [
              {
                ...terr.scoped!.links[0],
                scopes: ['tampered-link-scope'],
              },
              terr.scoped!.links[1],
            ],
          },
        },
      ],
    }
    const permRes = await permRunner.verifyAfter(permReq)
    expect(permRes.verdict.verdict).toBe('fail')
    expect(permRes.verdict.reasons).toContain('changed_permission')

    const inviteAdvWorld = await buildSyntheticLegacyFixture(
      'local-invite-advance'
    )
    const inviteRunner = inviteAdvWorld.createRunner()
    const inviteReq = {
      accountId: inviteAdvWorld.accountId,
      attemptId: validAttemptId('local_inv_adv_1'),
      challenge: validChallenge('local_inv_adv_1'),
      probeObjectToken: validProbeObjectToken('local_inv_adv_1'),
      deviceMode: 'returning_device' as const,
    }
    await inviteRunner.captureBefore(inviteReq)
    inviteAdvWorld.commitProtocolV2()
    inviteAdvWorld.advanceClock(5_000)
    inviteAdvWorld.spaces[0] = {
      ...inviteAdvWorld.spaces[0],
      localPendingInvites: [
        {
          inviteId: 'local-pending-invite-1',
          revision: 'local-inv-2',
          updatedAt: inviteAdvWorld.now(),
          summary: { status: 'retrying' },
        },
      ],
    }
    const inviteRes = await inviteRunner.verifyAfter(inviteReq)
    expect(inviteRes.verdict.verdict).toBe('pending_reconcile')
    expect(inviteRes.verdict.reasons).toContain('concurrent_change_pending')
    expect(inviteRes.verdict.reasons).not.toContain('changed_permission')

    const dupAfterWorld = await buildSyntheticLegacyFixture(
      'dup-after-session-id'
    )
    let afterCalls = 0
    const dupAfterRunner = dupAfterWorld.createRunner({
      onLoadSession: (context, base) => {
        if (context.phase === 'after') {
          afterCalls += 1
          return { ...base, sessionId: 'fixed-after-retry-session' }
        }
        return base
      },
    })
    const dupReq = {
      accountId: dupAfterWorld.accountId,
      attemptId: validAttemptId('dup_after_sess_1'),
      challenge: validChallenge('dup_after_sess_1'),
      probeObjectToken: validProbeObjectToken('dup_after_sess_1'),
      deviceMode: 'returning_device' as const,
    }
    await dupAfterRunner.captureBefore(dupReq)
    dupAfterWorld.commitProtocolV2()
    const first = await dupAfterRunner.verifyAfter(dupReq)
    expect(first.verdict.verdict).toBe('pass')
    const second = await dupAfterRunner.verifyAfter(dupReq)
    expect(afterCalls).toBe(2)
    expect(second.verdict.verdict).toBe('incomplete')
    expect(second.verdict.freshSessionReloadVerified).toBe(false)
    expect(second.verdict.reasons).toContain('fresh_session_reload_unverified')
  })

  it('supports keyEpoch=0 with keyGeneration>=1, rejects keyGeneration=0, allows clean-device probe keystore reload and device_approval, and handles precommit reload retry without deadlock', async () => {
    const epoch0World = await buildSyntheticLegacyFixture('unrotated-epoch-0', {
      unrotatedEpochZero: true,
    })
    const epoch0Runner = epoch0World.createRunner()
    const epoch0Req = {
      accountId: epoch0World.accountId,
      attemptId: validAttemptId('unrotated_ep0_1'),
      challenge: validChallenge('unrotated_ep0_1'),
      probeObjectToken: validProbeObjectToken('unrotated_ep0_1'),
      deviceMode: 'returning_device' as const,
    }
    const ep0Before = await epoch0Runner.captureBefore(epoch0Req)
    expect(ep0Before.ready).toBe(true)
    epoch0World.commitProtocolV2()
    const ep0After = await epoch0Runner.verifyAfter(epoch0Req)
    expect(ep0After.verdict.verdict).toBe('pass')
    expect(ep0After.verdict.keyEpoch).toBe(0)
    expect(ep0After.verdict.keyGeneration).toBe(1)

    const gen0World = await buildSyntheticLegacyFixture('reject-gen-0')
    const gen0Req = {
      accountId: gen0World.accountId,
      attemptId: validAttemptId('reject_gen0_1'),
      challenge: validChallenge('reject_gen0_1'),
      probeObjectToken: validProbeObjectToken('reject_gen0_1'),
      deviceMode: 'returning_device' as const,
    }
    const gen0Runner = gen0World.createRunner({
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyGeneration: 0,
        floor: { ...base.floor, keyGeneration: 0 },
      }),
    })
    await expect(gen0Runner.captureBefore(gen0Req)).rejects.toThrow(
      ContinuityCheckpointError
    )

    const cleanProbeWorld = await buildSyntheticLegacyFixture(
      'clean-probe-keystore-and-device-approval'
    )
    const cleanProbeRunner = cleanProbeWorld.createRunner({
      includeRecoveryCredentials: {
        recoveryKey: false,
        passkey: false,
        deviceApproval: true,
      },
      onLoadSession: (context, base) => {
        if (context.phase === 'after') {
          return { ...base, keyProvenance: 'fresh_device_approval' }
        }
        if (context.phase === 'probe') {
          return { ...base, keyProvenance: 'device_keystore' }
        }
        return base
      },
    })
    const cleanProbeReq = {
      accountId: cleanProbeWorld.accountId,
      attemptId: validAttemptId('clean_dev_appr_1'),
      challenge: validChallenge('clean_dev_appr_1'),
      probeObjectToken: validProbeObjectToken('clean_dev_appr_1'),
      deviceMode: 'clean_device_restore' as const,
    }
    cleanProbeWorld.expectedAttachments.push(
      cleanProbeWorld.localUnsyncedPhotos[0].filename
    )
    expect((await cleanProbeRunner.captureBefore(cleanProbeReq)).ready).toBe(
      true
    )
    cleanProbeWorld.commitProtocolV2()
    cleanProbeWorld.localUnsyncedEdits = []
    cleanProbeWorld.localUnsyncedPhotos = []
    cleanProbeWorld.spaces[0] = {
      ...cleanProbeWorld.spaces[0],
      localPendingEdits: [],
      localPendingInvites: [],
    }
    cleanProbeWorld.buddies = {
      ...cleanProbeWorld.buddies,
      localUnsyncedEdits: [],
    }
    const cleanProbeRes = await cleanProbeRunner.verifyAfter(cleanProbeReq)
    expect(cleanProbeRes.verdict.verdict).toBe('pass')
    expect(cleanProbeRes.verdict.commitEligible).toBe(true)
    expect(cleanProbeRes.verdict.recovery.deviceApprovalVerified).toBe(true)
    expect(cleanProbeRes.verdict.recovery.cleanDeviceRecoveryMethod).toBe(
      'device_approval'
    )

    const preRetryWorld = await buildSyntheticLegacyFixture(
      'precommit-reload-no-deadlock'
    )
    const preRetryRunner = preRetryWorld.createRunner()
    const preRetryReq = {
      accountId: preRetryWorld.accountId,
      attemptId: validAttemptId('pre_retry_ok_1'),
      challenge: validChallenge('pre_retry_ok_1'),
      probeObjectToken: validProbeObjectToken('pre_retry_ok_1'),
      deviceMode: 'returning_device' as const,
    }
    preRetryWorld.loaderFlags.freshKeyReload = false
    await expect(preRetryRunner.captureBefore(preRetryReq)).rejects.toThrow(
      ContinuityCheckpointError
    )
    preRetryWorld.loaderFlags.freshKeyReload = true
    const preRetryOk = await preRetryRunner.captureBefore(preRetryReq)
    expect(preRetryOk.ready).toBe(true)
    expect(preRetryOk.beforeCommitted).toBe(true)
  })
})
