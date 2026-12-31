import { sha256 } from '@noble/hashes/sha2.js'
import {
  parseContinuityProbeDeleteRequest,
  parseContinuityProbeGetRequest,
  parseContinuityProbePutRequest,
} from '@shared/continuity/probe'
import { describe, expect, it, vi } from 'vitest'
import { concatBytes, toB64u } from '@/lib/bytes'
import {
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  sealBackup,
} from '@/lib/serverAccount/backupCrypto'
import {
  checkpointStorageKey,
  ContinuityCheckpointError,
  openCheckpoint,
  sealCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import { createHttpContinuityProbePort } from '@/lib/serverAccount/continuity/httpProbePort'
import { makeProbeHandle } from '@/lib/serverAccount/continuity/probe'
import {
  buildSyntheticLegacyFixture,
  type SyntheticContinuityWorld,
  validAttemptId,
  validChallenge,
  validProbeObjectToken,
} from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import {
  CONTINUITY_MIGRATION_VERSION,
  type ContinuityProbePort,
  type ExportedContinuityVerdict,
} from '@/lib/serverAccount/continuity/types'
import { AccountSessionError } from '@/lib/serverAccount/session'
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
    world.sessionState.sessionProtocolVersion = 1
    world.floor.protocolFloor = 1
    world.floor.committedProtocolFloor = 1
    await runner.captureBefore(reconcileRequest)
    world.commitProtocolV2()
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
    midAfterState.probeRecovery = {
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    }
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

    world.probeCallLog.length = 0
    const finalRes = await runner3.resume({
      ...request,
      authoritativePhase: 'postcommit',
    })
    expect(finalRes.phase).toBe('postcommit')
    if (finalRes.phase === 'postcommit') {
      expect(finalRes.after.verdict.verdict).toBe('incomplete')
      expect(finalRes.after.verdict.commitEligible).toBe(false)
      expect(finalRes.after.verdict.reasons).toEqual(['probe_incomplete'])
      expect(finalRes.after.verdict.probe).toEqual({
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
      })
      expect(finalRes.after.probeRecovery).toEqual({
        status: 'fresh_recovery_attempt_required',
        requiresFreshAttempt: true,
        cleanedAt: world.now(),
      })
      expect(finalRes.after.verdict.domains.backup.status).toBe('pass')
      expect(finalRes.after.verdict.domains.sync.status).toBe('pass')
      expect(finalRes.after.verdict.domains.photos.status).toBe('pass')
      expect(finalRes.after.verdict.domains.shared.status).toBe('pass')
      expect(finalRes.after.verdict.domains.recovery.status).toBe('pass')
    }
    expect(world.probeCallLog.map((entry) => entry.op)).toEqual([
      'delete',
      'get',
    ])
    expect(world.probePort.handles()).toEqual([])

    world.probeCallLog.length = 0
    const replayRes = await runner3.resume({
      ...request,
      authoritativePhase: 'postcommit',
    })
    expect(replayRes.phase).toBe('postcommit')
    if (replayRes.phase === 'postcommit') {
      expect(replayRes.after.verdict.verdict).toBe('incomplete')
      expect(replayRes.after.verdict.commitEligible).toBe(false)
      expect(replayRes.after.verdict.reasons).toEqual(['probe_incomplete'])
      expect(replayRes.after.probeRecovery.status).toBe(
        'fresh_recovery_attempt_required'
      )
      expect(replayRes.after.probeRecovery.requiresFreshAttempt).toBe(true)
    }
    expect(world.probeCallLog).toEqual([])

    const freshRecoveryReq = {
      ...request,
      attemptId: validAttemptId('retry_auth_fresh_2'),
      challenge: validChallenge('retry_auth_fresh_2'),
      probeObjectToken: validProbeObjectToken('retry_auth_fresh_2'),
    }
    world.sessionState.sessionProtocolVersion = 1
    world.floor.protocolFloor = 1
    world.floor.committedProtocolFloor = 1
    expect((await runner3.captureBefore(freshRecoveryReq)).ready).toBe(true)
    world.commitProtocolV2()
    const freshRecoveryRes = await runner3.resume({
      ...freshRecoveryReq,
      authoritativePhase: 'postcommit',
    })
    expect(freshRecoveryRes.phase).toBe('postcommit')
    if (freshRecoveryRes.phase === 'postcommit') {
      expect(freshRecoveryRes.after.verdict.verdict).toBe('pass')
      expect(freshRecoveryRes.after.verdict.commitEligible).toBe(true)
      expect(freshRecoveryRes.after.probeRecovery).toEqual({
        status: 'none',
        requiresFreshAttempt: false,
        cleanedAt: null,
      })
      expect(freshRecoveryRes.after.verdict.probe).toEqual({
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
    stateWithOrphan.probeRecovery = {
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    }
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
    expect(staleWorld.probeCallLog).toEqual([])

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

type SingleObjectProbeEntry =
  | {
      state: 'active'
      handle: string
      blob: Uint8Array
      sessionId: string | undefined
      objectGeneration: number
    }
  | {
      state: 'deleted'
      handle: string
      objectGeneration: number
    }

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function createSingleObjectProbePort() {
  let generationCounter = 0
  const byAttempt = new Map<string, SingleObjectProbeEntry>()
  const log: {
    op: 'put' | 'get' | 'delete'
    attemptId: string
    handle: string
    sessionId?: string
  }[] = []

  const attemptIdForHandle = (handle: string): string => {
    for (const [attemptId, entry] of byAttempt.entries()) {
      if (entry.handle === handle) return attemptId
    }
    return handle
  }

  const port: ContinuityProbePort = {
    put: async (handle, blob, metadata) => {
      log.push({
        op: 'put',
        attemptId: metadata.attemptId,
        handle,
        sessionId: metadata.sessionId,
      })
      const existing = byAttempt.get(metadata.attemptId)
      if (existing?.state === 'deleted') {
        throw new Error('probe_already_deleted')
      }
      if (existing?.state === 'active') {
        if (
          existing.handle === handle &&
          existing.sessionId === metadata.sessionId &&
          bytesEqual(existing.blob, blob)
        ) {
          return { objectGeneration: existing.objectGeneration }
        }
        throw new Error('probe_conflict')
      }
      generationCounter += 1
      byAttempt.set(metadata.attemptId, {
        state: 'active',
        handle,
        blob: new Uint8Array(blob),
        sessionId: metadata.sessionId,
        objectGeneration: generationCounter,
      })
      return { objectGeneration: generationCounter }
    },
    get: async (handle, context) => {
      const attemptId = context?.attemptId ?? attemptIdForHandle(handle)
      log.push({
        op: 'get',
        attemptId,
        handle,
        sessionId: context?.sessionId,
      })
      const existing = byAttempt.get(attemptId)
      if (
        !existing ||
        existing.state !== 'active' ||
        existing.handle !== handle
      )
        return null
      return {
        blob: new Uint8Array(existing.blob),
        objectGeneration: existing.objectGeneration,
      }
    },
    delete: async (handle, context) => {
      const attemptId = context?.attemptId ?? attemptIdForHandle(handle)
      log.push({
        op: 'delete',
        attemptId,
        handle,
        sessionId: context?.sessionId,
      })
      const existing = byAttempt.get(attemptId)
      if (!existing || existing.handle !== handle) return
      if (existing.state === 'active') {
        byAttempt.set(attemptId, {
          state: 'deleted',
          handle,
          objectGeneration: existing.objectGeneration,
        })
      }
    },
  }

  return {
    port,
    log,
    stateOf: (attemptId: string) => byAttempt.get(attemptId) ?? null,
    activeHandles: () =>
      [...byAttempt.values()]
        .filter((entry) => entry.state === 'active')
        .map((entry) => entry.handle),
  }
}

describe('orphan probe recovery against single-object tombstone storage', () => {
  it('keeps missing content visible when the retry cannot establish a fresh session', async () => {
    const world = await buildSyntheticLegacyFixture('refusal-after-loss')
    const store = createSingleObjectProbePort()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('refusal_loss'),
      challenge: validChallenge('refusal_loss'),
      probeObjectToken: validProbeObjectToken('refusal_loss'),
      deviceMode: 'returning_device' as const,
    }
    const runner = world.createRunner({ probePort: store.port })
    expect((await runner.captureBefore(request)).ready).toBe(true)
    world.commitProtocolV2()
    world.localUnsyncedEdits = []
    const first = await runner.verifyAfter(request)
    expect(first.verdict.reasons).toContain('missing_content')
    expect(first.verdict.probe.status).toBe('pass')
    store.log.length = 0
    world.adapterCallLog.length = 0
    const retry = world.createRunner({
      probePort: store.port,
      onLoadSession: (_ctx, base) => ({ ...base, freshSessionReload: false }),
    })
    const refused = await retry.verifyAfter(request)
    expect(refused.verdict.verdict).toBe('fail')
    expect(refused.verdict.reasons).toContain('missing_content')
    expect(refused.verdict.reasons).toContain('fresh_session_reload_unverified')
    expect(refused.verdict.domains).toEqual(first.verdict.domains)
    expect(store.log).toEqual([])
    expect(world.adapterCallLog).toEqual([])
  })

  it('replays completed evidence without a second PUT and checks the current inventory again', async () => {
    const world = await buildSyntheticLegacyFixture('completed-probe-replay')
    const store = createSingleObjectProbePort()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('completed_replay'),
      challenge: validChallenge('completed_replay'),
      probeObjectToken: validProbeObjectToken('completed_replay'),
      deviceMode: 'returning_device' as const,
    }
    const first = world.createRunner({ probePort: store.port })
    expect((await first.captureBefore(request)).ready).toBe(true)
    world.commitProtocolV2()
    const verified = await first.verifyAfter(request)
    expect(verified.verdict.verdict).toBe('pass')
    expect(store.stateOf(request.attemptId)?.state).toBe('deleted')
    store.log.length = 0
    world.adapterCallLog.length = 0
    const restarted = world.createRunner({ probePort: store.port })
    const replay = await restarted.verifyAfter(request)
    expect(store.log).toEqual([])
    expect(world.adapterCallLog.length).toBeGreaterThan(0)
    expect(replay.verdict.verdict).toBe('pass')
    expect(replay.verdict.probe).toEqual(verified.verdict.probe)
    const skipped = await restarted.verifyAfter(request, { runProbe: false })
    expect(skipped.verdict.verdict).toBe('incomplete')
    expect(skipped.verdict.commitEligible).toBe(false)
    world.localUnsyncedEdits = []
    const changed = await restarted.verifyAfter(request)
    expect(changed.verdict.reasons).toContain('missing_content')
    expect(changed.verdict.commitEligible).toBe(false)
    expect(store.log).toEqual([])

    const checkpointKey = Object.keys(world.checkpointStore.rawEntries())[0]
    const state = openCheckpoint(
      world.currentKey,
      world.checkpointStore.rawEntries()[checkpointKey],
      { ...request, migrationVersion: CONTINUITY_MIGRATION_VERSION }
    )
    state.probeBinding!.keyGeneration++
    await world.checkpointStore.write(
      checkpointKey,
      sealCheckpoint(world.currentKey, state, world.randomBytes(24))
    )
    const drift = await restarted.verifyAfter(request)
    expect(drift.verdict.reasons).toContain('checkpoint_binding_mismatch')
    expect(drift.verdict.commitEligible).toBe(false)
    expect(store.log).toEqual([])
  })

  it('conservatively requires a fresh recovery attempt after crash before delete (both ambiguous lost PUT and active orphan) and never retries PUT across repeated crashes', async () => {
    const lostPutWorld = await buildSyntheticLegacyFixture(
      'orphan-ambiguous-lost-put'
    )
    const lostPutStore = createSingleObjectProbePort()
    const lostPutReq = {
      accountId: lostPutWorld.accountId,
      attemptId: validAttemptId('ambiguous_put_1'),
      challenge: validChallenge('ambiguous_put_1'),
      probeObjectToken: validProbeObjectToken('ambiguous_put_1'),
      deviceMode: 'returning_device' as const,
    }
    const lostPutRunner = lostPutWorld.createRunner({
      probePort: lostPutStore.port,
    })
    expect((await lostPutRunner.captureBefore(lostPutReq)).ready).toBe(true)
    lostPutWorld.commitProtocolV2()

    const ckptKey = Object.keys(lostPutWorld.checkpointStore.rawEntries())[0]
    const lostPutHandle = makeProbeHandle(
      lostPutReq.attemptId,
      lostPutReq.probeObjectToken
    )
    const lostPutState = openCheckpoint(
      lostPutWorld.currentKey,
      lostPutWorld.checkpointStore.rawEntries()[ckptKey],
      {
        accountId: lostPutReq.accountId,
        attemptId: lostPutReq.attemptId,
        challenge: lostPutReq.challenge,
        probeObjectToken: lostPutReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    lostPutState.pendingProbeHandle = lostPutHandle
    lostPutState.probeRecovery = {
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    }
    lostPutState.stage = 'probe'
    await lostPutWorld.checkpointStore.write(
      ckptKey,
      sealCheckpoint(
        lostPutWorld.currentKey,
        lostPutState,
        lostPutWorld.randomBytes(24)
      )
    )

    expect(lostPutStore.stateOf(lostPutReq.attemptId)).toBeNull()
    lostPutStore.log.length = 0
    const lostPutResume = await lostPutRunner.resume({
      ...lostPutReq,
      authoritativePhase: 'postcommit',
    })
    expect(lostPutResume.phase).toBe('postcommit')
    if (lostPutResume.phase === 'postcommit') {
      expect(lostPutResume.after.verdict.verdict).toBe('incomplete')
      expect(lostPutResume.after.verdict.commitEligible).toBe(false)
      expect(lostPutResume.after.verdict.reasons).toEqual(['probe_incomplete'])
      expect(lostPutResume.after.verdict.probe).toEqual({
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
      })
      expect(lostPutResume.after.probeRecovery).toEqual({
        status: 'fresh_recovery_attempt_required',
        requiresFreshAttempt: true,
        cleanedAt: lostPutWorld.now(),
      })
      expect(lostPutResume.after.verdict.domains.sync.matchedCount).toBe(6)
      expect(
        lostPutResume.after.localComparison.items.some(
          (item) =>
            item.itemId === 'sync:local-unsynced:unsynced-visit-draft-1' &&
            item.outcome === 'matched'
        )
      ).toBe(true)
    }
    expect(lostPutStore.log.map((entry) => entry.op)).toEqual(['delete', 'get'])

    const mutatedChallengeReplay = await lostPutRunner.verifyAfter({
      ...lostPutReq,
      challenge: validChallenge('spoofed_recovery_chal'),
    })
    expect(mutatedChallengeReplay.verdict.verdict).toBe('fail')
    expect(mutatedChallengeReplay.verdict.reasons).toContain(
      'checkpoint_binding_mismatch'
    )

    lostPutStore.log.length = 0
    const lostPutReplay = await lostPutRunner.verifyAfter(lostPutReq)
    expect(lostPutReplay.verdict.verdict).toBe('incomplete')
    expect(lostPutReplay.verdict.commitEligible).toBe(false)
    expect(lostPutReplay.verdict.reasons).toEqual(['probe_incomplete'])
    expect(lostPutReplay.probeRecovery.requiresFreshAttempt).toBe(true)
    expect(lostPutStore.log).toEqual([])

    const activeWorld = await buildSyntheticLegacyFixture(
      'orphan-active-before-delete'
    )
    const activeStore = createSingleObjectProbePort()
    const activeReq = {
      accountId: activeWorld.accountId,
      attemptId: validAttemptId('active_orphan_1'),
      challenge: validChallenge('active_orphan_1'),
      probeObjectToken: validProbeObjectToken('active_orphan_1'),
      deviceMode: 'returning_device' as const,
    }
    const baseRunner = activeWorld.createRunner({ probePort: activeStore.port })
    expect((await baseRunner.captureBefore(activeReq)).ready).toBe(true)
    activeWorld.commitProtocolV2()

    const crashBeforeDeletePort: ContinuityProbePort = {
      put: async (handle, blob, metadata) => {
        const res = await activeStore.port.put(handle, blob, metadata)
        return res
      },
      get: async () => {
        throw new Error('simulated process crash before delete')
      },
      delete: async () => {
        throw new Error('simulated process crash during delete')
      },
    }
    const crashingRunner = activeWorld.createRunner({
      probePort: crashBeforeDeletePort,
    })
    const crashedRun = await crashingRunner.verifyAfter(activeReq)
    expect(crashedRun.verdict.verdict).toBe('fail')
    expect(crashedRun.verdict.reasons).toContain('probe_cleanup_failed')
    expect(crashedRun.verdict.reasons).toContain('probe_failed')
    expect(crashedRun.probeRecovery).toEqual({
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    })
    expect(activeStore.stateOf(activeReq.attemptId)?.state).toBe('active')

    const activeKey = Object.keys(activeWorld.checkpointStore.rawEntries())[0]
    const midCrashState = openCheckpoint(
      activeWorld.currentKey,
      activeWorld.checkpointStore.rawEntries()[activeKey],
      {
        accountId: activeReq.accountId,
        attemptId: activeReq.attemptId,
        challenge: activeReq.challenge,
        probeObjectToken: activeReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    midCrashState.after.shared.status = 'failed'
    midCrashState.after.shared.items = []
    midCrashState.probeOutcome = null
    await activeWorld.checkpointStore.write(
      activeKey,
      sealCheckpoint(
        activeWorld.currentKey,
        midCrashState,
        activeWorld.randomBytes(24)
      )
    )

    activeStore.log.length = 0
    const crashDuringAfterRunner = activeWorld.createRunner({
      probePort: activeStore.port,
      failOn: { phase: 'after', domain: 'shared', once: true },
    })
    await expect(
      crashDuringAfterRunner.resume({
        ...activeReq,
        authoritativePhase: 'postcommit',
      })
    ).rejects.toThrow('Simulated interruption during after:shared')
    expect(activeStore.log.map((entry) => entry.op)).toEqual(['delete', 'get'])
    expect(activeStore.stateOf(activeReq.attemptId)?.state).toBe('deleted')

    const persistedAfterCleanup = openCheckpoint(
      activeWorld.currentKey,
      activeWorld.checkpointStore.rawEntries()[activeKey],
      {
        accountId: activeReq.accountId,
        attemptId: activeReq.attemptId,
        challenge: activeReq.challenge,
        probeObjectToken: activeReq.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    expect(persistedAfterCleanup.pendingProbeHandle).toBeNull()
    expect(persistedAfterCleanup.probeRecovery).toEqual({
      status: 'fresh_recovery_attempt_required',
      requiresFreshAttempt: true,
      cleanedAt: activeWorld.now(),
    })

    activeStore.log.length = 0
    const resumedAfterSecondCrash = await baseRunner.resume({
      ...activeReq,
      authoritativePhase: 'postcommit',
    })
    expect(resumedAfterSecondCrash.phase).toBe('postcommit')
    if (resumedAfterSecondCrash.phase === 'postcommit') {
      expect(resumedAfterSecondCrash.after.verdict.verdict).toBe('incomplete')
      expect(resumedAfterSecondCrash.after.verdict.commitEligible).toBe(false)
      expect(resumedAfterSecondCrash.after.verdict.reasons).toEqual([
        'probe_incomplete',
      ])
      expect(
        resumedAfterSecondCrash.after.probeRecovery.requiresFreshAttempt
      ).toBe(true)
    }
    expect(activeStore.log).toEqual([])

    const freshReq = {
      ...activeReq,
      attemptId: validAttemptId('fresh_recovery_2'),
      challenge: validChallenge('fresh_recovery_2'),
      probeObjectToken: validProbeObjectToken('fresh_recovery_2'),
    }
    activeWorld.sessionState.sessionProtocolVersion = 1
    activeWorld.floor.protocolFloor = 1
    activeWorld.floor.committedProtocolFloor = 1
    expect((await baseRunner.captureBefore(freshReq)).ready).toBe(true)
    activeWorld.commitProtocolV2()
    activeStore.log.length = 0
    const freshRes = await baseRunner.verifyAfter(freshReq)
    expect(freshRes.verdict.verdict).toBe('pass')
    expect(freshRes.verdict.commitEligible).toBe(true)
    expect(freshRes.probeRecovery).toEqual({
      status: 'none',
      requiresFreshAttempt: false,
      cleanedAt: null,
    })
    expect(activeStore.log.map((entry) => entry.op)).toEqual([
      'put',
      'get',
      'delete',
      'get',
    ])
    expect(activeStore.activeHandles()).toEqual([])
  })

  it('handles crash after delete (before and after onProbeCleaned checkpoint persist) without PUT resurrection or false success', async () => {
    const worldBeforeSave = await buildSyntheticLegacyFixture(
      'crash-after-delete-before-save'
    )
    const storeBeforeSave = createSingleObjectProbePort()
    const req1 = {
      accountId: worldBeforeSave.accountId,
      attemptId: validAttemptId('crash_post_del_1'),
      challenge: validChallenge('crash_post_del_1'),
      probeObjectToken: validProbeObjectToken('crash_post_del_1'),
      deviceMode: 'returning_device' as const,
    }
    const runner1 = worldBeforeSave.createRunner({
      probePort: storeBeforeSave.port,
    })
    expect((await runner1.captureBefore(req1)).ready).toBe(true)
    worldBeforeSave.commitProtocolV2()

    const handle1 = makeProbeHandle(req1.attemptId, req1.probeObjectToken)
    await storeBeforeSave.port.put(handle1, new Uint8Array([1, 2, 3]), {
      attemptId: req1.attemptId,
      challenge: req1.challenge,
      probeObjectToken: req1.probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
      sessionId: 'prior-write-sess',
    })
    await storeBeforeSave.port.delete(handle1, {
      sessionId: 'prior-write-sess',
      attemptId: req1.attemptId,
      challenge: req1.challenge,
      probeObjectToken: req1.probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION,
    })
    expect(storeBeforeSave.stateOf(req1.attemptId)?.state).toBe('deleted')

    const key1 = Object.keys(worldBeforeSave.checkpointStore.rawEntries())[0]
    const state1 = openCheckpoint(
      worldBeforeSave.currentKey,
      worldBeforeSave.checkpointStore.rawEntries()[key1],
      {
        accountId: req1.accountId,
        attemptId: req1.attemptId,
        challenge: req1.challenge,
        probeObjectToken: req1.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    state1.pendingProbeHandle = handle1
    state1.probeRecovery = {
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    }
    state1.stage = 'probe'
    await worldBeforeSave.checkpointStore.write(
      key1,
      sealCheckpoint(
        worldBeforeSave.currentKey,
        state1,
        worldBeforeSave.randomBytes(24)
      )
    )

    storeBeforeSave.log.length = 0
    const res1 = await runner1.resume({
      ...req1,
      authoritativePhase: 'postcommit',
    })
    expect(res1.phase).toBe('postcommit')
    if (res1.phase === 'postcommit') {
      expect(res1.after.verdict.verdict).toBe('incomplete')
      expect(res1.after.verdict.commitEligible).toBe(false)
      expect(res1.after.verdict.reasons).toEqual(['probe_incomplete'])
      expect(res1.after.verdict.probe).toEqual({
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: null,
        checksumMatched: false,
        cleanupConfirmed: true,
      })
      expect(res1.after.probeRecovery).toEqual({
        status: 'fresh_recovery_attempt_required',
        requiresFreshAttempt: true,
        cleanedAt: worldBeforeSave.now(),
      })
    }
    expect(storeBeforeSave.log.map((entry) => entry.op)).toEqual([
      'delete',
      'get',
    ])

    const worldAfterSave = await buildSyntheticLegacyFixture(
      'crash-after-delete-after-save'
    )
    const storeAfterSave = createSingleObjectProbePort()
    const req2 = {
      accountId: worldAfterSave.accountId,
      attemptId: validAttemptId('crash_post_del_2'),
      challenge: validChallenge('crash_post_del_2'),
      probeObjectToken: validProbeObjectToken('crash_post_del_2'),
      deviceMode: 'returning_device' as const,
    }
    let failOnFinalSave = false
    let pendingSeen = false
    let crashInjected = false
    const originalWrite = worldAfterSave.checkpointStore.write
    const req2Key = checkpointStorageKey(req2.accountId, req2.attemptId)
    worldAfterSave.checkpointStore.write = async (k, v) => {
      if (k === req2Key && failOnFinalSave) {
        failOnFinalSave = false
        crashInjected = true
        throw new Error('simulated crash after onProbeCleaned save')
      }
      await originalWrite(k, v)
      if (crashInjected || k !== req2Key) return
      const decoded = openCheckpoint(worldAfterSave.currentKey, v, {
        accountId: req2.accountId,
        attemptId: req2.attemptId,
        challenge: req2.challenge,
        probeObjectToken: req2.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      })
      if (decoded.pendingProbeHandle !== null) {
        pendingSeen = true
      } else if (
        pendingSeen &&
        decoded.probeRecovery.status === 'fresh_recovery_attempt_required'
      ) {
        pendingSeen = false
        failOnFinalSave = true
      }
    }

    const runner2 = worldAfterSave.createRunner({
      probePort: storeAfterSave.port,
    })
    expect((await runner2.captureBefore(req2)).ready).toBe(true)
    worldAfterSave.commitProtocolV2()
    await expect(runner2.verifyAfter(req2)).rejects.toThrow(
      'simulated crash after onProbeCleaned save'
    )
    expect(storeAfterSave.stateOf(req2.attemptId)?.state).toBe('deleted')

    storeAfterSave.log.length = 0
    const res2 = await runner2.resume({
      ...req2,
      authoritativePhase: 'postcommit',
    })
    expect(res2.phase).toBe('postcommit')
    if (res2.phase === 'postcommit') {
      expect(res2.after.verdict.verdict).toBe('incomplete')
      expect(res2.after.verdict.commitEligible).toBe(false)
      expect(res2.after.verdict.reasons).toEqual(['probe_incomplete'])
      expect(res2.after.verdict.probe).toEqual({
        status: 'incomplete',
        cleanup: 'cleaned',
        objectGeneration: 1,
        checksumMatched: true,
        cleanupConfirmed: true,
      })
      expect(res2.after.probeRecovery.status).toBe(
        'fresh_recovery_attempt_required'
      )
      expect(res2.after.probeRecovery.requiresFreshAttempt).toBe(true)
    }
    expect(storeAfterSave.log).toEqual([])
  })

  it('keeps failed cleanup pending and resumable, preserves earlier probe/domain/downgrade incident failures, and blocks replay PUT after cleanup succeeds', async () => {
    const world = await buildSyntheticLegacyFixture(
      'failed-cleanup-preserves-incidents'
    )
    const store = createSingleObjectProbePort()
    const req = {
      accountId: world.accountId,
      attemptId: validAttemptId('incident_cleanup_1'),
      challenge: validChallenge('incident_cleanup_1'),
      probeObjectToken: validProbeObjectToken('incident_cleanup_1'),
      deviceMode: 'returning_device' as const,
    }

    let failDelete = true
    let corruptProbeRead = true
    const flakyPort: ContinuityProbePort = {
      put: store.port.put,
      get: async (handle, context) => {
        const record = await store.port.get(handle, context)
        if (!record) return null
        if (corruptProbeRead) {
          const tampered = new Uint8Array(record.blob)
          tampered[tampered.length - 1] ^= 0xff
          return { ...record, blob: tampered }
        }
        return record
      },
      delete: async (handle, context) => {
        if (failDelete) {
          throw new Error('transient cleanup outage')
        }
        return store.port.delete(handle, context)
      },
    }

    const runner = world.createRunner({ probePort: flakyPort })
    expect((await runner.captureBefore(req)).ready).toBe(true)
    world.commitProtocolV2()

    const [corruptSlotId, corruptEntry] = [...world.backupSlots.entries()][1]
    const badBackup = new Uint8Array(corruptEntry.blob)
    badBackup[badBackup.length - 1] ^= 0xff
    world.backupSlots.set(corruptSlotId, { ...corruptEntry, blob: badBackup })

    const run1 = await runner.verifyAfter(req)
    expect(run1.verdict.verdict).toBe('fail')
    expect(run1.verdict.commitEligible).toBe(false)
    expect(run1.verdict.reasons).toContain('newly_unreadable')
    expect(run1.verdict.reasons).toContain('probe_failed')
    expect(run1.verdict.reasons).toContain('probe_cleanup_failed')
    expect(run1.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleanup_failed',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: false,
    })
    expect(run1.probeRecovery).toEqual({
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    })
    expect(run1.stage).toBe('probe')
    expect(store.activeHandles()).toHaveLength(1)

    store.log.length = 0
    const run2 = await runner.verifyAfter(req)
    expect(run2.verdict.verdict).toBe('fail')
    expect(run2.verdict.reasons).toContain('newly_unreadable')
    expect(run2.verdict.reasons).toContain('probe_failed')
    expect(run2.verdict.reasons).toContain('probe_cleanup_failed')
    expect(run2.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleanup_failed',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: false,
    })
    expect(run2.probeRecovery.status).toBe('cleanup_pending')
    expect(store.log.some((entry) => entry.op === 'put')).toBe(false)
    expect(store.activeHandles()).toHaveLength(1)

    failDelete = false
    corruptProbeRead = false
    store.log.length = 0
    const run3 = await runner.verifyAfter(req)
    expect(run3.verdict.verdict).toBe('fail')
    expect(run3.verdict.commitEligible).toBe(false)
    expect(run3.verdict.reasons).toContain('newly_unreadable')
    expect(run3.verdict.reasons).toContain('probe_failed')
    expect(run3.verdict.reasons).not.toContain('probe_cleanup_failed')
    expect(run3.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
    })
    expect(run3.probeRecovery).toEqual({
      status: 'fresh_recovery_attempt_required',
      requiresFreshAttempt: true,
      cleanedAt: world.now(),
    })
    expect(
      run3.localComparison.items.some(
        (item) =>
          item.itemId === 'sync:local-unsynced:unsynced-visit-draft-1' &&
          item.outcome === 'matched'
      )
    ).toBe(true)
    expect(store.log.map((entry) => entry.op)).toEqual(['delete', 'get'])
    expect(store.activeHandles()).toEqual([])

    store.log.length = 0
    const run4 = await runner.verifyAfter(req)
    expect(run4.verdict.verdict).toBe('fail')
    expect(run4.verdict.commitEligible).toBe(false)
    expect(run4.verdict.reasons).toContain('newly_unreadable')
    expect(run4.verdict.reasons).toContain('probe_failed')
    expect(run4.probeRecovery.requiresFreshAttempt).toBe(true)
    expect(store.log).toEqual([])

    const cleanupOnlyWorld = await buildSyntheticLegacyFixture(
      'cleanup-only-retry-no-false-pass'
    )
    const cleanupOnlyStore = createSingleObjectProbePort()
    const cleanupOnlyReq = {
      accountId: cleanupOnlyWorld.accountId,
      attemptId: validAttemptId('cleanup_only_1'),
      challenge: validChallenge('cleanup_only_1'),
      probeObjectToken: validProbeObjectToken('cleanup_only_1'),
      deviceMode: 'returning_device' as const,
    }
    let failCleanupOnly = true
    const cleanupOnlyRunner = cleanupOnlyWorld.createRunner({
      probePort: {
        put: cleanupOnlyStore.port.put,
        get: cleanupOnlyStore.port.get,
        delete: async (handle, context) => {
          if (failCleanupOnly) throw new Error('network drop on delete')
          return cleanupOnlyStore.port.delete(handle, context)
        },
      },
    })
    expect((await cleanupOnlyRunner.captureBefore(cleanupOnlyReq)).ready).toBe(
      true
    )
    cleanupOnlyWorld.commitProtocolV2()

    const firstCleanupFail = await cleanupOnlyRunner.verifyAfter(cleanupOnlyReq)
    expect(firstCleanupFail.verdict.verdict).toBe('fail')
    expect(firstCleanupFail.verdict.reasons).toEqual(['probe_cleanup_failed'])
    expect(firstCleanupFail.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleanup_failed',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: false,
    })
    expect(firstCleanupFail.probeRecovery.status).toBe('cleanup_pending')

    failCleanupOnly = false
    cleanupOnlyStore.log.length = 0
    const afterCleanupOk = await cleanupOnlyRunner.verifyAfter(cleanupOnlyReq)
    expect(afterCleanupOk.verdict.verdict).toBe('incomplete')
    expect(afterCleanupOk.verdict.commitEligible).toBe(false)
    expect(afterCleanupOk.verdict.reasons).toEqual(['probe_incomplete'])
    expect(afterCleanupOk.verdict.probe).toEqual({
      status: 'incomplete',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: true,
    })
    expect(afterCleanupOk.probeRecovery.status).toBe(
      'fresh_recovery_attempt_required'
    )
    expect(cleanupOnlyStore.log.map((entry) => entry.op)).toEqual([
      'delete',
      'get',
    ])

    const downgradeWorld = await buildSyntheticLegacyFixture(
      'downgrade-probe-and-cleanup-retry'
    )
    const downgradeStore = createSingleObjectProbePort()
    const downgradeReq = {
      accountId: downgradeWorld.accountId,
      attemptId: validAttemptId('downgrade_clean1'),
      challenge: validChallenge('downgrade_clean1'),
      probeObjectToken: validProbeObjectToken('downgrade_clean1'),
      deviceMode: 'returning_device' as const,
    }
    let failDowngradeDelete = true
    const downgradePort: ContinuityProbePort = {
      put: downgradeStore.port.put,
      get: downgradeStore.port.get,
      delete: async (handle, context) => {
        if (failDowngradeDelete) throw new Error('delete failed during v1')
        return downgradeStore.port.delete(handle, context)
      },
    }
    const downgradeRunner1 = downgradeWorld.createRunner({
      probePort: downgradePort,
      onLoadSession: (ctx, base) =>
        ctx.phase === 'probe'
          ? {
              ...base,
              sessionProtocolVersion: 1,
              floor: {
                ...base.floor,
                protocolFloor: 1,
                committedProtocolFloor: 1,
              },
            }
          : base,
    })
    expect((await downgradeRunner1.captureBefore(downgradeReq)).ready).toBe(
      true
    )
    downgradeWorld.commitProtocolV2()
    const downgradeRun1 = await downgradeRunner1.verifyAfter(downgradeReq)
    expect(downgradeRun1.verdict.verdict).toBe('fail')
    expect(downgradeRun1.verdict.reasons).toContain(
      'postcommit_protocol_not_v2'
    )
    expect(downgradeRun1.verdict.reasons).toContain('probe_cleanup_failed')
    expect(downgradeRun1.probeRecovery.status).toBe('cleanup_pending')

    failDowngradeDelete = false
    downgradeWorld.adapterCallLog.length = 0
    downgradeStore.log.length = 0
    const downgradeRunner2 = downgradeWorld.createRunner({
      probePort: downgradePort,
    })
    const downgradeRun2 = await downgradeRunner2.verifyAfter(downgradeReq)
    expect(downgradeRun2.verdict.verdict).toBe('fail')
    expect(downgradeRun2.verdict.commitEligible).toBe(false)
    expect(downgradeRun2.verdict.reasons).toContain(
      'postcommit_protocol_not_v2'
    )
    expect(downgradeRun2.verdict.reasons).toContain(
      'postcommit_floor_not_committed'
    )
    expect(downgradeRun2.verdict.reasons).toContain('probe_failed')
    expect(downgradeRun2.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
    })
    expect(downgradeRun2.probeRecovery.requiresFreshAttempt).toBe(true)
    expect(downgradeWorld.adapterCallLog).toEqual([])
    expect(downgradeStore.log.map((entry) => entry.op)).toEqual([
      'delete',
      'get',
    ])
  })

  it('permits orphan cleanup on a new healthy v2 session after historical reloadAudit failures while blocking invalid current sessions and retaining prior evidence', async () => {
    const cleanWorld = await buildSyntheticLegacyFixture(
      'historical-reload-audit-cleanup'
    )
    const store = createSingleObjectProbePort()
    const req = {
      accountId: cleanWorld.accountId,
      attemptId: validAttemptId('hist_audit_clean1'),
      challenge: validChallenge('hist_audit_clean1'),
      probeObjectToken: validProbeObjectToken('hist_audit_clean1'),
      deviceMode: 'clean_device_restore' as const,
    }

    let failDelete = true
    const port: ContinuityProbePort = {
      put: store.port.put,
      get: store.port.get,
      delete: async (handle, context) => {
        if (failDelete) throw new Error('delete outage during probe')
        return store.port.delete(handle, context)
      },
    }

    const runner1 = cleanWorld.createRunner({
      probePort: port,
      onLoadSession: (ctx, base) =>
        ctx.phase === 'probe'
          ? {
              ...base,
              keyProvenance: 'cached',
              usedCachedKey: true,
              freshSessionReload: false,
              freshKeyReload: false,
              plaintextCacheBypassed: false,
              sessionAccepted: false,
            }
          : base,
    })
    expect((await runner1.captureBefore(req)).ready).toBe(true)
    cleanWorld.commitProtocolV2({
      keyProvenance: 'fresh_recovery_key',
      usedCachedKey: false,
    })
    cleanWorld.localUnsyncedEdits = []
    cleanWorld.localUnsyncedPhotos = []
    cleanWorld.spaces[0] = {
      ...cleanWorld.spaces[0],
      localPendingEdits: [],
      localPendingInvites: [],
    }
    cleanWorld.buddies = { ...cleanWorld.buddies, localUnsyncedEdits: [] }

    const [corruptSlotId, corruptEntry] = [
      ...cleanWorld.backupSlots.entries(),
    ][1]
    const corrupted = new Uint8Array(corruptEntry.blob)
    corrupted[corrupted.length - 1] ^= 0xff
    cleanWorld.backupSlots.set(corruptSlotId, {
      ...corruptEntry,
      blob: corrupted,
    })

    const run1 = await runner1.verifyAfter(req)
    expect(run1.verdict.verdict).toBe('fail')
    expect(run1.verdict.reasons).toContain('newly_unreadable')
    expect(run1.verdict.reasons).toContain('cached_key_detected')
    expect(run1.verdict.reasons).toContain('plaintext_cache_detected')
    expect(run1.verdict.reasons).toContain('clean_device_recovery_unverified')
    expect(run1.verdict.reasons).toContain('probe_cleanup_failed')
    expect(run1.probeRecovery.status).toBe('cleanup_pending')
    expect(store.activeHandles()).toHaveLength(1)

    failDelete = false
    store.log.length = 0
    const badCurrentRunner = cleanWorld.createRunner({
      probePort: port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        keyProvenance: 'device_keystore',
      }),
    })
    const blockedRes = await badCurrentRunner.verifyAfter(req)
    expect(blockedRes.verdict.verdict).toBe('fail')
    expect(blockedRes.probeRecovery.status).toBe('cleanup_pending')
    expect(blockedRes.verdict.reasons).toContain('newly_unreadable')
    const downgraded = cleanWorld.createRunner({
      probePort: port,
      onLoadSession: (_ctx, base) => ({
        ...base,
        sessionProtocolVersion: 1,
        floor: {
          ...base.floor,
          protocolFloor: 1,
          committedProtocolFloor: 1,
          serverMode: 'old_only',
        },
      }),
    })
    const refused = await downgraded.verifyAfter(req)
    expect(refused.verdict.reasons).toContain('newly_unreadable')
    expect(refused.verdict.postcommitProtocolVerified).toBe(false)
    expect(refused.verdict.postcommitFloorCommitted).toBe(false)
    expect(refused.verdict.serverFloorCompatible).toBe(false)
    expect(refused.probeRecovery.status).toBe('cleanup_pending')
    expect(store.log).toEqual([])
    expect(store.activeHandles()).toHaveLength(1)

    store.log.length = 0
    cleanWorld.adapterCallLog.length = 0
    const healthyRunner = cleanWorld.createRunner({ probePort: port })
    const cleanedRes = await healthyRunner.verifyAfter(req)
    expect(cleanedRes.verdict.verdict).toBe('fail')
    expect(cleanedRes.verdict.commitEligible).toBe(false)
    expect(cleanedRes.verdict.reasons).toContain('newly_unreadable')
    expect(cleanedRes.verdict.reasons).toContain('postcommit_protocol_not_v2')
    expect(cleanedRes.verdict.reasons).toContain(
      'postcommit_floor_not_committed'
    )
    expect(cleanedRes.verdict.reasons).toContain('old_only_server_forbidden')
    expect(cleanedRes.verdict.reasons).toContain('cached_key_detected')
    expect(cleanedRes.verdict.reasons).toContain('plaintext_cache_detected')
    expect(cleanedRes.verdict.reasons).toContain(
      'fresh_session_reload_unverified'
    )
    expect(cleanedRes.verdict.reasons).toContain('fresh_key_reload_unverified')
    expect(cleanedRes.verdict.reasons).toContain(
      'postcommit_session_unaccepted'
    )
    expect(cleanedRes.verdict.reasons).toContain(
      'clean_device_recovery_unverified'
    )
    expect(cleanedRes.verdict.reasons).toContain('probe_failed')
    expect(cleanedRes.verdict.probe).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
    })
    expect(cleanedRes.probeRecovery.status).toBe(
      'fresh_recovery_attempt_required'
    )
    expect(cleanedRes.localComparison.domains.backup.newlyUnreadableCount).toBe(
      1
    )
    expect(cleanWorld.adapterCallLog).toEqual([])
    expect(store.log.map((entry) => entry.op)).toEqual(['delete', 'get'])
    expect(store.activeHandles()).toEqual([])
  })

  it('integrates runner with real HttpContinuityProbePort against SQLite D1-equivalent tombstone probe storage across transient delete, absence failure, and 426 upgrade pause', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(':memory:')
    db.exec(`
      CREATE TABLE continuity_probes (
        object_generation INTEGER PRIMARY KEY AUTOINCREMENT,
        attempt_id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        key_epoch INTEGER NOT NULL,
        committed_generation INTEGER NOT NULL,
        state TEXT NOT NULL,
        blob_b64 TEXT,
        write_session_id TEXT NOT NULL,
        delete_session_id TEXT,
        challenge TEXT NOT NULL,
        probe_object_token TEXT NOT NULL
      );
    `)
    try {
      const world = await buildSyntheticLegacyFixture(
        'runner-real-http-d1-sqlite'
      )
      const sessionTokens = new Map<string, string>()
      const tokenToSession = new Map<string, string>()
      let paused = false
      let upgradeCalls = 0
      let httpCalls = 0
      let fault: null | {
        op: 'put' | 'get' | 'delete'
        status: 426 | 503
        once?: boolean
      } = null
      let corruptGetOnce = false

      const makeSessionId = (n: number) => {
        const bytes = new Uint8Array(16)
        bytes[0] = 0x51
        bytes[1] = n & 0xff
        bytes[2] = (n >> 8) & 0xff
        bytes.fill(0x3a, 3)
        return toB64u(bytes)
      }

      const fetchImpl: typeof fetch = async (input, init) => {
        httpCalls += 1
        const url = String(input)
        const op = url.endsWith('/put')
          ? 'put'
          : url.endsWith('/get')
            ? 'get'
            : 'delete'
        if (fault && fault.op === op) {
          const status = fault.status
          if (fault.once) fault = null
          return new Response(
            JSON.stringify({
              ok: false,
              error: status === 426 ? 'upgrade_required' : 'unavailable',
            }),
            { status, headers: { 'content-type': 'application/json' } }
          )
        }
        const auth = new Headers(init?.headers).get('authorization') ?? ''
        const sessionId = tokenToSession.get(auth)
        if (!sessionId) {
          return new Response(
            JSON.stringify({ ok: false, error: 'unauthorized' }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          )
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >
        if (op === 'put') {
          const parsed = parseContinuityProbePutRequest(body)
          if (!parsed.ok) {
            return new Response(
              JSON.stringify({ ok: false, error: 'bad_request' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          }
          const existing = db
            .prepare(
              'SELECT object_generation, state, blob_b64, write_session_id FROM continuity_probes WHERE attempt_id = ?'
            )
            .get(parsed.request.attemptId) as
            | {
                object_generation: number
                state: string
                blob_b64: string | null
                write_session_id: string
              }
            | undefined
          if (existing) {
            if (existing.state === 'deleted') {
              return new Response(
                JSON.stringify({ ok: false, error: 'probe_already_deleted' }),
                { status: 409, headers: { 'content-type': 'application/json' } }
              )
            }
            if (
              existing.write_session_id === sessionId &&
              existing.blob_b64 === parsed.request.blob
            ) {
              return new Response(
                JSON.stringify({
                  ok: true,
                  objectGeneration: existing.object_generation,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              )
            }
            return new Response(
              JSON.stringify({ ok: false, error: 'probe_conflict' }),
              { status: 409, headers: { 'content-type': 'application/json' } }
            )
          }
          const insert = db
            .prepare(
              `INSERT INTO continuity_probes
                (attempt_id, account_id, key_epoch, committed_generation, state, blob_b64, write_session_id, challenge, probe_object_token)
               VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`
            )
            .run(
              parsed.request.attemptId,
              world.accountId,
              world.keyEpoch,
              world.keyGeneration,
              parsed.request.blob,
              sessionId,
              parsed.request.challenge,
              parsed.request.probeObjectToken
            )
          return new Response(
            JSON.stringify({
              ok: true,
              objectGeneration: Number(insert.lastInsertRowid),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (op === 'get') {
          const parsed = parseContinuityProbeGetRequest(body)
          if (!parsed.ok) {
            return new Response(
              JSON.stringify({ ok: false, error: 'bad_request' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          }
          const row = db
            .prepare(
              'SELECT object_generation, state, blob_b64, write_session_id, delete_session_id FROM continuity_probes WHERE attempt_id = ? AND challenge = ? AND probe_object_token = ?'
            )
            .get(
              parsed.request.attemptId,
              parsed.request.challenge,
              parsed.request.probeObjectToken
            ) as
            | {
                object_generation: number
                state: string
                blob_b64: string | null
                write_session_id: string
                delete_session_id: string | null
              }
            | undefined
          if (!row || row.state === 'deleted') {
            if (
              row &&
              parsed.request.objectGeneration !== undefined &&
              row.object_generation !== parsed.request.objectGeneration
            ) {
              return new Response(
                JSON.stringify({ ok: false, error: 'bad_request' }),
                { status: 400, headers: { 'content-type': 'application/json' } }
              )
            }
            return new Response(JSON.stringify({ ok: true, absent: true }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          if (
            parsed.request.objectGeneration === undefined ||
            row.write_session_id === sessionId ||
            row.object_generation !== parsed.request.objectGeneration
          ) {
            return new Response(
              JSON.stringify({ ok: false, error: 'bad_request' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          }
          let blob = row.blob_b64!
          if (corruptGetOnce) {
            corruptGetOnce = false
            blob = toB64u(new Uint8Array(64).fill(0xab))
          }
          return new Response(
            JSON.stringify({
              ok: true,
              objectGeneration: row.object_generation,
              blob,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        const parsed = parseContinuityProbeDeleteRequest(body)
        if (!parsed.ok) {
          return new Response(
            JSON.stringify({ ok: false, error: 'bad_request' }),
            { status: 400, headers: { 'content-type': 'application/json' } }
          )
        }
        const row = db
          .prepare(
            'SELECT object_generation, state FROM continuity_probes WHERE attempt_id = ? AND challenge = ? AND probe_object_token = ?'
          )
          .get(
            parsed.request.attemptId,
            parsed.request.challenge,
            parsed.request.probeObjectToken
          ) as { object_generation: number; state: string } | undefined
        if (row && row.state === 'active') {
          if (
            parsed.request.objectGeneration !== undefined &&
            row.object_generation !== parsed.request.objectGeneration
          ) {
            return new Response(
              JSON.stringify({ ok: false, error: 'bad_request' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          }
          db.prepare(
            "UPDATE continuity_probes SET state = 'deleted', blob_b64 = NULL, delete_session_id = ? WHERE attempt_id = ?"
          ).run(sessionId, parsed.request.attemptId)
        }
        return new Response(JSON.stringify({ ok: true, absent: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }

      const httpPort = createHttpContinuityProbePort({
        baseUrl: 'https://api.witnesswork.test',
        expectedAccountId: world.accountId,
        expectedKeyEpoch: world.keyEpoch,
        expectedKeyGeneration: world.keyGeneration,
        maxRetries: 0,
        fetchImpl,
        paused: () => paused,
        onUpgradeRequired: () => {
          upgradeCalls += 1
          paused = true
        },
        getActiveIdentity: () => ({
          accountId: world.accountId,
          keyEpoch: world.keyEpoch,
          keyGeneration: world.keyGeneration,
          protocolVersion: world.sessionState.sessionProtocolVersion,
          sessionAccepted: world.sessionState.sessionAccepted,
        }),
        resolveSessionBearer: async ({ sessionId }) => {
          const authorization = sessionTokens.get(sessionId)
          if (!authorization) return null
          return {
            sessionId,
            accountId: world.accountId,
            keyEpoch: world.keyEpoch,
            keyGeneration: world.keyGeneration,
            protocolVersion: world.sessionState.sessionProtocolVersion,
            sessionAccepted: world.sessionState.sessionAccepted,
            authorization,
          }
        },
      })

      let sessionSeq = 0
      const runner = world.createRunner({
        probePort: httpPort,
        onLoadSession: (_ctx, base) => {
          sessionSeq += 1
          const sessionId = makeSessionId(sessionSeq)
          const authorization = `Bearer syn_http_sess_${sessionSeq}`
          sessionTokens.set(sessionId, authorization)
          tokenToSession.set(authorization, sessionId)
          return { ...base, sessionId }
        },
      })

      const makeCanonicalReq = () => ({
        accountId: world.accountId,
        attemptId: toB64u(world.randomBytes(16)),
        challenge: toB64u(world.randomBytes(24)),
        probeObjectToken: toB64u(world.randomBytes(16)),
        deviceMode: 'returning_device' as const,
      })

      const req1 = makeCanonicalReq()
      const req1b = makeCanonicalReq()
      const req2 = makeCanonicalReq()
      const req2b = makeCanonicalReq()
      const req3 = makeCanonicalReq()
      const reqFresh = makeCanonicalReq()
      for (const preReq of [req1, req1b, req2, req2b, req3, reqFresh]) {
        expect((await runner.captureBefore(preReq)).ready).toBe(true)
      }
      world.commitProtocolV2()

      fault = { op: 'delete', status: 503, once: true }
      const failedDel = await runner.verifyAfter(req1)
      expect(failedDel.verdict.verdict).toBe('fail')
      expect(failedDel.verdict.reasons).toEqual(['probe_cleanup_failed'])
      expect(failedDel.probeRecovery.status).toBe('cleanup_pending')

      const cleanedSamePort = await runner.verifyAfter(req1)
      expect(cleanedSamePort.verdict.verdict).toBe('incomplete')
      expect(cleanedSamePort.verdict.commitEligible).toBe(false)
      expect(cleanedSamePort.verdict.reasons).toEqual(['probe_incomplete'])
      expect(cleanedSamePort.probeRecovery.status).toBe(
        'fresh_recovery_attempt_required'
      )
      expect(
        (
          db
            .prepare('SELECT state FROM continuity_probes WHERE attempt_id = ?')
            .get(req1.attemptId) as { state: string }
        ).state
      ).toBe('deleted')

      let getCount1b = 0
      const baseFaultCheck = () => {
        getCount1b += 1
        if (getCount1b === 2) {
          fault = { op: 'get', status: 503, once: true }
        }
      }
      const wrappedRunner1b = world.createRunner({
        probePort: {
          put: httpPort.put,
          get: async (h, c) => {
            baseFaultCheck()
            return httpPort.get(h, c)
          },
          delete: httpPort.delete,
        },
        onLoadSession: (_ctx, base) => {
          sessionSeq += 1
          const sessionId = makeSessionId(sessionSeq)
          const authorization = `Bearer syn_http_sess_${sessionSeq}`
          sessionTokens.set(sessionId, authorization)
          tokenToSession.set(authorization, sessionId)
          return { ...base, sessionId }
        },
      })
      const failedAbsence = await wrappedRunner1b.verifyAfter(req1b)
      expect(failedAbsence.verdict.verdict).toBe('fail')
      expect(failedAbsence.verdict.reasons).toEqual(['probe_cleanup_failed'])
      expect(failedAbsence.probeRecovery.status).toBe('cleanup_pending')

      const cleanedAfterAbsence = await runner.verifyAfter(req1b)
      expect(cleanedAfterAbsence.verdict.verdict).toBe('incomplete')
      expect(cleanedAfterAbsence.verdict.reasons).toEqual(['probe_incomplete'])
      expect(cleanedAfterAbsence.probeRecovery.requiresFreshAttempt).toBe(true)

      httpCalls = 0
      fault = { op: 'put', status: 426, once: true }
      await expect(runner.verifyAfter(req2)).rejects.toMatchObject({
        name: 'AccountSessionError',
        failure: 'upgrade',
        status: 426,
      })
      expect(paused).toBe(true)
      expect(upgradeCalls).toBe(1)
      expect(httpCalls).toBe(1)

      httpCalls = 0
      await expect(runner.verifyAfter(req2)).rejects.toMatchObject({
        failure: 'upgrade',
        status: 426,
      })
      expect(httpCalls).toBe(0)
      expect(upgradeCalls).toBe(1)

      paused = false
      const afterUpgradeClean = await runner.verifyAfter(req2)
      expect(afterUpgradeClean.verdict.verdict).toBe('incomplete')
      expect(afterUpgradeClean.verdict.reasons).toEqual(['probe_incomplete'])
      expect(afterUpgradeClean.probeRecovery.requiresFreshAttempt).toBe(true)

      httpCalls = 0
      fault = { op: 'get', status: 426, once: true }
      await expect(runner.verifyAfter(req2b)).rejects.toMatchObject({
        failure: 'upgrade',
        status: 426,
      })
      expect(paused).toBe(true)
      expect(httpCalls).toBe(2)

      paused = false
      const afterGet426Clean = await runner.verifyAfter(req2b)
      expect(afterGet426Clean.verdict.verdict).toBe('incomplete')
      expect(afterGet426Clean.verdict.reasons).toEqual(['probe_incomplete'])
      expect(afterGet426Clean.probeRecovery.requiresFreshAttempt).toBe(true)

      corruptGetOnce = true
      fault = { op: 'delete', status: 426, once: true }
      await expect(runner.verifyAfter(req3)).rejects.toMatchObject({
        failure: 'upgrade',
        status: 426,
      })
      expect(paused).toBe(true)

      paused = false
      const afterMismatchUpgradeClean = await runner.verifyAfter(req3)
      expect(afterMismatchUpgradeClean.verdict.verdict).toBe('fail')
      expect(afterMismatchUpgradeClean.verdict.reasons).toEqual([
        'probe_failed',
      ])
      expect(afterMismatchUpgradeClean.verdict.probe).toEqual({
        status: 'fail',
        cleanup: 'cleaned',
        objectGeneration: 4,
        checksumMatched: false,
        cleanupConfirmed: true,
      })
      expect(afterMismatchUpgradeClean.probeRecovery.requiresFreshAttempt).toBe(
        true
      )

      const freshPass = await runner.verifyAfter(reqFresh)
      expect(freshPass.verdict.verdict).toBe('pass')
      expect(freshPass.verdict.commitEligible).toBe(true)
      expect(freshPass.probeRecovery.status).toBe('none')
    } finally {
      db.close()
    }
  })

  it('preserves previous hard probe and domain failure precedence over pending_reconcile on unauthorizedAdvance', async () => {
    const world = await buildSyntheticLegacyFixture(
      'unauthorized-advance-precedence'
    )
    const store = createSingleObjectProbePort()
    const req = {
      accountId: world.accountId,
      attemptId: validAttemptId('unauth_prec_1'),
      challenge: validChallenge('unauth_prec_1'),
      probeObjectToken: validProbeObjectToken('unauth_prec_1'),
      deviceMode: 'returning_device' as const,
    }
    const runner = world.createRunner({
      probePort: {
        put: store.port.put,
        get: async (handle, context) => {
          const rec = await store.port.get(handle, context)
          if (!rec) return null
          const bad = new Uint8Array(rec.blob)
          bad[bad.length - 1] ^= 0xff
          return { ...rec, blob: bad }
        },
        delete: async () => {
          throw new Error('delete failed')
        },
      },
    })
    expect((await runner.captureBefore(req)).ready).toBe(true)
    world.commitProtocolV2()
    world.keyGeneration = 3
    world.floor.keyGeneration = 3

    const [slotId, entry] = [...world.backupSlots.entries()][1]
    const corrupt = new Uint8Array(entry.blob)
    corrupt[corrupt.length - 1] ^= 0xff
    world.backupSlots.set(slotId, { ...entry, blob: corrupt })

    const authorizedFail = await runner.verifyAfter({
      ...req,
      expectedKeyEpoch: world.keyEpoch,
      expectedKeyGeneration: 3,
    })
    expect(authorizedFail.verdict.verdict).toBe('fail')
    expect(authorizedFail.verdict.reasons).toContain('newly_unreadable')
    expect(authorizedFail.verdict.reasons).toContain('probe_failed')
    expect(authorizedFail.verdict.reasons).toContain('probe_cleanup_failed')

    world.adapterCallLog.length = 0
    store.log.length = 0
    const unauthReplay = await runner.verifyAfter(req)
    expect(unauthReplay.verdict.verdict).toBe('fail')
    expect(unauthReplay.verdict.commitEligible).toBe(false)
    expect(unauthReplay.verdict.reasons).toContain('newly_unreadable')
    expect(unauthReplay.verdict.reasons).toContain('probe_failed')
    expect(unauthReplay.verdict.reasons).toContain('probe_cleanup_failed')
    expect(unauthReplay.verdict.reasons).toContain(
      'unexpected_key_generation_advance'
    )
    expect(unauthReplay.verdict.reasons).toContain('concurrent_change_pending')
    expect(unauthReplay.probeRecovery.status).toBe('cleanup_pending')
    expect(world.adapterCallLog).toEqual([])
    expect(store.log).toEqual([])
  })

  it('serializes same-attempt verifyAfter/resume in-process scoped by account and attempt without reusing results across inputs or overwriting evidence', async () => {
    const world = await buildSyntheticLegacyFixture('serialize-same-attempt')
    const store = createSingleObjectProbePort()
    const req = {
      accountId: world.accountId,
      attemptId: validAttemptId('serial_attempt_1'),
      challenge: validChallenge('serial_attempt_1'),
      probeObjectToken: validProbeObjectToken('serial_attempt_1'),
      deviceMode: 'returning_device' as const,
    }
    let releasePut!: () => void
    const putEntered = new Promise<void>((resolve) => {
      releasePut = resolve
    })
    let continuePut!: () => void
    const putGate = new Promise<void>((resolve) => {
      continuePut = resolve
    })
    let putCount = 0
    const gatedPort: ContinuityProbePort = {
      put: async (handle, blob, metadata) => {
        putCount += 1
        if (putCount === 1) {
          releasePut()
          await putGate
        }
        return store.port.put(handle, blob, metadata)
      },
      get: store.port.get,
      delete: store.port.delete,
    }
    const runner = world.createRunner({ probePort: gatedPort })
    const otherAttemptReq = {
      ...req,
      attemptId: validAttemptId('parallel_other_2'),
      challenge: validChallenge('parallel_other_2'),
      probeObjectToken: validProbeObjectToken('parallel_other_2'),
    }
    expect((await runner.captureBefore(req)).ready).toBe(true)
    expect((await runner.captureBefore(otherAttemptReq)).ready).toBe(true)
    world.commitProtocolV2()

    const firstPromise = runner.verifyAfter(req)
    await putEntered
    const secondPromise = runner.resume(
      { ...req, authoritativePhase: 'postcommit' },
      { runProbe: false }
    )
    const thirdPromise = runner.verifyAfter({
      ...req,
      challenge: validChallenge('different_concurrent_chal'),
    })

    const otherBefore = await runner.captureBefore(otherAttemptReq)
    expect(otherBefore.ready).toBe(true)

    continuePut()
    const [firstRes, secondRes, thirdRes] = await Promise.all([
      firstPromise,
      secondPromise,
      thirdPromise,
    ])
    expect(putCount).toBe(1)
    expect(firstRes.verdict.verdict).toBe('pass')
    expect(firstRes.verdict.commitEligible).toBe(true)
    expect(secondRes.phase).toBe('postcommit')
    if (secondRes.phase === 'postcommit') {
      expect(secondRes.after.verdict.verdict).toBe('incomplete')
      expect(secondRes.after.verdict.reasons).toContain('probe_incomplete')
    }
    expect(thirdRes.verdict.verdict).toBe('fail')
    expect(thirdRes.verdict.reasons).toContain('checkpoint_binding_mismatch')

    const reload426World = await buildSyntheticLegacyFixture(
      'probe-reload-426-and-uncommitted-evidence'
    )
    const reload426Store = createSingleObjectProbePort()
    const reload426Req = {
      accountId: reload426World.accountId,
      attemptId: validAttemptId('reload_426_keep1'),
      challenge: validChallenge('reload_426_keep1'),
      probeObjectToken: validProbeObjectToken('reload_426_keep1'),
      deviceMode: 'returning_device' as const,
    }
    const throwUpgrade = vi.fn(() => {
      throw new AccountSessionError('upgrade', {
        status: 426,
        serverCode: 'upgrade_required',
      })
    })
    const reload426Runner = reload426World.createRunner({
      probePort: reload426Store.port,
      onLoadSession: (ctx, base) => {
        if (ctx.phase === 'probe') {
          throwUpgrade()
        }
        return base
      },
    })
    expect((await reload426Runner.captureBefore(reload426Req)).ready).toBe(true)
    reload426World.commitProtocolV2()
    await expect(
      reload426Runner.verifyAfter(reload426Req)
    ).rejects.toMatchObject({
      failure: 'upgrade',
      status: 426,
    })
    expect(reload426Store.log.map((entry) => entry.op)).toEqual(['put'])
    expect(reload426Store.activeHandles()).toHaveLength(1)

    const ckptKey = Object.keys(reload426World.checkpointStore.rawEntries())[0]
    const uncommittedWithEvidence = openCheckpoint(
      reload426World.currentKey,
      reload426World.checkpointStore.rawEntries()[ckptKey],
      {
        accountId: reload426Req.accountId,
        attemptId: reload426Req.attemptId,
        challenge: reload426Req.challenge,
        probeObjectToken: reload426Req.probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION,
      }
    )
    uncommittedWithEvidence.beforeCommitted = false
    await reload426World.checkpointStore.write(
      ckptKey,
      sealCheckpoint(
        reload426World.currentKey,
        uncommittedWithEvidence,
        reload426World.randomBytes(24)
      )
    )
    await expect(
      reload426World
        .createRunner({ probePort: reload426Store.port })
        .captureBefore(reload426Req)
    ).rejects.toThrow(ContinuityCheckpointError)
  })
})
