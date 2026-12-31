import { describe, expect, it, vi } from 'vitest'
import { toB64u } from '@/lib/bytes'
import { HttpError } from '@/lib/http/request'
import type { BearerAccountOptions } from '@/lib/serverAccount/client'
import { deriveBackupKey } from '@/lib/serverAccount/backupCrypto'
import { createBackupContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/backupAdapter'
import { createPhotoContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/photoAdapter'
import { createSharedDataContinuityAdapter } from '@/lib/serverAccount/continuity/adapters/sharedDataAdapter'
import {
  CONTINUITY_OBSERVER_SLOT_ID,
  createSyncContinuityAdapter,
} from '@/lib/serverAccount/continuity/adapters/syncAdapter'
import {
  ContinuityCheckpointError,
  createInitialCheckpoint,
  openCheckpoint,
  sealCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import {
  assertValidContinuityBinding,
  ContinuityBindingValidationError,
  deriveCheckpointKey,
  deriveProbeKey,
} from '@/lib/serverAccount/continuity/crypto'
import {
  cleanupOrphanedProbe,
  createMemoryProbePort,
  makeProbeHandle,
  ProbeReadSessionRejectedError,
  runIsolatedProbeRoundtrip,
} from '@/lib/serverAccount/continuity/probe'
import { AccountSessionError } from '@/lib/serverAccount/session'
import {
  buildSyntheticLegacyFixture,
  createDeterministicRandom,
  validAttemptId,
  validChallenge,
  validProbeObjectToken,
} from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import { CONTINUITY_MIGRATION_VERSION } from '@/lib/serverAccount/continuity/types'
import {
  assertSafeContinuityVerdict,
  UnsafeVerdictExportError,
  verifyVerdictBinding,
} from '@/lib/serverAccount/continuity/verdict'
import { deriveDeviceLabelKey } from '@/lib/serverAccount/deviceLabel'
import {
  appendKeyHistory,
  deriveKeyHistoryKey,
  keyHistoryEntry,
} from '@/lib/serverAccount/keyHistory'
import { deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import {
  deriveSpaceMember,
  newSpaceId,
  newSpaceKey,
  wrapSpaceKey,
} from '@/lib/sharedSpaces/crypto'
import {
  guestKeysRecordId,
  memberRecordId,
  sealRecord,
  sealRecordWithKey,
} from '@/lib/sharedSpaces/records'
import {
  deriveLinkCredentials,
  deriveLinkSecret,
  newLinkId,
} from '@/lib/sharedSpaces/scopes'
import { filenameForContact } from '@/lib/syncTransport/imageNames'
import {
  sealKeyId,
  sealPhotoBytes,
  sealPhotoName,
  sealSnapshot,
} from '@/lib/syncTransport/sealed/sealCrypto'
import {
  photoMiddle,
  SEALED_FORMAT,
  sealedPhotoNameFor,
  sealedSnapshotName,
} from '@/lib/syncTransport/sealed/sealedFiles'
import {
  newChangeId,
  sealChange,
} from '@/lib/syncTransport/server/changeCrypto'
import {
  derivePhotoKeys,
  photoName,
  sealPhotoMeta,
} from '@/lib/syncTransport/server/photoCrypto'
import { deriveSyncKey } from '@/lib/syncTransport/server/syncCrypto'

describe('continuity KDF isolation and binding validation', () => {
  it('preserves existing account KDFs and derives distinct continuity keys', () => {
    const rand = createDeterministicRandom('kdf-isolation')
    const accountKey = rand(32)
    const beforeSnapshot = new Uint8Array(accountKey)

    const existingKeys = [
      toB64u(deriveAccountSigningKey(accountKey).seed),
      toB64u(deriveBackupKey(accountKey)),
      toB64u(deriveSyncKey(accountKey)),
      toB64u(derivePhotoKeys(accountKey).photoKey),
      toB64u(derivePhotoKeys(accountKey).nameKey),
      toB64u(deriveKeyHistoryKey(accountKey)),
      toB64u(deriveDeviceLabelKey(accountKey)),
    ]

    const checkpointKey = toB64u(deriveCheckpointKey(accountKey))
    const probeKey = toB64u(deriveProbeKey(accountKey))

    expect(accountKey).toEqual(beforeSnapshot)
    expect(checkpointKey).not.toBe(probeKey)
    for (const existing of existingKeys) {
      expect(checkpointKey).not.toBe(existing)
      expect(probeKey).not.toBe(existing)
    }
    expect(new Set([...existingKeys, checkpointKey, probeKey]).size).toBe(
      existingKeys.length + 2
    )
  })

  it('enforces backend #1634 attemptId, challenge, and migrationVersion=2 formats without echoing inputs', () => {
    const valid = {
      attemptId: validAttemptId('binding_ok'),
      challenge: validChallenge('binding_ok'),
      probeObjectToken: validProbeObjectToken('binding_ok'),
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
    }
    expect(() => assertValidContinuityBinding(valid)).not.toThrow()

    const badToken = 'bad!token_secret'
    let tokenErr: unknown = null
    try {
      assertValidContinuityBinding({ ...valid, probeObjectToken: badToken })
    } catch (error) {
      tokenErr = error
    }
    expect(tokenErr).toBeInstanceOf(ContinuityBindingValidationError)
    expect((tokenErr as Error).message).not.toContain(badToken)

    const badAttempt = 'short!secret_attempt'
    let attemptErr: unknown = null
    try {
      assertValidContinuityBinding({ ...valid, attemptId: badAttempt })
    } catch (error) {
      attemptErr = error
    }
    expect(attemptErr).toBeInstanceOf(ContinuityBindingValidationError)
    expect((attemptErr as Error).message).not.toContain(badAttempt)

    const badChallenge = 'too_short_secret_chal'
    let chalErr: unknown = null
    try {
      assertValidContinuityBinding({ ...valid, challenge: badChallenge })
    } catch (error) {
      chalErr = error
    }
    expect(chalErr).toBeInstanceOf(ContinuityBindingValidationError)
    expect((chalErr as Error).message).not.toContain(badChallenge)

    expect(() =>
      assertValidContinuityBinding({ ...valid, migrationVersion: 1 })
    ).toThrow(ContinuityBindingValidationError)
    expect(() =>
      assertValidContinuityBinding({
        ...valid,
        attemptId: 'a'.repeat(65),
      })
    ).toThrow(ContinuityBindingValidationError)
    expect(() =>
      assertValidContinuityBinding({
        ...valid,
        challenge: 'c'.repeat(97),
      })
    ).toThrow(ContinuityBindingValidationError)
  })
})

describe('durable encrypted local checkpoint', () => {
  it('encrypts checkpoint state, hides item ids and digests, and binds attempt, challenge, and migrationVersion', () => {
    const rand = createDeterministicRandom('checkpoint-binding')
    const accountKey = rand(32)
    const otherKey = rand(32)
    const attemptId = validAttemptId('ckpt_alpha')
    const challenge = validChallenge('ckpt_alpha')
    const probeObjectToken = validProbeObjectToken('ckpt_alpha')
    const state = createInitialCheckpoint({
      accountId: 'acct-test-000000000001',
      attemptId,
      challenge,
      probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      deviceMode: 'returning_device',
      now: 1_760_000_000_000,
    })
    state.before.backup.items.push({
      itemId: 'backup:slot:sensitive-slot-identifier',
      domain: 'backup',
      kind: 'content',
      scope: 'remote',
      revision: 'etag:secret-rev-1',
      revisionOrder: 100,
      status: 'readable',
      contentDigest: 'local-only-comparison-hash-12345',
      ciphertextDigest: 'cipher-hash-67890',
    })

    const sealed = sealCheckpoint(accountKey, state, rand(24))
    expect(sealed).not.toContain('sensitive-slot-identifier')
    expect(sealed).not.toContain('local-only-comparison-hash-12345')
    expect(sealed).not.toContain(attemptId)
    expect(sealed).not.toContain(challenge)
    expect(sealed).not.toContain(probeObjectToken)

    const reopened = openCheckpoint(accountKey, sealed, {
      accountId: state.accountId,
      attemptId,
      challenge,
      probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
    })
    expect(reopened).toEqual(state)

    expect(() =>
      openCheckpoint(otherKey, sealed, {
        accountId: state.accountId,
        attemptId,
        challenge,
        probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      })
    ).toThrow(ContinuityCheckpointError)

    expect(() =>
      openCheckpoint(accountKey, sealed, {
        accountId: state.accountId,
        attemptId,
        challenge: validChallenge('wrong_ckpt_challenge'),
        probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      })
    ).toThrow(ContinuityCheckpointError)

    expect(() =>
      openCheckpoint(accountKey, sealed, {
        accountId: state.accountId,
        attemptId,
        challenge,
        probeObjectToken: validProbeObjectToken('wrong_probe_token'),
        migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      })
    ).toThrow(ContinuityCheckpointError)

    expect(() =>
      openCheckpoint(accountKey, sealed, {
        accountId: state.accountId,
        attemptId: validAttemptId('wrong_ckpt_attempt'),
        challenge,
        probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      })
    ).toThrow(ContinuityCheckpointError)

    const spentState = createInitialCheckpoint({
      accountId: state.accountId,
      attemptId,
      challenge,
      probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      deviceMode: 'returning_device',
      now: 1_760_000_000_000,
    })
    spentState.probeRecovery = {
      status: 'fresh_recovery_attempt_required',
      requiresFreshAttempt: true,
      cleanedAt: 1_760_000_005_000,
    }
    spentState.probeOutcome = {
      status: 'incomplete',
      cleanup: 'cleaned',
      objectGeneration: null,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'recovery_attempt_required',
    }
    spentState.latchedFailureReasons = ['postcommit_protocol_not_v2']
    const sealedSpent = sealCheckpoint(accountKey, spentState, rand(24))
    expect(
      openCheckpoint(accountKey, sealedSpent, {
        accountId: state.accountId,
        attemptId,
        challenge,
        probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      })
    ).toEqual(spentState)

    const malformedRecovery = {
      ...spentState,
      probeRecovery: {
        status: 'fresh_recovery_attempt_required' as const,
        requiresFreshAttempt: false,
        cleanedAt: null,
      },
    }
    const sealedMalformed = sealCheckpoint(
      accountKey,
      malformedRecovery,
      rand(24)
    )
    expect(() =>
      openCheckpoint(accountKey, sealedMalformed, {
        accountId: state.accountId,
        attemptId,
        challenge,
        probeObjectToken,
        migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      })
    ).toThrow(ContinuityCheckpointError)

    const binding = {
      accountId: state.accountId,
      attemptId,
      challenge,
      probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
    }
    const sealRaw = (raw: Record<string, unknown>) =>
      sealCheckpoint(
        accountKey,
        raw as unknown as ReturnType<typeof createInitialCheckpoint>,
        rand(24)
      )
    const {
      probeRecovery: _omitRecovery,
      latchedFailureReasons: _omitLatched,
      ...legacyBase
    } = createInitialCheckpoint({
      accountId: state.accountId,
      attemptId,
      challenge,
      probeObjectToken,
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      deviceMode: 'returning_device',
      now: 1_760_000_000_000,
    })

    const legacyBefore = openCheckpoint(
      accountKey,
      sealRaw(legacyBase),
      binding
    )
    expect(legacyBefore.probeRecovery).toEqual({
      status: 'none',
      requiresFreshAttempt: false,
      cleanedAt: null,
    })
    expect(legacyBefore.latchedFailureReasons).toEqual([])

    const legacyPending = openCheckpoint(
      accountKey,
      sealRaw({
        ...legacyBase,
        stage: 'probe',
        pendingProbeHandle: makeProbeHandle(attemptId, probeObjectToken),
      }),
      binding
    )
    expect(legacyPending.probeRecovery).toEqual({
      status: 'cleanup_pending',
      requiresFreshAttempt: false,
      cleanedAt: null,
    })

    for (const prior of [
      { stage: 'probe' },
      { stage: 'complete' },
      {
        stage: 'after',
        reloadAudit: { ...legacyBase.reloadAudit, probeReloadCount: 1 },
      },
    ]) {
      const legacyAmbiguousProbe = openCheckpoint(
        accountKey,
        sealRaw({
          ...legacyBase,
          ...prior,
          pendingProbeHandle: null,
          probeOutcome: null,
        }),
        binding
      )
      expect(legacyAmbiguousProbe.probeRecovery).toEqual({
        status: 'fresh_recovery_attempt_required',
        requiresFreshAttempt: true,
        cleanedAt: 1_760_000_000_000,
      })
    }

    const legacyFailedCleaned = openCheckpoint(
      accountKey,
      sealRaw({
        ...legacyBase,
        stage: 'complete',
        pendingProbeHandle: null,
        probeOutcome: {
          status: 'fail',
          cleanup: 'cleaned',
          objectGeneration: 1,
          checksumMatched: false,
          cleanupConfirmed: true,
          reason: 'mismatch',
        },
      }),
      binding
    )
    expect(legacyFailedCleaned.probeRecovery).toEqual({
      status: 'fresh_recovery_attempt_required',
      requiresFreshAttempt: true,
      cleanedAt: 1_760_000_000_000,
    })

    const contradictoryCases: Record<string, unknown>[] = [
      {
        ...legacyBase,
        probeRecovery: {
          status: 'none',
          requiresFreshAttempt: false,
          cleanedAt: null,
        },
      },
      { ...legacyBase, latchedFailureReasons: [] },
      {
        ...legacyBase,
        stage: 'probe',
        pendingProbeHandle: null,
        probeOutcome: {
          status: 'fail',
          cleanup: 'cleanup_failed',
          objectGeneration: 1,
          checksumMatched: false,
          cleanupConfirmed: false,
          reason: 'cleanup_failed',
        },
      },
      {
        ...spentState,
        latchedFailureReasons: ['unknown_not_in_allowlist'],
      },
      {
        ...spentState,
        pendingProbeHandle: makeProbeHandle(attemptId, probeObjectToken),
      },
      {
        ...createInitialCheckpoint({
          accountId: state.accountId,
          attemptId,
          challenge,
          probeObjectToken,
          migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
          deviceMode: 'returning_device',
          now: 1_760_000_000_000,
        }),
        pendingProbeHandle: makeProbeHandle(attemptId, probeObjectToken),
      },
      {
        ...createInitialCheckpoint({
          accountId: state.accountId,
          attemptId,
          challenge,
          probeObjectToken,
          migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
          deviceMode: 'returning_device',
          now: 1_760_000_000_000,
        }),
        probeRecovery: {
          status: 'cleanup_pending',
          requiresFreshAttempt: false,
          cleanedAt: null,
        },
      },
      {
        ...createInitialCheckpoint({
          accountId: state.accountId,
          attemptId,
          challenge,
          probeObjectToken,
          migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
          deviceMode: 'returning_device',
          now: 1_760_000_000_000,
        }),
        probeOutcome: {
          status: 'fail',
          cleanup: 'cleaned',
          objectGeneration: 1,
          checksumMatched: false,
          cleanupConfirmed: true,
          reason: 'mismatch',
        },
      },
    ]
    for (const invalidCase of contradictoryCases) {
      expect(() =>
        openCheckpoint(accountKey, sealRaw(invalidCase), binding)
      ).toThrow(ContinuityCheckpointError)
    }
  })
})

describe('isolated probe roundtrip and cleanup', () => {
  it('opens and cleans a probe without a global TextDecoder', async () => {
    const rand = createDeterministicRandom('probe-hermes')
    const key = rand(32)
    vi.stubGlobal('TextDecoder', undefined)
    try {
      const result = await runIsolatedProbeRoundtrip({
        port: createMemoryProbePort(),
        accountId: 'acct-probe-hermes',
        attemptId: validAttemptId('probe_hermes'),
        challenge: validChallenge('probe_hermes'),
        probeObjectToken: validProbeObjectToken('probe_hermes'),
        writeSessionId: 'writer',
        writeKey: key,
        withReadKey: async (run) => run(new Uint8Array(key), 'reader'),
        randomBytes: rand,
        now: Date.now,
      })
      expect(result.status).toBe('pass')
      expect(result.cleanupConfirmed).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('writes, reads with fresh reloaded session context, and cleans up using authenticated write context', async () => {
    const rand = createDeterministicRandom('probe-clean')
    const key = rand(32)
    const inner = createMemoryProbePort()
    const seenReadSessions: string[] = []
    const seenDeleteSessions: (string | undefined)[] = []
    const seenTokens: string[] = []
    const port = {
      put: async (
        handle: string,
        blob: Uint8Array,
        metadata: {
          attemptId: string
          challenge: string
          migrationVersion: 2
          probeObjectToken: string
          sessionId?: string
        }
      ) => {
        seenTokens.push(metadata.probeObjectToken)
        return inner.put(handle, blob, metadata)
      },
      get: async (
        handle: string,
        context?: {
          sessionId: string
          attemptId: string
          challenge: string
          probeObjectToken: string
        }
      ) => {
        if (context) {
          seenReadSessions.push(context.sessionId)
          seenTokens.push(context.probeObjectToken)
        }
        return inner.get(handle)
      },
      delete: async (
        handle: string,
        context?: {
          sessionId: string
          attemptId: string
          challenge: string
          probeObjectToken: string
        }
      ) => {
        seenDeleteSessions.push(context?.sessionId)
        if (context) seenTokens.push(context.probeObjectToken)
        return inner.delete(handle)
      },
    }

    const token = validProbeObjectToken('probe_clean_1')
    const outcome = await runIsolatedProbeRoundtrip({
      port,
      accountId: 'acct-probe-1',
      attemptId: validAttemptId('probe_clean_1'),
      challenge: validChallenge('probe_clean_1'),
      probeObjectToken: token,
      writeSessionId: 'auth-write-sess',
      writeKey: key,
      withReadKey: async (run) => run(new Uint8Array(key), 'fresh-probe-sess'),
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })

    expect(outcome).toEqual({
      status: 'pass',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: true,
      reason: 'ok',
    })
    expect(seenReadSessions).toEqual(['fresh-probe-sess', 'auth-write-sess'])
    expect(seenDeleteSessions).toEqual(['auth-write-sess'])
    expect(seenTokens).toEqual([token, token, token, token])
    expect(inner.handles()).toEqual([])
  })

  it('rejects mismatched probe objectGeneration and cleans up', async () => {
    const rand = createDeterministicRandom('probe-gen-mismatch')
    const key = rand(32)
    const inner = createMemoryProbePort()
    const mismatchedPort = {
      put: inner.put,
      get: async (handle: string) => {
        const record = await inner.get(handle)
        return record ? { ...record, objectGeneration: 999 } : null
      },
      delete: inner.delete,
    }

    const outcome = await runIsolatedProbeRoundtrip({
      port: mismatchedPort,
      accountId: 'acct-probe-gen',
      attemptId: validAttemptId('probe_gen_mis_1'),
      challenge: validChallenge('probe_gen_mis_1'),
      probeObjectToken: validProbeObjectToken('probe_gen_mis_1'),
      writeSessionId: 'auth-gen-sess',
      writeKey: key,
      withReadKey: async (run) => run(new Uint8Array(key), 'fresh-gen-sess'),
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })

    expect(outcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'generation_mismatch',
    })
    expect(inner.handles()).toEqual([])
  })

  it('classifies rejected probe read session as read_reload_rejected without calling port.get and cleans up with write session', async () => {
    const rand = createDeterministicRandom('probe-read-rejected')
    const key = rand(32)
    const inner = createMemoryProbePort()
    const getSessions: (string | undefined)[] = []
    const deleteSessions: (string | undefined)[] = []
    const port = {
      put: inner.put,
      get: async (
        handle: string,
        context?: { sessionId: string; attemptId: string; challenge: string }
      ) => {
        getSessions.push(context?.sessionId)
        return inner.get(handle)
      },
      delete: async (
        handle: string,
        context?: { sessionId: string; attemptId: string; challenge: string }
      ) => {
        deleteSessions.push(context?.sessionId)
        return inner.delete(handle)
      },
    }

    const outcome = await runIsolatedProbeRoundtrip({
      port,
      accountId: 'acct-probe-reject',
      attemptId: validAttemptId('probe_reject_1'),
      challenge: validChallenge('probe_reject_1'),
      probeObjectToken: validProbeObjectToken('probe_reject_1'),
      writeSessionId: 'auth-orig-sess',
      writeKey: key,
      withReadKey: async () => {
        throw new ProbeReadSessionRejectedError()
      },
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })

    expect(outcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'read_reload_rejected',
    })
    expect(deleteSessions).toEqual(['auth-orig-sess'])
    expect(getSessions).toEqual(['auth-orig-sess'])
    expect(inner.handles()).toEqual([])
  })

  it('classifies read reload failure separately from put_failed and cleans up probe', async () => {
    const rand = createDeterministicRandom('probe-reload-fail')
    const key = rand(32)
    const port = createMemoryProbePort()

    const outcome = await runIsolatedProbeRoundtrip({
      port,
      accountId: 'acct-probe-reload',
      attemptId: validAttemptId('probe_reload_fail'),
      challenge: validChallenge('probe_reload_fail'),
      probeObjectToken: validProbeObjectToken('probe_reload_fail'),
      writeKey: key,
      withReadKey: async () => {
        throw new Error('fresh reload unavailable')
      },
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })

    expect(outcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'read_reload_failed',
    })
    expect(port.handles()).toEqual([])
  })

  it('cleans up the probe even when decryption fails with a mismatched read key', async () => {
    const rand = createDeterministicRandom('probe-decrypt-fail')
    const writeKey = rand(32)
    const wrongReadKey = rand(32)
    const port = createMemoryProbePort()

    const outcome = await runIsolatedProbeRoundtrip({
      port,
      accountId: 'acct-probe-2',
      attemptId: validAttemptId('probe_decrypt_2'),
      challenge: validChallenge('probe_decrypt_2'),
      probeObjectToken: validProbeObjectToken('probe_decrypt_2'),
      writeKey,
      withReadKey: async (run) =>
        run(new Uint8Array(wrongReadKey), 'fresh-sess-2'),
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })

    expect(outcome).toEqual({
      status: 'fail',
      cleanup: 'cleaned',
      objectGeneration: 1,
      checksumMatched: false,
      cleanupConfirmed: true,
      reason: 'decrypt_failed',
    })
    expect(port.handles()).toEqual([])
  })

  it('reports fail when probe cleanup fails', async () => {
    const rand = createDeterministicRandom('probe-cleanup-fail')
    const key = rand(32)
    const inner = createMemoryProbePort()
    const stickyPort = {
      put: inner.put,
      get: inner.get,
      delete: async () => undefined,
    }

    const outcome = await runIsolatedProbeRoundtrip({
      port: stickyPort,
      accountId: 'acct-probe-3',
      attemptId: validAttemptId('probe_cleanup_3'),
      challenge: validChallenge('probe_cleanup_3'),
      probeObjectToken: validProbeObjectToken('probe_cleanup_3'),
      writeKey: key,
      withReadKey: async (run) => run(new Uint8Array(key), 'fresh-sess-3'),
      randomBytes: rand,
      now: () => 1_760_000_000_000,
    })

    expect(outcome).toEqual({
      status: 'fail',
      cleanup: 'cleanup_failed',
      objectGeneration: 1,
      checksumMatched: true,
      cleanupConfirmed: false,
      reason: 'cleanup_failed',
    })
  })

  it('propagates 426 upgrade errors through put, read reload, get, and cleanup without extra cleanup requests and preserves genuine mismatch before interrupted cleanup', async () => {
    const rand = createDeterministicRandom('probe-426-propagation')
    const key = rand(32)
    const upgradeErr = () =>
      new AccountSessionError('upgrade', {
        status: 426,
        serverCode: 'upgrade_required',
      })
    const attemptId = validAttemptId('probe_426_prop')
    const challenge = validChallenge('probe_426_prop')
    const probeObjectToken = validProbeObjectToken('probe_426_prop')
    const handle = makeProbeHandle(attemptId, probeObjectToken)

    await expect(
      cleanupOrphanedProbe(
        {
          put: async () => ({ objectGeneration: 1 }),
          get: async () => null,
          delete: async () => {
            throw upgradeErr()
          },
        },
        handle
      )
    ).rejects.toMatchObject({ failure: 'upgrade', status: 426 })

    const putOps: string[] = []
    await expect(
      runIsolatedProbeRoundtrip({
        port: {
          put: async () => {
            putOps.push('put')
            throw upgradeErr()
          },
          get: async () => {
            putOps.push('get')
            return null
          },
          delete: async () => {
            putOps.push('delete')
          },
        },
        accountId: 'acct-probe-426',
        attemptId,
        challenge,
        probeObjectToken,
        writeSessionId: 'write-426',
        writeKey: key,
        withReadKey: async (run) => run(new Uint8Array(key), 'read-426'),
        randomBytes: rand,
        now: () => 1_760_000_000_000,
      })
    ).rejects.toMatchObject({ failure: 'upgrade', status: 426 })
    expect(putOps).toEqual(['put'])

    const inner = createMemoryProbePort()
    const reloadOps: string[] = []
    await expect(
      runIsolatedProbeRoundtrip({
        port: {
          put: async (h, b, m) => {
            reloadOps.push('put')
            return inner.put(h, b, m)
          },
          get: async (h, c) => {
            reloadOps.push('get')
            return inner.get(h, c)
          },
          delete: async (h, c) => {
            reloadOps.push('delete')
            return inner.delete(h, c)
          },
        },
        accountId: 'acct-probe-426',
        attemptId,
        challenge,
        probeObjectToken,
        writeSessionId: 'write-426',
        writeKey: key,
        withReadKey: async () => {
          throw new HttpError('client', 426, 'upgrade_required')
        },
        randomBytes: rand,
        now: () => 1_760_000_000_000,
      })
    ).rejects.toMatchObject({ status: 426, serverCode: 'upgrade_required' })
    expect(reloadOps).toEqual(['put'])

    const observedFailures: string[] = []
    const inner2 = createMemoryProbePort()
    const wrongReadKey = rand(32)
    await expect(
      runIsolatedProbeRoundtrip({
        port: {
          put: inner2.put,
          get: inner2.get,
          delete: async () => {
            throw upgradeErr()
          },
        },
        accountId: 'acct-probe-426',
        attemptId,
        challenge,
        probeObjectToken,
        writeSessionId: 'write-426',
        writeKey: key,
        withReadKey: async (run) =>
          run(new Uint8Array(wrongReadKey), 'read-426'),
        randomBytes: rand,
        now: () => 1_760_000_000_000,
        onProbeFailureObserved: async (_h, out) => {
          observedFailures.push(out.reason)
        },
      })
    ).rejects.toMatchObject({ failure: 'upgrade', status: 426 })
    expect(observedFailures).toEqual(['decrypt_failed'])
  })
})

describe('verdict privacy, closed schema, and reload enforcement', () => {
  it('exports only bound verdicts with zero user contents, keys, or hashes, and never echoes unexpected keys/values in errors', async () => {
    const world = await buildSyntheticLegacyFixture('verdict-privacy')
    const runner = world.createRunner()
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('privacy_1'),
      challenge: validChallenge('privacy_1'),
      probeObjectToken: validProbeObjectToken('privacy_1'),
      migrationVersion: CONTINUITY_MIGRATION_VERSION as 2,
      deviceMode: 'returning_device' as const,
    }

    await runner.captureBefore(request)
    world.commitProtocolV2()
    const result = await runner.verifyAfter(request)

    expect(result.verdict.verdict).toBe('pass')
    expect(result.verdict.commitEligible).toBe(true)
    expect(result.verdict.v).toBe(1)
    expect(result.verdict.migrationVersion).toBe(2)
    expect(result.verdict.keyEpoch).toBe(world.keyEpoch)
    expect(result.verdict.keyGeneration).toBe(world.keyGeneration)
    expect(
      verifyVerdictBinding(result.verdict, {
        attemptId: request.attemptId,
        challenge: request.challenge,
        migrationVersion: 2,
        keyEpoch: world.keyEpoch,
        keyGeneration: world.keyGeneration,
      })
    ).toBe(true)
    expect(
      verifyVerdictBinding(result.verdict, {
        attemptId: request.attemptId,
        challenge: validChallenge('other_challenge'),
      })
    ).toBe(false)
    expect(
      verifyVerdictBinding(result.verdict, {
        attemptId: request.attemptId,
        challenge: request.challenge,
        keyGeneration: 99,
      })
    ).toBe(false)

    const serialized = JSON.stringify(result.verdict)
    for (const secret of world.secretsForLeakCheck) {
      expect(serialized).not.toContain(secret)
    }
    for (const userText of world.userStringsForLeakCheck) {
      expect(serialized).not.toContain(userText)
    }
    for (const item of result.localComparison.items) {
      expect(serialized).not.toContain(item.itemId)
    }

    const secretFieldKey = 'leaked_secret_field_987654'
    const tamperedExtraKey = {
      ...result.verdict,
      [secretFieldKey]: 'secret-hash-val',
    }
    let keyError: unknown = null
    try {
      assertSafeContinuityVerdict(tamperedExtraKey)
    } catch (error) {
      keyError = error
    }
    expect(keyError).toBeInstanceOf(UnsafeVerdictExportError)
    expect((keyError as Error).message).not.toContain(secretFieldKey)

    const secretReasonValue = 'leaked_secret_reason_555444'
    const tamperedReason = {
      ...result.verdict,
      reasons: [secretReasonValue],
    }
    let reasonError: unknown = null
    try {
      assertSafeContinuityVerdict(tamperedReason)
    } catch (error) {
      reasonError = error
    }
    expect(reasonError).toBeInstanceOf(UnsafeVerdictExportError)
    expect((reasonError as Error).message).not.toContain(secretReasonValue)

    const inconsistentEligible = {
      ...result.verdict,
      verdict: 'pre_existing_issue',
      commitEligible: true,
    }
    expect(() => assertSafeContinuityVerdict(inconsistentEligible)).toThrow(
      UnsafeVerdictExportError
    )
  })

  it('refuses to pass when fresh reload fails, sessionId repeats, or cache is used, never overwrites failed reload flags, and does not touch adapters/probe', async () => {
    const world = await buildSyntheticLegacyFixture('reload-latch')
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('reload_latch_1'),
      challenge: validChallenge('reload_latch_1'),
      probeObjectToken: validProbeObjectToken('reload_latch_1'),
      deviceMode: 'returning_device' as const,
    }

    const runner = world.createRunner()
    await runner.captureBefore(request)
    world.commitProtocolV2()

    world.adapterCallLog.length = 0
    world.probeCallLog.length = 0
    world.loaderFlags.freshSessionReload = false
    const first = await runner.verifyAfter(request)
    expect(first.verdict.verdict).toBe('incomplete')
    expect(first.verdict.commitEligible).toBe(false)
    expect(first.verdict.freshSessionReloadVerified).toBe(false)
    expect(first.verdict.reasons).toContain('fresh_session_reload_unverified')
    expect(world.adapterCallLog).toEqual([])
    expect(world.probeCallLog).toEqual([])

    world.loaderFlags.freshSessionReload = true
    const retry = await runner.verifyAfter(request)
    expect(retry.verdict.verdict).toBe('incomplete')
    expect(retry.verdict.commitEligible).toBe(false)
    expect(retry.verdict.freshSessionReloadVerified).toBe(false)
    expect(world.adapterCallLog).toEqual([])
    expect(world.probeCallLog).toEqual([])

    const reusedSessionWorld =
      await buildSyntheticLegacyFixture('reused-session-id')
    const reusedRunner = reusedSessionWorld.createRunner({
      loader: {
        loadFresh: async (context) => ({
          accountId: reusedSessionWorld.accountId,
          accountKey: new Uint8Array(reusedSessionWorld.currentKey),
          keyEpoch: reusedSessionWorld.keyEpoch,
          keyGeneration: reusedSessionWorld.keyGeneration,
          keyHistory: reusedSessionWorld.keyHistory,
          sessionId: 'same-static-session-id',
          sessionProtocolVersion: context.phase === 'before' ? 1 : 2,
          sessionAccepted: true,
          keyProvenance: 'device_keystore',
          usedCachedKey: false,
          freshSessionReload: true,
          freshKeyReload: true,
          plaintextCacheBypassed: true,
          floor: {
            ...reusedSessionWorld.floor,
            protocolFloor: context.phase === 'before' ? 1 : 2,
            committedProtocolFloor: context.phase === 'before' ? 1 : 2,
          },
        }),
      },
    })
    const reusedReq = {
      accountId: reusedSessionWorld.accountId,
      attemptId: validAttemptId('reused_sess_1'),
      challenge: validChallenge('reused_sess_1'),
      probeObjectToken: validProbeObjectToken('reused_sess_1'),
      deviceMode: 'returning_device' as const,
    }
    await reusedRunner.captureBefore(reusedReq)
    reusedSessionWorld.adapterCallLog.length = 0
    reusedSessionWorld.probeCallLog.length = 0
    const reusedRes = await reusedRunner.verifyAfter(reusedReq)
    expect(reusedRes.verdict.verdict).toBe('incomplete')
    expect(reusedRes.verdict.commitEligible).toBe(false)
    expect(reusedRes.verdict.freshSessionReloadVerified).toBe(false)
    expect(reusedSessionWorld.adapterCallLog).toEqual([])
    expect(reusedSessionWorld.probeCallLog).toEqual([])

    const cacheWorld = await buildSyntheticLegacyFixture('cache-bypass-check')
    const cacheRunner = cacheWorld.createRunner()
    const cacheReq = {
      accountId: cacheWorld.accountId,
      attemptId: validAttemptId('cache_hit_1'),
      challenge: validChallenge('cache_hit_1'),
      probeObjectToken: validProbeObjectToken('cache_hit_1'),
      deviceMode: 'returning_device' as const,
    }
    await cacheRunner.captureBefore(cacheReq)
    cacheWorld.commitProtocolV2()
    cacheWorld.adapterCallLog.length = 0
    cacheWorld.probeCallLog.length = 0
    cacheWorld.loaderFlags.plaintextCacheBypassed = false
    const cacheHit = await cacheRunner.verifyAfter(cacheReq)
    expect(cacheHit.verdict.verdict).toBe('fail')
    expect(cacheHit.verdict.commitEligible).toBe(false)
    expect(cacheHit.verdict.reasons).toContain('plaintext_cache_detected')
    expect(cacheWorld.adapterCallLog).toEqual([])
    expect(cacheWorld.probeCallLog).toEqual([])
  })

  it('refuses verification without complete baseline, never skips truncated domains on retry, and never passes when probe is skipped', async () => {
    const world = await buildSyntheticLegacyFixture('incomplete-checks')
    const request = {
      accountId: world.accountId,
      attemptId: validAttemptId('no_baseline_1'),
      challenge: validChallenge('no_baseline_1'),
      probeObjectToken: validProbeObjectToken('no_baseline_1'),
      deviceMode: 'returning_device' as const,
    }

    world.commitProtocolV2()
    const runner = world.createRunner()
    const withoutBefore = await runner.verifyAfter(request)
    expect(withoutBefore.verdict.verdict).toBe('incomplete')
    expect(withoutBefore.verdict.commitEligible).toBe(false)
    expect(withoutBefore.verdict.reasons).toContain('missing_before_baseline')
    expect(world.adapterCallLog).toEqual([])
    expect(world.probeCallLog).toEqual([])

    const truncatedWorld = await buildSyntheticLegacyFixture('truncated-retry')
    const truncReq = {
      accountId: truncatedWorld.accountId,
      attemptId: validAttemptId('truncated_sync_1'),
      challenge: validChallenge('truncated_sync_1'),
      probeObjectToken: validProbeObjectToken('truncated_sync_1'),
      deviceMode: 'returning_device' as const,
    }
    const truncatedRunner = truncatedWorld.createRunner({
      truncateSyncChanges: true,
    })
    const truncBefore = await truncatedRunner.captureBefore(truncReq)
    expect(truncBefore.ready).toBe(false)
    expect(truncBefore.baselineComplete).toBe(false)
    expect(truncBefore.beforeCommitted).toBe(false)
    expect(truncBefore.incompleteDomains).toContain('sync')

    truncatedWorld.commitProtocolV2()
    const postcommitRefused = await truncatedRunner.resume({
      ...truncReq,
      authoritativePhase: 'postcommit',
    })
    expect(postcommitRefused.phase).toBe('postcommit')
    if (postcommitRefused.phase === 'postcommit') {
      expect(postcommitRefused.after.verdict.verdict).toBe('incomplete')
      expect(postcommitRefused.after.verdict.commitEligible).toBe(false)
      expect(postcommitRefused.after.verdict.reasons).toContain(
        'incomplete_before_baseline'
      )
    }

    truncatedWorld.sessionState.sessionProtocolVersion = 1
    truncatedWorld.floor.protocolFloor = 1
    truncatedWorld.floor.committedProtocolFloor = 1
    truncatedWorld.syncSlots.clear()
    const fixedRunner = truncatedWorld.createRunner({
      truncateSyncChanges: false,
    })
    const precommitResumed = await fixedRunner.resume({
      ...truncReq,
      authoritativePhase: 'precommit',
    })
    expect(precommitResumed.phase).toBe('precommit')
    if (precommitResumed.phase === 'precommit') {
      expect(precommitResumed.before.ready).toBe(true)
      expect(precommitResumed.before.beforeCommitted).toBe(true)
    }

    truncatedWorld.commitProtocolV2()
    const afterClean = await fixedRunner.resume({
      ...truncReq,
      authoritativePhase: 'postcommit',
    })
    expect(afterClean.phase).toBe('postcommit')
    if (afterClean.phase === 'postcommit') {
      expect(afterClean.after.verdict.verdict).toBe('pass')
      expect(afterClean.after.verdict.commitEligible).toBe(true)
    }

    const noProbeWorld = await buildSyntheticLegacyFixture('no-probe-check')
    const noProbeRunner = noProbeWorld.createRunner()
    const noProbeReq = {
      accountId: noProbeWorld.accountId,
      attemptId: validAttemptId('no_probe_1'),
      challenge: validChallenge('no_probe_1'),
      probeObjectToken: validProbeObjectToken('no_probe_1'),
      deviceMode: 'returning_device' as const,
    }
    await noProbeRunner.captureBefore(noProbeReq)
    noProbeWorld.commitProtocolV2()
    const noProbe = await noProbeRunner.verifyAfter(noProbeReq, {
      runProbe: false,
    })
    expect(noProbe.verdict.verdict).toBe('incomplete')
    expect(noProbe.verdict.commitEligible).toBe(false)
    expect(noProbe.verdict.reasons).toContain('probe_incomplete')
  })
})

describe('adapter contract and edge-case regressions', () => {
  it('preserves multi-page shared-space truncation, rejects unverified space keys, tracks orphaned peer links, and validates member records', async () => {
    const rand = createDeterministicRandom('shared-adapter-regressions')
    const accountKey = rand(32)
    const spaceId1 = newSpaceId(rand)
    const spaceId2 = newSpaceId(rand)
    const [firstId, secondId] = [spaceId1, spaceId2].sort()
    const member1 = deriveSpaceMember(accountKey, firstId)
    const member2 = deriveSpaceMember(accountKey, secondId)
    const key1 = newSpaceKey(rand)
    const key2 = newSpaceKey(rand)

    const unverifiedSpace = {
      spaceId: firstId,
      truncated: true,
      pages: [
        {
          mode: null,
          scoped: null,
          seq: 1,
          epoch: 1,
          wrap: wrapSpaceKey(
            key1,
            member1.dhPub,
            { spaceId: firstId, epoch: 1, memberId: member1.memberId },
            { ephemeral: rand(32), nonce: rand(24) }
          ),
          ownerId: member1.memberId,
          members: [
            {
              memberId: member1.memberId,
              dhPub: member1.dhPub,
              joinedAt: 1000,
            },
          ],
          invites: [],
          rekeyNeeded: false,
          records: [
            {
              recordId: 'trip-1',
              epoch: 1,
              stamp: 1000,
              deleted: false,
              seq: 1,
              blob: sealRecord(
                key1,
                {
                  spaceId: firstId,
                  epoch: 1,
                  recordId: 'trip-1',
                  deleted: false,
                  stamp: 1000,
                },
                { kind: 'trip', data: { miles: 5 } },
                rand(24)
              ),
            },
          ],
          more: false,
          cursor: 1,
        },
      ],
    }

    const peerRoot = rand(32)
    const orphanLinkId = newLinkId(rand)
    const orphanLinkCreds = deriveLinkCredentials(
      deriveLinkSecret(peerRoot, secondId, orphanLinkId)
    )
    const badMemberRecord = {
      recordId: memberRecordId(member2.memberId),
      epoch: 1,
      stamp: 1000,
      deleted: false,
      seq: 1,
      blob: sealRecord(
        key2,
        {
          spaceId: secondId,
          epoch: 1,
          recordId: memberRecordId(member2.memberId),
          deleted: false,
          stamp: 1000,
        },
        { kind: 'member', data: { invalid: true } },
        rand(24)
      ),
    }
    const orphanPeerLinkRecord = {
      recordId: guestKeysRecordId(orphanLinkId),
      epoch: 1,
      stamp: 1001,
      deleted: false,
      seq: 2,
      blob: sealRecordWithKey(
        orphanLinkCreds.linkKey,
        {
          spaceId: secondId,
          epoch: 1,
          recordId: guestKeysRecordId(orphanLinkId),
          deleted: false,
          stamp: 1001,
        },
        { kind: 'linkKeys', data: { scopes: {} } },
        rand(24)
      ),
    }
    const trustedSpace = {
      spaceId: secondId,
      trustedEpochKeys: { 1: new Uint8Array(key2) },
      pages: [
        {
          mode: 'scoped' as const,
          scoped: {
            members: [
              {
                memberId: member2.memberId,
                dhPub: member2.dhPub,
                joinedAt: 1000,
                scopes: null,
                invitedBy: null,
              },
            ],
            invites: [],
            holders: [],
            links: [],
          },
          seq: 2,
          epoch: 1,
          wrap: wrapSpaceKey(
            key2,
            member2.dhPub,
            { spaceId: secondId, epoch: 1, memberId: member2.memberId },
            { ephemeral: rand(32), nonce: rand(24) }
          ),
          ownerId: member2.memberId,
          members: [
            {
              memberId: member2.memberId,
              dhPub: member2.dhPub,
              joinedAt: 1000,
            },
          ],
          invites: [],
          rekeyNeeded: false,
          records: [badMemberRecord, orphanPeerLinkRecord],
          more: false,
          cursor: 2,
        },
      ],
    }

    const adapter = createSharedDataContinuityAdapter({
      pageSize: 1,
      readSpaces: async () => [unverifiedSpace, trustedSpace],
    })
    const baseCtx = {
      accountId: 'acct-shared-1',
      accountKey,
      keyEpoch: 1,
      keyHistory: null,
      phase: 'before' as const,
      deviceMode: 'returning_device' as const,
      existingItems: [],
    }

    const page1 = await adapter.capture({ ...baseCtx, cursor: null })
    expect(page1.done).toBe(false)
    expect(page1.nextCursor).not.toBeNull()
    expect(page1.items).toEqual([])
    const fullSpace = await createSharedDataContinuityAdapter({
      readSpaces: async () => [{ ...unverifiedSpace, truncated: false }],
    }).capture({ ...baseCtx, cursor: null })
    expect(fullSpace.done).toBe(true)
    const unverifiedTrip = fullSpace.items.find(
      (i) => i.itemId === `shared:record:${firstId}:trip-1`
    )
    const unverifiedPerm = fullSpace.items.find(
      (i) => i.itemId === `shared:permissions:${firstId}`
    )
    expect(unverifiedTrip?.status).toBe('unreadable')
    expect(unverifiedTrip?.unreadableReason).toBe('key')
    expect(unverifiedPerm?.status).toBe('unreadable')
    expect(unverifiedPerm?.unreadableReason).toBe('key')

    const page2 = await adapter.capture({
      ...baseCtx,
      cursor: page1.nextCursor,
    })
    expect(page2.done).toBe(false)
    expect(page2.nextCursor).toBe('truncated')

    const orphanItem = page2.items.find(
      (i) =>
        i.itemId ===
        `shared:record:${secondId}:${orphanPeerLinkRecord.recordId}`
    )
    expect(orphanItem?.status).toBe('readable')
    expect(orphanItem?.keySource).toBe('none')

    const badMemberItem = page2.items.find(
      (i) =>
        i.itemId === `shared:record:${secondId}:${badMemberRecord.recordId}`
    )
    expect(badMemberItem?.status).toBe('unreadable')
    expect(badMemberItem?.unreadableReason).toBe('contents')
  })

  it('separates remote vs sealed photo namespaces, handles 404/disabled responses, and does not hide missing remote photos with local copies', async () => {
    const rand = createDeterministicRandom('photo-adapter-regressions')
    const accountId = toB64u(rand(16))
    const accountKey = rand(32)
    const photoKeys = derivePhotoKeys(accountKey)
    const sharedFile = filenameForContact(
      '11111111-2222-4333-8444-555555555555',
      'rev1'
    )
    const missingRemoteFile = filenameForContact(
      '22222222-2222-4333-8444-555555555555',
      'rev1'
    )
    const r2GoneFile = filenameForContact(
      '33333333-2222-4333-8444-555555555555',
      'rev1'
    )

    const pName1 = photoName(photoKeys.nameKey, sharedFile)
    const pMeta1 = sealPhotoMeta(
      photoKeys.photoKey,
      sharedFile,
      { accountId, name: pName1 },
      rand(24)
    )
    const pNameGone = photoName(photoKeys.nameKey, r2GoneFile)
    const pMetaGone = sealPhotoMeta(
      photoKeys.photoKey,
      r2GoneFile,
      { accountId, name: pNameGone },
      rand(24)
    )

    const sealedMiddle = sealPhotoName(photoKeys, photoMiddle(sharedFile)!)!
    const sealedBlob = await sealPhotoBytes(
      photoKeys,
      sharedFile,
      new Uint8Array([1, 2, 3, 4]),
      rand(24)
    )

    const adapter = createPhotoContinuityAdapter({
      reader: {
        list: async () => ({
          photos: [
            {
              name: pName1,
              size: 40,
              sha256: 'sha-corrupt',
              createdAt: 1000,
              meta: pMeta1,
            },
            {
              name: pNameGone,
              size: 40,
              sha256: 'sha-gone',
              createdAt: 1001,
              meta: pMetaGone,
            },
          ],
          cursor: null,
        }),
        get: async (name) => {
          if (name === pNameGone) {
            throw new HttpError('client', 404, 'not_found')
          }
          return { blob: new Uint8Array([1, ...rand(48)]) }
        },
      },
      sealedPhotos: async () => [
        {
          sealedName: sealedPhotoNameFor(sealedMiddle),
          revision: 'sealed-1',
          modifiedAt: 1002,
          blob: sealedBlob,
        },
      ],
      localUnsyncedPhotos: async () => [
        {
          filename: missingRemoteFile,
          revision: 'local-1',
          updatedAt: 1003,
          bytes: new Uint8Array([9, 8, 7]),
        },
      ],
      expectedAttachmentFilenames: async () => [sharedFile, missingRemoteFile],
    })

    const ctx = {
      accountId,
      accountKey,
      keyEpoch: 0,
      keyHistory: null,
      phase: 'before' as const,
      deviceMode: 'returning_device' as const,
      existingItems: [],
    }
    const p1 = await adapter.capture({ ...ctx, cursor: null })
    expect(p1.done).toBe(false)
    const p2 = await adapter.capture({
      ...ctx,
      cursor: p1.nextCursor,
      existingItems: p1.items,
    })
    expect(p2.done).toBe(true)

    const all = [...p1.items, ...p2.items]
    const remoteShared = all.find(
      (i) => i.itemId === `photo:file:${sharedFile}`
    )
    const sealedShared = all.find(
      (i) => i.itemId === `photo:sealed:${sharedFile}`
    )
    const goneItem = all.find((i) => i.itemId === `photo:file:${r2GoneFile}`)
    const missingRemote = all.find(
      (i) => i.itemId === `photo:file:${missingRemoteFile}`
    )

    expect(remoteShared?.status).toBe('unreadable')
    expect(sealedShared?.status).toBe('readable')
    expect(goneItem?.status).toBe('missing')
    expect(goneItem?.unreadableReason).toBe('not_found')
    expect(missingRemote).toBeUndefined()
    expect(
      all.find((i) => i.itemId === `photo:local-unsynced:${missingRemoteFile}`)
        ?.status
    ).toBe('readable')

    const emptyPhotosAdapter = createPhotoContinuityAdapter({
      reader: {
        list: async () => ({ photos: [], cursor: null }),
        get: async () => ({ blob: new Uint8Array(0) }),
      },
      localUnsyncedPhotos: async () => [
        {
          filename: missingRemoteFile,
          revision: 'local-1',
          updatedAt: 1003,
          bytes: new Uint8Array([9, 8, 7]),
        },
      ],
    })
    const dis1 = await emptyPhotosAdapter.capture({ ...ctx, cursor: null })
    const dis2 = await emptyPhotosAdapter.capture({
      ...ctx,
      cursor: dis1.nextCursor,
      existingItems: dis1.items,
    })
    expect(dis2.done).toBe(true)
    expect(
      dis2.items.some(
        (i) => i.itemId === `photo:local-unsynced:${missingRemoteFile}`
      )
    ).toBe(true)
  })

  it('uses bearer inventory routes and rejects malformed entries and pagination fields', async () => {
    const rand = createDeterministicRandom('bearer-adapters')
    const ctx = {
      accountId: toB64u(rand(16)),
      accountKey: rand(32),
      keyHistory: null,
      keyEpoch: 0,
      deviceMode: 'returning_device' as const,
      phase: 'after' as const,
      cursor: null,
      existingItems: [],
    }
    const calls: string[] = []
    const pages: Record<string, unknown> = {
      'backup/list': { slots: [] },
      'sync/list': { slots: [], seq: 0 },
      'sync/changes/list': { slots: [], sequence: 0, changes: [], more: false },
      'sync/photos/list': { photos: [], cursor: null },
    }
    const bearer = (): BearerAccountOptions => ({
      baseUrl: 'https://continuity.invalid',
      authorize: (run) => run('Bearer synthetic-session'),
      fetchImpl: async (url, options) => {
        const path = String(url).split('/accounts/v1/')[1]
        calls.push(path)
        expect(new Headers(options?.headers).get('authorization')).toBe(
          'Bearer synthetic-session'
        )
        expect(options?.method).toBe('POST')
        return Response.json({ ok: true, ...(pages[path] as object) })
      },
    })
    const backup = createBackupContinuityAdapter({ bearer })
    const sync = createSyncContinuityAdapter({ bearer })
    const photos = createPhotoContinuityAdapter({ bearer })
    expect((await backup.capture(ctx)).done).toBe(true)
    const first = await sync.capture(ctx)
    expect(first.done).toBe(false)
    const changes = { ...ctx, cursor: first.nextCursor }
    expect((await sync.capture(changes)).done).toBe(true)
    expect((await photos.capture(ctx)).done).toBe(true)
    expect(calls).toEqual(Object.keys(pages))
    pages['sync/list'] = { slots: [{}], seq: 1 }
    pages['sync/changes/list'] = {
      slots: [],
      sequence: 1,
      changes: [],
      more: 0,
    }
    pages['sync/photos/list'] = { photos: [{}], cursor: null }
    await expect(sync.capture(ctx)).rejects.toMatchObject({
      serverCode: 'unexpected_response',
    })
    await expect(sync.capture(changes)).rejects.toMatchObject({
      serverCode: 'unexpected_response',
    })
    await expect(photos.capture(ctx)).rejects.toMatchObject({
      serverCode: 'unexpected_response',
    })
    pages['sync/photos/list'] = { photos: [], cursor: 1 }
    await expect(photos.capture(ctx)).rejects.toMatchObject({
      serverCode: 'unexpected_response',
    })
  })

  it('refuses unavailable or inaccessible inventory on the first and subsequent pages', async () => {
    const rand = createDeterministicRandom('sync-outage')
    const ctx = {
      accountId: toB64u(rand(16)),
      accountKey: rand(32),
      keyHistory: null,
      keyEpoch: 0,
      deviceMode: 'returning_device' as const,
      phase: 'before' as const,
      existingItems: [],
    }
    for (const error of [
      new HttpError('server', 503, 'disabled'),
      new HttpError('server', 503, 'changes_disabled'),
      new HttpError('server', 503, 'photos_disabled'),
      new HttpError('client', 403, 'supporter_required'),
    ]) {
      const refuse = async () => {
        throw error
      }
      const sync = createSyncContinuityAdapter({
        reader: { listSlots: refuse, getSlot: refuse, listChanges: refuse },
      })
      const photos = createPhotoContinuityAdapter({
        reader: { list: refuse, get: refuse },
      })
      await expect(sync.capture({ ...ctx, cursor: null })).rejects.toBe(error)
      await expect(photos.capture({ ...ctx, cursor: null })).rejects.toBe(error)
      await expect(
        sync.capture({ ...ctx, cursor: 'v1:slots:slot0123' })
      ).rejects.toBe(error)
      await expect(
        sync.capture({ ...ctx, cursor: 'v1:changes:1' })
      ).rejects.toBe(error)
      await expect(photos.capture({ ...ctx, cursor: 'page2' })).rejects.toBe(
        error
      )
    }
  })

  it('paginates sync changes past maxChangePages, handles disabled/404 responses, checks sealed format and history keySource, and handles backup 404', async () => {
    const rand = createDeterministicRandom('sync-backup-regressions')
    const accountId = toB64u(rand(16))
    const oldKey = rand(32)
    const currentKey = rand(32)
    const keyHistory = appendKeyHistory(null, keyHistoryEntry(oldKey, 0, 500))
    const syncKey = deriveSyncKey(currentKey)
    const seenChangeCallers: string[] = []
    const changes = Array.from({ length: 5 }, (_, idx) => {
      const changeId = newChangeId(rand)
      const blob = sealChange(
        syncKey,
        { idx },
        { accountId, slotId: 'liveDeviceSlot01', changeId },
        rand(24)
      )
      return {
        sequence: idx + 1,
        slotId: 'liveDeviceSlot01',
        changeId,
        createdAt: 1000 + idx,
        blob: toB64u(blob),
      }
    })

    const histSnapBlob = sealSnapshot(
      deriveSyncKey(oldKey),
      'witness-work-hist.json',
      { version: 1 },
      { deviceName: 'Old Device', platform: 'ios', createdAt: 900 },
      rand(24)
    )
    const newerEnvelopeJson = JSON.stringify({
      version: Number.MAX_SAFE_INTEGER,
      sealed: SEALED_FORMAT + 1,
      key: sealKeyId(syncKey),
      blob: toB64u(histSnapBlob),
    })

    const syncAdapter = createSyncContinuityAdapter({
      maxChangePages: 2,
      observerSlotId: 'liveDeviceSlot01',
      reader: {
        listSlots: async () => ({
          seq: 5,
          slots: [
            {
              slotId: 'liveDeviceSlot01',
              etag: 'e1',
              size: 10,
              updatedAt: 1000,
              platform: 'ios',
              live: true,
              ended: false,
            },
          ],
        }),
        getSlot: async () => {
          throw new HttpError('client', 404, 'not_found')
        },
        listChanges: async (callerSlotId, afterSequence) => {
          seenChangeCallers.push(callerSlotId)
          const remaining = changes.filter((c) => c.sequence > afterSequence)
          const batch = remaining.slice(0, 1)
          return {
            sequence: 5,
            slots: [],
            changes: batch,
            more: remaining.length > 1,
            snapshotReaders: false,
            requestedAt: null,
            photos: true,
          }
        },
      },
      sealedSnapshots: async () => [
        {
          filename: sealedSnapshotName('witness-work-hist.json'),
          revision: 'hist-1',
          modifiedAt: 900,
          blob: histSnapBlob,
        },
        {
          filename: sealedSnapshotName('witness-work-newer.json'),
          revision: 'newer-1',
          modifiedAt: 950,
          envelopeJson: newerEnvelopeJson,
        },
      ],
    })

    let cursor: string | null = null
    let done = false
    const syncItems = []
    let pages = 0
    while (!done && pages < 10) {
      pages += 1
      const page = await syncAdapter.capture({
        accountId,
        accountKey: currentKey,
        keyEpoch: 1,
        keyHistory,
        phase: 'before',
        deviceMode: 'returning_device',
        cursor,
        existingItems: syncItems,
      })
      syncItems.push(...page.items)
      cursor = page.nextCursor
      done = page.done
    }

    expect(done).toBe(true)
    expect(
      seenChangeCallers.every((id) => id === CONTINUITY_OBSERVER_SLOT_ID)
    ).toBe(true)
    expect(
      syncItems.filter((i) => i.itemId.startsWith('sync:change:'))
    ).toHaveLength(5)
    const missingSlot = syncItems.find(
      (i) => i.itemId === 'sync:slot:liveDeviceSlot01'
    )
    expect(missingSlot?.status).toBe('missing')
    expect(missingSlot?.unreadableReason).toBe('not_found')

    const histSnap = syncItems.find(
      (i) => i.itemId === 'sync:sealed:witness-work-hist.json'
    )
    expect(histSnap?.status).toBe('readable')
    expect(histSnap?.keySource).toBe('history')

    const newerSnap = syncItems.find(
      (i) => i.itemId === 'sync:sealed:witness-work-newer.json'
    )
    expect(newerSnap?.status).toBe('unreadable')
    expect(newerSnap?.unreadableReason).toBe('newer')

    const emptySlotsAdapter = createSyncContinuityAdapter({
      reader: {
        listSlots: async () => ({ slots: [], seq: 0 }),
        getSlot: async () => new Uint8Array(0),
      },
      localUnsyncedEdits: async () => [
        { editId: 'ed-1', revision: 'r1', updatedAt: 1000, value: { a: 1 } },
      ],
    })
    const d1 = await emptySlotsAdapter.capture({
      accountId,
      accountKey: currentKey,
      keyEpoch: 1,
      keyHistory,
      phase: 'before',
      deviceMode: 'returning_device',
      cursor: null,
      existingItems: [],
    })
    const d2 = await emptySlotsAdapter.capture({
      accountId,
      accountKey: currentKey,
      keyEpoch: 1,
      keyHistory,
      phase: 'before',
      deviceMode: 'returning_device',
      cursor: d1.nextCursor,
      existingItems: d1.items,
    })
    expect(d2.done).toBe(true)
    expect(d2.items.some((i) => i.itemId === 'sync:local-unsynced:ed-1')).toBe(
      true
    )

    const backupAdapter = createBackupContinuityAdapter({
      slots: {
        list: async () => [
          { slotId: 'missingBackupSlot1', size: 120, uploadedAt: 1000 },
        ],
        get: async () => {
          throw new HttpError('client', 404, 'not_found')
        },
      },
    })
    const bPage = await backupAdapter.capture({
      accountId,
      accountKey: currentKey,
      keyEpoch: 1,
      keyHistory,
      phase: 'before',
      deviceMode: 'returning_device',
      cursor: null,
      existingItems: [],
    })
    expect(bPage.done).toBe(true)
    expect(bPage.items[0].status).toBe('missing')
    expect(bPage.items[0].unreadableReason).toBe('not_found')
  })
})
