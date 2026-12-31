import { describe, expect, it } from 'vitest'
import { fromB64u, toB64u, utf8 } from '@/lib/bytes'
import {
  checkpointStorageKey,
  computeBeforeBaselineSeal,
  ContinuityCheckpointError,
  createEncryptedCheckpointRepository,
  createInitialCheckpoint,
  createMemoryCheckpointStore,
  openCheckpoint,
  sealCheckpoint,
} from '@/lib/serverAccount/continuity/checkpoint'
import {
  deriveCheckpointKey,
  localKeyIdentityDigest,
  localValueDigest,
  sealEnvelope,
} from '@/lib/serverAccount/continuity/crypto'
import {
  createDeterministicRandom,
  validAttemptId,
  validChallenge,
  validProbeObjectToken,
} from '@/lib/serverAccount/continuity/testing/syntheticFixtures'
import {
  CONTINUITY_DOMAINS,
  CONTINUITY_SCHEMA_VERSION,
  type ContinuityAttemptBinding,
  type ContinuityBaselineHandoffMetadata,
  type ContinuityCheckpointState,
  type ContinuityDeviceMode,
  type ContinuityHandoffLineageEntry,
  type ContinuityPendingHandoff,
  MAX_HANDOFF_LINEAGE_DEPTH,
} from '@/lib/serverAccount/continuity/types'

function makeCanonicalIdFactory(seed: string) {
  const rand = createDeterministicRandom(seed)
  return {
    bytes: (length: number) => rand(length),
    accountId: () => toB64u(rand(16)),
    attemptId: () => toB64u(rand(16)),
    challenge: () => toB64u(rand(24)),
    probeObjectToken: () => toB64u(rand(16)),
    binding: (): ContinuityAttemptBinding => ({
      attemptId: toB64u(rand(16)),
      challenge: toB64u(rand(24)),
      probeObjectToken: toB64u(rand(16)),
    }),
  }
}

function makeCommittedSourceState(input: {
  accountId: string
  accountKey: Uint8Array
  binding: ContinuityAttemptBinding
  deviceMode?: ContinuityDeviceMode
  stage?: ContinuityCheckpointState['stage']
  keyEpoch?: number
  keyGeneration?: number
  now?: number
  baselineHandoff?: ContinuityBaselineHandoffMetadata | null
}): ContinuityCheckpointState {
  const now = input.now ?? 1_750_000_000_000
  const keyEpoch = input.keyEpoch ?? 2
  const keyGeneration = input.keyGeneration ?? 3
  const state = createInitialCheckpoint({
    accountId: input.accountId,
    attemptId: input.binding.attemptId,
    challenge: input.binding.challenge,
    probeObjectToken: input.binding.probeObjectToken,
    deviceMode: input.deviceMode ?? 'returning_device',
    now,
  })
  const floor = {
    keyEpoch,
    keyGeneration,
    protocolFloor: 1,
    committedProtocolFloor: 1,
    serverMode: 'dual_or_current' as const,
  }
  state.stage = input.stage ?? 'after'
  state.beforeCommitted = true
  state.beforeFloor = { ...floor }
  state.beforeBinding = {
    accountId: input.accountId,
    keyEpoch,
    keyGeneration,
    keyIdentityDigest: localKeyIdentityDigest(input.accountKey),
    sessionProtocolVersion: 1,
    sessionAccepted: true,
    floor: { ...floor },
  }
  for (const domain of CONTINUITY_DOMAINS) {
    state.before[domain] = {
      domain,
      status: 'complete',
      cursor: null,
      truncated: false,
      items: [
        {
          itemId: `${domain}-item-1`,
          domain,
          kind: domain === 'recovery' ? 'credential' : 'content',
          scope: 'remote',
          revision: 'rev-1',
          revisionOrder: 1,
          status: 'readable',
          contentDigest: `digest-${domain}-1`,
          ciphertextDigest: `cipher-${domain}-1`,
        },
      ],
      completedAt: now,
      errorCode: null,
    }
  }
  state.reloadAudit.beforeReloadCount = 1
  state.reloadAudit.beforeSessionId = 'synthetic-session-before-1'
  state.reloadAudit.seenSessionIds = ['synthetic-session-before-1']
  state.baselineHandoff = input.baselineHandoff ?? null
  state.beforeBaselineSeal = computeBeforeBaselineSeal(state)
  return state
}

function bindingOf(state: ContinuityCheckpointState) {
  return {
    accountId: state.accountId,
    attemptId: state.attemptId,
    challenge: state.challenge,
    probeObjectToken: state.probeObjectToken,
    migrationVersion: state.migrationVersion,
  }
}

function sealAndOpen(
  accountKey: Uint8Array,
  state: unknown,
  expected: ReturnType<typeof bindingOf>,
  nonce: Uint8Array
): ContinuityCheckpointState {
  const sealed = sealCheckpoint(
    accountKey,
    state as ContinuityCheckpointState,
    nonce
  )
  return openCheckpoint(accountKey, sealed, expected)
}

function expectFormatError(fn: () => unknown) {
  let thrown: unknown = null
  try {
    fn()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(ContinuityCheckpointError)
  expect((thrown as ContinuityCheckpointError).problem).toBe('format')
}

function expectDecryptError(fn: () => unknown) {
  let thrown: unknown = null
  try {
    fn()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(ContinuityCheckpointError)
  expect((thrown as ContinuityCheckpointError).problem).toBe('decrypt')
}

describe('continuity checkpoint pendingHandoff and skippedAttemptIds bindings', () => {
  it('roundtrips pendingHandoff inside the authenticated envelope without plaintext leakage or baseline seal drift across retries', async () => {
    const ids = makeCanonicalIdFactory('pending-roundtrip')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const sourceBinding = ids.binding()
    const destBinding1 = ids.binding()
    const destBinding2 = ids.binding()
    const skippedOrdered = [ids.attemptId(), ids.attemptId(), ids.attemptId()]
    skippedOrdered.sort().reverse()
    const retrySkipped = [skippedOrdered[2], ids.attemptId(), skippedOrdered[0]]

    const sourceState = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: sourceBinding,
      keyEpoch: 2,
      keyGeneration: 3,
    })
    const originalSeal = sourceState.beforeBaselineSeal!
    expect('pendingHandoff' in sourceState).toBe(false)

    const store = createMemoryCheckpointStore()
    const repo = createEncryptedCheckpointRepository({
      store,
      randomBytes: ids.bytes,
    })

    const pending1: ContinuityPendingHandoff = {
      destination: destBinding1,
      skippedAttemptIds: [...skippedOrdered],
      sourceBeforeBaselineSeal: originalSeal,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
    }
    const withPending1: ContinuityCheckpointState = {
      ...sourceState,
      pendingHandoff: pending1,
    }

    expect(computeBeforeBaselineSeal(withPending1)).toBe(originalSeal)

    await repo.save(accountKey, withPending1)

    const rawEntries = store.rawEntries()
    const rawKeys = Object.keys(rawEntries)
    expect(rawKeys).toEqual([
      checkpointStorageKey(accountId, sourceBinding.attemptId),
    ])
    const ciphertext = rawEntries[rawKeys[0]]
    expect(ciphertext).not.toContain(destBinding1.attemptId)
    expect(ciphertext).not.toContain(destBinding1.challenge)
    expect(ciphertext).not.toContain(destBinding1.probeObjectToken)
    expect(ciphertext).not.toContain(originalSeal)
    for (const skippedId of skippedOrdered) {
      expect(ciphertext).not.toContain(skippedId)
    }

    const loaded1 = await repo.load(accountKey, bindingOf(sourceState))
    expect(loaded1).toEqual(withPending1)
    expect(loaded1?.pendingHandoff?.skippedAttemptIds).toEqual(skippedOrdered)
    expect(computeBeforeBaselineSeal(loaded1!)).toBe(originalSeal)

    const withPending2: ContinuityCheckpointState = {
      ...loaded1!,
      pendingHandoff: {
        destination: destBinding2,
        skippedAttemptIds: [...retrySkipped],
        sourceBeforeBaselineSeal: originalSeal,
        targetKeyEpoch: Number.MAX_SAFE_INTEGER,
        targetKeyGeneration: Number.MAX_SAFE_INTEGER,
      },
    }
    expect(computeBeforeBaselineSeal(withPending2)).toBe(originalSeal)

    await repo.save(accountKey, withPending2)
    const loaded2 = await repo.load(accountKey, bindingOf(sourceState))
    expect(loaded2).toEqual(withPending2)
    expect(loaded2?.pendingHandoff?.skippedAttemptIds).toEqual(retrySkipped)
    expect(computeBeforeBaselineSeal(loaded2!)).toBe(originalSeal)

    const clearedPending: ContinuityCheckpointState = { ...loaded2! }
    delete clearedPending.pendingHandoff
    expect(computeBeforeBaselineSeal(clearedPending)).toBe(originalSeal)
    await repo.save(accountKey, clearedPending)
    const loadedCleared = await repo.load(accountKey, bindingOf(sourceState))
    expect('pendingHandoff' in loadedCleared!).toBe(false)
    expect(computeBeforeBaselineSeal(loadedCleared!)).toBe(originalSeal)
  })

  it('roundtrips multi-hop baselineHandoff and lineage entry skippedAttemptIds alongside pendingHandoff and supports legacy source IDs', () => {
    const ids = makeCanonicalIdFactory('multihop-roundtrip')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const origin = ids.binding()
    const hop1 = ids.binding()
    const hop2 = ids.binding()
    const dest = ids.binding()
    const gap1 = [ids.attemptId(), ids.attemptId()]
    gap1.sort().reverse()
    const gap2 = [ids.attemptId(), ids.attemptId(), ids.attemptId()]
    gap2.sort().reverse()
    const pendingGap = [ids.attemptId(), ids.attemptId()]
    pendingGap.sort().reverse()

    const baselineHandoff: ContinuityBaselineHandoffMetadata = {
      originAttemptId: origin.attemptId,
      originBeforeBaselineSeal: 'origin-seal-v1',
      sourceAttemptId: hop1.attemptId,
      sourceChallenge: hop1.challenge,
      sourceProbeObjectToken: hop1.probeObjectToken,
      sourceBeforeBaselineSeal: 'hop1-seal-v1',
      lineage: [
        {
          attemptId: origin.attemptId,
          challenge: origin.challenge,
          probeObjectToken: origin.probeObjectToken,
        },
        {
          attemptId: hop1.attemptId,
          challenge: hop1.challenge,
          probeObjectToken: hop1.probeObjectToken,
          skippedAttemptIds: [...gap1],
        },
      ],
      skippedAttemptIds: [...gap2],
      handedOffAt: 1_750_000_001_000,
      targetKeyEpoch: 3,
      targetKeyGeneration: 4,
      stickyIncidentPresent: true,
      stickyIncidentCount: 2,
    }

    const state = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: hop2,
      keyEpoch: 2,
      keyGeneration: 3,
      stage: 'complete',
      baselineHandoff,
    })
    const stateWithPending: ContinuityCheckpointState = {
      ...state,
      pendingHandoff: {
        destination: dest,
        skippedAttemptIds: [...pendingGap],
        sourceBeforeBaselineSeal: state.beforeBaselineSeal!,
        targetKeyEpoch: 4,
        targetKeyGeneration: 5,
      },
    }

    const opened = sealAndOpen(
      accountKey,
      stateWithPending,
      bindingOf(stateWithPending),
      ids.bytes(24)
    )
    expect(opened).toEqual(stateWithPending)
    expect(opened.baselineHandoff?.lineage[1].skippedAttemptIds).toEqual(gap1)
    expect(opened.baselineHandoff?.skippedAttemptIds).toEqual(gap2)
    expect(opened.pendingHandoff?.skippedAttemptIds).toEqual(pendingGap)

    const legacySourceState = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: {
        attemptId: validAttemptId('legacy_src_1'),
        challenge: validChallenge('legacy_src_1'),
        probeObjectToken: validProbeObjectToken('legacy_src_1'),
      },
      deviceMode: 'clean_device_restore',
      stage: 'probe',
      keyEpoch: 0,
      keyGeneration: 1,
    })
    const legacySourceWithPending: ContinuityCheckpointState = {
      ...legacySourceState,
      pendingHandoff: {
        destination: ids.binding(),
        skippedAttemptIds: [],
        sourceBeforeBaselineSeal: legacySourceState.beforeBaselineSeal!,
        targetKeyEpoch: 0,
        targetKeyGeneration: 1,
      },
    }
    const openedLegacySource = sealAndOpen(
      accountKey,
      legacySourceWithPending,
      bindingOf(legacySourceWithPending),
      ids.bytes(24)
    )
    expect(openedLegacySource).toEqual(legacySourceWithPending)
  })

  it('preserves exact historical beforeBaselineSeal digests for absent vs empty skippedAttemptIds and binds non-empty ordered skipped IDs', () => {
    const ids = makeCanonicalIdFactory('digest-compat')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const origin = ids.binding()
    const hop1 = ids.binding()
    const current = ids.binding()

    const noHandoffState = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: origin,
    })
    const expectedLegacyNoHandoffDigest = localValueDigest(
      'continuity:before-baseline-seal',
      {
        v: noHandoffState.v,
        migrationVersion: noHandoffState.migrationVersion,
        accountId: noHandoffState.accountId,
        attemptId: noHandoffState.attemptId,
        challenge: noHandoffState.challenge,
        probeObjectToken: noHandoffState.probeObjectToken,
        deviceMode: noHandoffState.deviceMode,
        beforeBinding: noHandoffState.beforeBinding,
        beforeFloor: noHandoffState.beforeFloor,
        before: noHandoffState.before,
      }
    )
    expect(computeBeforeBaselineSeal(noHandoffState)).toBe(
      expectedLegacyNoHandoffDigest
    )

    const legacyHandoff: ContinuityBaselineHandoffMetadata = {
      originAttemptId: origin.attemptId,
      originBeforeBaselineSeal: 'origin-seal',
      sourceAttemptId: hop1.attemptId,
      sourceChallenge: hop1.challenge,
      sourceProbeObjectToken: hop1.probeObjectToken,
      sourceBeforeBaselineSeal: 'hop1-seal',
      lineage: [
        {
          attemptId: origin.attemptId,
          challenge: origin.challenge,
          probeObjectToken: origin.probeObjectToken,
        },
        {
          attemptId: hop1.attemptId,
          challenge: hop1.challenge,
          probeObjectToken: hop1.probeObjectToken,
        },
      ],
      handedOffAt: 1_750_000_002_000,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
      stickyIncidentPresent: false,
      stickyIncidentCount: 0,
    }

    const absentState = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: current,
      baselineHandoff: legacyHandoff,
    })
    const expectedHistoricalHandoffDigest = localValueDigest(
      'continuity:before-baseline-seal',
      {
        v: absentState.v,
        migrationVersion: absentState.migrationVersion,
        accountId: absentState.accountId,
        attemptId: absentState.attemptId,
        challenge: absentState.challenge,
        probeObjectToken: absentState.probeObjectToken,
        deviceMode: absentState.deviceMode,
        beforeBinding: absentState.beforeBinding,
        beforeFloor: absentState.beforeFloor,
        before: absentState.before,
        baselineHandoff: {
          originAttemptId: legacyHandoff.originAttemptId,
          originBeforeBaselineSeal: legacyHandoff.originBeforeBaselineSeal,
          sourceAttemptId: legacyHandoff.sourceAttemptId,
          sourceChallenge: legacyHandoff.sourceChallenge,
          sourceProbeObjectToken: legacyHandoff.sourceProbeObjectToken,
          sourceBeforeBaselineSeal: legacyHandoff.sourceBeforeBaselineSeal,
          lineage: legacyHandoff.lineage,
          handedOffAt: legacyHandoff.handedOffAt,
          targetKeyEpoch: legacyHandoff.targetKeyEpoch,
          targetKeyGeneration: legacyHandoff.targetKeyGeneration,
        },
      }
    )

    const absentSeal = computeBeforeBaselineSeal(absentState)
    expect(absentSeal).toBe(expectedHistoricalHandoffDigest)

    const emptyArraysState: ContinuityCheckpointState = {
      ...absentState,
      baselineHandoff: {
        ...legacyHandoff,
        skippedAttemptIds: [],
        lineage: [
          { ...legacyHandoff.lineage[0], skippedAttemptIds: [] },
          { ...legacyHandoff.lineage[1], skippedAttemptIds: [] },
        ],
      },
    }
    expect(computeBeforeBaselineSeal(emptyArraysState)).toBe(absentSeal)

    const openedEmptyArrays = sealAndOpen(
      accountKey,
      emptyArraysState,
      bindingOf(emptyArraysState),
      ids.bytes(24)
    )
    expect(openedEmptyArrays.baselineHandoff?.skippedAttemptIds).toEqual([])
    expect(
      openedEmptyArrays.baselineHandoff?.lineage[1].skippedAttemptIds
    ).toEqual([])

    const skipA = ids.attemptId()
    const skipB = ids.attemptId()
    const metaOrderAB = computeBeforeBaselineSeal({
      ...absentState,
      baselineHandoff: {
        ...legacyHandoff,
        skippedAttemptIds: [skipA, skipB],
      },
    })
    const metaOrderBA = computeBeforeBaselineSeal({
      ...absentState,
      baselineHandoff: {
        ...legacyHandoff,
        skippedAttemptIds: [skipB, skipA],
      },
    })
    expect(metaOrderAB).not.toBe(absentSeal)
    expect(metaOrderBA).not.toBe(absentSeal)
    expect(metaOrderAB).not.toBe(metaOrderBA)

    const lineageOrderAB = computeBeforeBaselineSeal({
      ...absentState,
      baselineHandoff: {
        ...legacyHandoff,
        lineage: [
          legacyHandoff.lineage[0],
          { ...legacyHandoff.lineage[1], skippedAttemptIds: [skipA, skipB] },
        ],
      },
    })
    const lineageOrderBA = computeBeforeBaselineSeal({
      ...absentState,
      baselineHandoff: {
        ...legacyHandoff,
        lineage: [
          legacyHandoff.lineage[0],
          { ...legacyHandoff.lineage[1], skippedAttemptIds: [skipB, skipA] },
        ],
      },
    })
    expect(lineageOrderAB).not.toBe(absentSeal)
    expect(lineageOrderAB).not.toBe(metaOrderAB)
    expect(lineageOrderAB).not.toBe(lineageOrderBA)
  })

  it('keeps pendingHandoff absent on legacy checkpoints and refuses legacy normalization when pendingHandoff is injected', () => {
    const ids = makeCanonicalIdFactory('legacy-normalization')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const source = ids.binding()
    const committed = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
    })

    const preHandoffLegacy: Record<string, unknown> = { ...committed }
    delete preHandoffLegacy.baselineHandoff
    const openedPreHandoff = sealAndOpen(
      accountKey,
      preHandoffLegacy,
      bindingOf(committed),
      ids.bytes(24)
    )
    expect(openedPreHandoff.baselineHandoff).toBeNull()
    expect('pendingHandoff' in openedPreHandoff).toBe(false)

    const preRecoveryLegacy: Record<string, unknown> = { ...committed }
    delete preRecoveryLegacy.probeRecovery
    delete preRecoveryLegacy.latchedFailureReasons
    delete preRecoveryLegacy.baselineHandoff
    const openedPreRecovery = sealAndOpen(
      accountKey,
      preRecoveryLegacy,
      bindingOf(committed),
      ids.bytes(24)
    )
    expect(openedPreRecovery.baselineHandoff).toBeNull()
    expect(openedPreRecovery.probeRecovery.status).toBe('none')
    expect('pendingHandoff' in openedPreRecovery).toBe(false)

    const pending: ContinuityPendingHandoff = {
      destination: ids.binding(),
      skippedAttemptIds: [],
      sourceBeforeBaselineSeal: committed.beforeBaselineSeal!,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
    }

    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        { ...preHandoffLegacy, pendingHandoff: pending },
        bindingOf(committed),
        ids.bytes(24)
      )
    )
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        { ...preRecoveryLegacy, pendingHandoff: pending },
        bindingOf(committed),
        ids.bytes(24)
      )
    )
  })

  it('rejects malformed pendingHandoff shapes, extra keys, non-canonical tokens, invalid epochs/generations, and invalid source states', () => {
    const ids = makeCanonicalIdFactory('malformed-pending')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const source = ids.binding()
    const dest = ids.binding()
    const committed = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
      keyEpoch: 2,
      keyGeneration: 3,
    })

    const validPending: ContinuityPendingHandoff = {
      destination: dest,
      skippedAttemptIds: [ids.attemptId()],
      sourceBeforeBaselineSeal: committed.beforeBaselineSeal!,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
    }

    const nonCanonicalId16 = 'A'.repeat(21) + 'B'
    const paddedId16 = `${toB64u(ids.bytes(16)).slice(0, 20)}==`
    const shortId12 = toB64u(ids.bytes(12))
    const longId24 = toB64u(ids.bytes(24))

    const malformedPendingValues: unknown[] = [
      null,
      'pending',
      42,
      [],
      {},
      { ...validPending, sessionId: ids.accountId() },
      { ...validPending, plaintext: 'secret' },
      { ...validPending, extra: true },
      {
        skippedAttemptIds: [],
        sourceBeforeBaselineSeal: committed.beforeBaselineSeal!,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
      },
      {
        destination: dest,
        sourceBeforeBaselineSeal: committed.beforeBaselineSeal!,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
      },
      { ...validPending, sourceBeforeBaselineSeal: '' },
      { ...validPending, sourceBeforeBaselineSeal: 'mismatched-seal' },
      { ...validPending, skippedAttemptIds: null },
      { ...validPending, skippedAttemptIds: 'not-an-array' },
      { ...validPending, skippedAttemptIds: [validAttemptId('not_canonical')] },
      { ...validPending, skippedAttemptIds: [nonCanonicalId16] },
      { ...validPending, skippedAttemptIds: [paddedId16] },
      { ...validPending, skippedAttemptIds: [shortId12] },
      { ...validPending, skippedAttemptIds: [longId24] },
      { ...validPending, skippedAttemptIds: [123] },
      {
        ...validPending,
        destination: { ...dest, extra: 1 },
      },
      {
        ...validPending,
        destination: {
          ...dest,
          attemptId: validAttemptId('legacy_dest_attempt'),
        },
      },
      {
        ...validPending,
        destination: { ...dest, attemptId: nonCanonicalId16 },
      },
      {
        ...validPending,
        destination: {
          ...dest,
          challenge: validChallenge('legacy_dest_challenge'),
        },
      },
      {
        ...validPending,
        destination: { ...dest, challenge: toB64u(ids.bytes(16)) },
      },
      {
        ...validPending,
        destination: {
          ...dest,
          probeObjectToken: validProbeObjectToken('legacy_dest_token'),
        },
      },
      {
        ...validPending,
        destination: { ...dest, probeObjectToken: paddedId16 },
      },
      {
        ...validPending,
        destination: {
          ...dest,
          probeObjectToken: dest.attemptId,
        },
      },
      { ...validPending, targetKeyEpoch: -1 },
      { ...validPending, targetKeyEpoch: 1.5 },
      { ...validPending, targetKeyEpoch: Number.MAX_SAFE_INTEGER + 1 },
      { ...validPending, targetKeyEpoch: '2' },
      { ...validPending, targetKeyEpoch: 1 },
      { ...validPending, targetKeyGeneration: 0 },
      { ...validPending, targetKeyGeneration: -1 },
      { ...validPending, targetKeyGeneration: 2.5 },
      { ...validPending, targetKeyGeneration: Number.MAX_SAFE_INTEGER + 1 },
      { ...validPending, targetKeyGeneration: '3' },
      { ...validPending, targetKeyGeneration: 2 },
    ]

    for (const badPending of malformedPendingValues) {
      expectFormatError(() =>
        sealAndOpen(
          accountKey,
          { ...committed, pendingHandoff: badPending },
          bindingOf(committed),
          ids.bytes(24)
        )
      )
    }

    const zeroEpochCommitted = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
      keyEpoch: 0,
      keyGeneration: 1,
    })
    const negZeroRaw = JSON.stringify({
      ...zeroEpochCommitted,
      pendingHandoff: {
        ...validPending,
        sourceBeforeBaselineSeal: zeroEpochCommitted.beforeBaselineSeal!,
        targetKeyEpoch: 0,
        targetKeyGeneration: 1,
      },
    }).replace('"targetKeyEpoch":0', '"targetKeyEpoch":-0')
    const negZeroAad = utf8(
      `ww-account/v1/continuity-checkpoint\n${CONTINUITY_SCHEMA_VERSION}\n${zeroEpochCommitted.migrationVersion}\n${zeroEpochCommitted.accountId}\n${zeroEpochCommitted.attemptId}\n${zeroEpochCommitted.challenge}\n${zeroEpochCommitted.probeObjectToken}`
    )
    const negZeroSealed = toB64u(
      sealEnvelope(
        deriveCheckpointKey(accountKey),
        utf8(negZeroRaw),
        negZeroAad,
        ids.bytes(24)
      )
    )
    expectFormatError(() =>
      openCheckpoint(accountKey, negZeroSealed, bindingOf(zeroEpochCommitted))
    )

    const uncommitted: ContinuityCheckpointState = {
      ...committed,
      beforeCommitted: false,
      pendingHandoff: validPending,
    }
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        uncommitted,
        bindingOf(uncommitted),
        ids.bytes(24)
      )
    )

    const nullSeal: ContinuityCheckpointState = {
      ...committed,
      beforeBaselineSeal: null,
      pendingHandoff: validPending,
    }
    expectFormatError(() =>
      sealAndOpen(accountKey, nullSeal, bindingOf(nullSeal), ids.bytes(24))
    )

    const beforeStage: ContinuityCheckpointState = {
      ...committed,
      stage: 'before',
      pendingHandoff: validPending,
    }
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        beforeStage,
        bindingOf(beforeStage),
        ids.bytes(24)
      )
    )

    const unacceptedBefore = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
    })
    unacceptedBefore.beforeBinding!.sessionAccepted = false
    unacceptedBefore.beforeBaselineSeal =
      computeBeforeBaselineSeal(unacceptedBefore)
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...unacceptedBefore,
          pendingHandoff: {
            ...validPending,
            sourceBeforeBaselineSeal: unacceptedBefore.beforeBaselineSeal!,
          },
        },
        bindingOf(unacceptedBefore),
        ids.bytes(24)
      )
    )

    const oldOnlyBefore = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
    })
    oldOnlyBefore.beforeFloor!.serverMode = 'old_only'
    oldOnlyBefore.beforeBinding!.floor.serverMode = 'old_only'
    oldOnlyBefore.beforeBaselineSeal = computeBeforeBaselineSeal(oldOnlyBefore)
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...oldOnlyBefore,
          pendingHandoff: {
            ...validPending,
            sourceBeforeBaselineSeal: oldOnlyBefore.beforeBaselineSeal!,
          },
        },
        bindingOf(oldOnlyBefore),
        ids.bytes(24)
      )
    )

    const postcommitBefore = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
    })
    postcommitBefore.beforeFloor!.protocolFloor = 2
    postcommitBefore.beforeFloor!.committedProtocolFloor = 2
    postcommitBefore.beforeBinding!.floor.protocolFloor = 2
    postcommitBefore.beforeBinding!.floor.committedProtocolFloor = 2
    postcommitBefore.beforeBinding!.sessionProtocolVersion = 2
    postcommitBefore.beforeBaselineSeal =
      computeBeforeBaselineSeal(postcommitBefore)
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...postcommitBefore,
          pendingHandoff: {
            ...validPending,
            sourceBeforeBaselineSeal: postcommitBefore.beforeBaselineSeal!,
          },
        },
        bindingOf(postcommitBefore),
        ids.bytes(24)
      )
    )

    const truncatedBefore = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
    })
    truncatedBefore.before.sync.truncated = true
    truncatedBefore.beforeBaselineSeal =
      computeBeforeBaselineSeal(truncatedBefore)
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...truncatedBefore,
          pendingHandoff: {
            ...validPending,
            sourceBeforeBaselineSeal: truncatedBefore.beforeBaselineSeal!,
          },
        },
        bindingOf(truncatedBefore),
        ids.bytes(24)
      )
    )

    const wrongAccountBefore = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
    })
    wrongAccountBefore.beforeBinding!.accountId = ids.accountId()
    wrongAccountBefore.beforeBaselineSeal =
      computeBeforeBaselineSeal(wrongAccountBefore)
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...wrongAccountBefore,
          pendingHandoff: {
            ...validPending,
            sourceBeforeBaselineSeal: wrongAccountBefore.beforeBaselineSeal!,
          },
        },
        bindingOf(wrongAccountBefore),
        ids.bytes(24)
      )
    )

    const selfAliasedSourceBinding = {
      attemptId: source.attemptId,
      challenge: source.challenge,
      probeObjectToken: source.attemptId,
    }
    const selfAliasedSource = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: selfAliasedSourceBinding,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...selfAliasedSource,
          pendingHandoff: {
            ...validPending,
            sourceBeforeBaselineSeal: selfAliasedSource.beforeBaselineSeal!,
          },
        },
        bindingOf(selfAliasedSource),
        ids.bytes(24)
      )
    )

    const priorOrigin = ids.binding()
    const chainedSource = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
      keyEpoch: 2,
      keyGeneration: 3,
      baselineHandoff: {
        originAttemptId: priorOrigin.attemptId,
        originBeforeBaselineSeal: 'prior-origin-seal',
        sourceAttemptId: priorOrigin.attemptId,
        sourceChallenge: priorOrigin.challenge,
        sourceProbeObjectToken: priorOrigin.probeObjectToken,
        sourceBeforeBaselineSeal: 'prior-origin-seal',
        lineage: [
          {
            attemptId: priorOrigin.attemptId,
            challenge: priorOrigin.challenge,
            probeObjectToken: priorOrigin.probeObjectToken,
          },
        ],
        handedOffAt: 1_750_000_001_000,
        targetKeyEpoch: 5,
        targetKeyGeneration: 6,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
      },
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...chainedSource,
          pendingHandoff: {
            destination: dest,
            skippedAttemptIds: [],
            sourceBeforeBaselineSeal: chainedSource.beforeBaselineSeal!,
            targetKeyEpoch: 4,
            targetKeyGeneration: 6,
          },
        },
        bindingOf(chainedSource),
        ids.bytes(24)
      )
    )
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        {
          ...chainedSource,
          pendingHandoff: {
            destination: dest,
            skippedAttemptIds: [],
            sourceBeforeBaselineSeal: chainedSource.beforeBaselineSeal!,
            targetKeyEpoch: 5,
            targetKeyGeneration: 5,
          },
        },
        bindingOf(chainedSource),
        ids.bytes(24)
      )
    )
  })

  it('rejects malformed skippedAttemptIds on baselineHandoff and lineage entries', () => {
    const ids = makeCanonicalIdFactory('malformed-metadata-skipped')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const origin = ids.binding()
    const current = ids.binding()

    const baseHandoff: ContinuityBaselineHandoffMetadata = {
      originAttemptId: origin.attemptId,
      originBeforeBaselineSeal: 'origin-seal',
      sourceAttemptId: origin.attemptId,
      sourceChallenge: origin.challenge,
      sourceProbeObjectToken: origin.probeObjectToken,
      sourceBeforeBaselineSeal: 'origin-seal',
      lineage: [
        {
          attemptId: origin.attemptId,
          challenge: origin.challenge,
          probeObjectToken: origin.probeObjectToken,
        },
      ],
      handedOffAt: 1_750_000_001_000,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
      stickyIncidentPresent: false,
      stickyIncidentCount: 0,
    }

    const badSkippedValues: unknown[] = [
      null,
      'bad',
      {},
      [validAttemptId('legacy_skip_1')],
      ['A'.repeat(21) + 'B'],
      [toB64u(ids.bytes(12))],
      [toB64u(ids.bytes(24))],
      [null],
    ]

    for (const badSkipped of badSkippedValues) {
      const badMetaState = makeCommittedSourceState({
        accountId,
        accountKey,
        binding: current,
        baselineHandoff: {
          ...baseHandoff,
          skippedAttemptIds: badSkipped as string[],
        },
      })
      expectFormatError(() =>
        sealAndOpen(
          accountKey,
          badMetaState,
          bindingOf(badMetaState),
          ids.bytes(24)
        )
      )

      const badEntryState = makeCommittedSourceState({
        accountId,
        accountKey,
        binding: current,
        baselineHandoff: {
          ...baseHandoff,
          lineage: [
            {
              ...baseHandoff.lineage[0],
              skippedAttemptIds: badSkipped as string[],
            },
          ],
        },
      })
      expectFormatError(() =>
        sealAndOpen(
          accountKey,
          badEntryState,
          bindingOf(badEntryState),
          ids.bytes(24)
        )
      )
    }

    const extraMetaField = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: current,
      baselineHandoff: {
        ...baseHandoff,
        unknownKey: true,
      } as unknown as ContinuityBaselineHandoffMetadata,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        extraMetaField,
        bindingOf(extraMetaField),
        ids.bytes(24)
      )
    )

    const extraEntryField = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: current,
      baselineHandoff: {
        ...baseHandoff,
        lineage: [
          {
            ...baseHandoff.lineage[0],
            unknownKey: true,
          } as unknown as ContinuityHandoffLineageEntry,
        ],
      },
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        extraEntryField,
        bindingOf(extraEntryField),
        ids.bytes(24)
      )
    )
  })

  it('rejects duplicate skipped IDs and every alias/collision across origin, ancestors, current, destination, probe tokens, and gaps', () => {
    const ids = makeCanonicalIdFactory('collisions')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const origin = ids.binding()
    const hop1 = ids.binding()
    const current = ids.binding()
    const dest = ids.binding()
    const skipHop1 = ids.attemptId()
    const skipMeta = ids.attemptId()
    const skipPending = ids.attemptId()

    function makeChained(overrides?: {
      lineage0Skipped?: string[]
      lineage1Skipped?: string[]
      metaSkipped?: string[]
      pendingDest?: ContinuityAttemptBinding
      pendingSkipped?: string[]
    }): ContinuityCheckpointState {
      const baselineHandoff: ContinuityBaselineHandoffMetadata = {
        originAttemptId: origin.attemptId,
        originBeforeBaselineSeal: 'origin-seal',
        sourceAttemptId: hop1.attemptId,
        sourceChallenge: hop1.challenge,
        sourceProbeObjectToken: hop1.probeObjectToken,
        sourceBeforeBaselineSeal: 'hop1-seal',
        lineage: [
          {
            attemptId: origin.attemptId,
            challenge: origin.challenge,
            probeObjectToken: origin.probeObjectToken,
            ...(overrides?.lineage0Skipped !== undefined && {
              skippedAttemptIds: overrides.lineage0Skipped,
            }),
          },
          {
            attemptId: hop1.attemptId,
            challenge: hop1.challenge,
            probeObjectToken: hop1.probeObjectToken,
            skippedAttemptIds: overrides?.lineage1Skipped ?? [skipHop1],
          },
        ],
        skippedAttemptIds: overrides?.metaSkipped ?? [skipMeta],
        handedOffAt: 1_750_000_001_000,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
      }
      const state = makeCommittedSourceState({
        accountId,
        accountKey,
        binding: current,
        baselineHandoff,
      })
      return {
        ...state,
        pendingHandoff: {
          destination: overrides?.pendingDest ?? dest,
          skippedAttemptIds: overrides?.pendingSkipped ?? [skipPending],
          sourceBeforeBaselineSeal: state.beforeBaselineSeal!,
          targetKeyEpoch: 2,
          targetKeyGeneration: 3,
        },
      }
    }

    const aliased = makeChained()
    delete aliased.pendingHandoff
    aliased.probeObjectToken = aliased.attemptId
    aliased.beforeBaselineSeal = computeBeforeBaselineSeal(aliased)
    const reordered = makeChained({
      metaSkipped: [ids.attemptId(), ids.attemptId()],
    })
    delete reordered.pendingHandoff
    reordered.baselineHandoff!.skippedAttemptIds!.reverse()
    const stripped = makeChained()
    delete stripped.pendingHandoff
    delete stripped.baselineHandoff!.skippedAttemptIds
    delete stripped.baselineHandoff!.lineage[1].skippedAttemptIds
    for (const invalid of [aliased, reordered, stripped]) {
      expectFormatError(() =>
        sealAndOpen(accountKey, invalid, bindingOf(invalid), ids.bytes(24))
      )
    }

    const validChained = makeChained()
    expect(
      sealAndOpen(
        accountKey,
        validChained,
        bindingOf(validChained),
        ids.bytes(24)
      )
    ).toEqual(validChained)

    const collidingStates: ContinuityCheckpointState[] = [
      makeChained({ pendingSkipped: [skipPending, skipPending] }),
      makeChained({ metaSkipped: [skipMeta, skipMeta] }),
      makeChained({ lineage1Skipped: [skipHop1, skipHop1] }),
      makeChained({ lineage0Skipped: [skipHop1], lineage1Skipped: [skipHop1] }),
      makeChained({ metaSkipped: [skipHop1] }),
      makeChained({ pendingSkipped: [skipHop1] }),
      makeChained({ pendingSkipped: [skipMeta] }),
      makeChained({ lineage0Skipped: [hop1.attemptId] }),
      makeChained({ lineage1Skipped: [origin.attemptId] }),
      makeChained({ lineage1Skipped: [current.attemptId] }),
      makeChained({ lineage1Skipped: [dest.attemptId] }),
      makeChained({ metaSkipped: [origin.attemptId] }),
      makeChained({ metaSkipped: [hop1.attemptId] }),
      makeChained({ metaSkipped: [current.attemptId] }),
      makeChained({ metaSkipped: [dest.attemptId] }),
      makeChained({ metaSkipped: [origin.probeObjectToken] }),
      makeChained({ metaSkipped: [current.probeObjectToken] }),
      makeChained({ metaSkipped: [dest.probeObjectToken] }),
      makeChained({ pendingSkipped: [origin.attemptId] }),
      makeChained({ pendingSkipped: [hop1.attemptId] }),
      makeChained({ pendingSkipped: [current.attemptId] }),
      makeChained({ pendingSkipped: [dest.attemptId] }),
      makeChained({ pendingSkipped: [origin.probeObjectToken] }),
      makeChained({ pendingSkipped: [hop1.probeObjectToken] }),
      makeChained({ pendingSkipped: [current.probeObjectToken] }),
      makeChained({ pendingSkipped: [dest.probeObjectToken] }),
      makeChained({ pendingDest: { ...dest, attemptId: origin.attemptId } }),
      makeChained({ pendingDest: { ...dest, challenge: origin.challenge } }),
      makeChained({
        pendingDest: { ...dest, probeObjectToken: origin.probeObjectToken },
      }),
      makeChained({ pendingDest: { ...dest, attemptId: hop1.attemptId } }),
      makeChained({ pendingDest: { ...dest, challenge: hop1.challenge } }),
      makeChained({
        pendingDest: { ...dest, probeObjectToken: hop1.probeObjectToken },
      }),
      makeChained({ pendingDest: { ...dest, attemptId: current.attemptId } }),
      makeChained({ pendingDest: { ...dest, challenge: current.challenge } }),
      makeChained({
        pendingDest: { ...dest, probeObjectToken: current.probeObjectToken },
      }),
      makeChained({
        pendingDest: { ...dest, attemptId: current.probeObjectToken },
      }),
      makeChained({
        pendingDest: { ...dest, probeObjectToken: current.attemptId },
      }),
      makeChained({ pendingDest: { ...dest, attemptId: skipHop1 } }),
      makeChained({ pendingDest: { ...dest, probeObjectToken: skipHop1 } }),
      makeChained({ pendingDest: { ...dest, attemptId: skipMeta } }),
      makeChained({ pendingDest: { ...dest, probeObjectToken: skipMeta } }),
    ]

    for (const badState of collidingStates) {
      expectFormatError(() =>
        sealAndOpen(accountKey, badState, bindingOf(badState), ids.bytes(24))
      )
    }
  })

  it('enforces max 8 skipped IDs per gap and MAX_HANDOFF_LINEAGE_DEPTH=16 across combined actual, skipped, and pending hops', () => {
    const ids = makeCanonicalIdFactory('overflow-bounds')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)

    const makeSkipped = (count: number) =>
      Array.from({ length: count }, () => ids.attemptId())

    const origin = ids.binding()
    const dest = ids.binding()

    const originState = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: origin,
    })

    const pending8: ContinuityCheckpointState = {
      ...originState,
      pendingHandoff: {
        destination: dest,
        skippedAttemptIds: makeSkipped(8),
        sourceBeforeBaselineSeal: originState.beforeBaselineSeal!,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
      },
    }
    expect(
      sealAndOpen(accountKey, pending8, bindingOf(pending8), ids.bytes(24))
    ).toEqual(pending8)

    const pending9: ContinuityCheckpointState = {
      ...originState,
      pendingHandoff: {
        destination: dest,
        skippedAttemptIds: makeSkipped(9),
        sourceBeforeBaselineSeal: originState.beforeBaselineSeal!,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
      },
    }
    expectFormatError(() =>
      sealAndOpen(accountKey, pending9, bindingOf(pending9), ids.bytes(24))
    )

    function buildDepthState(input: {
      actualLineageCount: number
      entrySkippedCounts?: Record<number, number>
      metaSkippedCount?: number
      pendingSkippedCount?: number
    }): ContinuityCheckpointState {
      const lineageBindings = Array.from(
        { length: input.actualLineageCount },
        () => ids.binding()
      )
      const lineage: ContinuityHandoffLineageEntry[] = lineageBindings.map(
        (b, idx) => {
          const skipCount = input.entrySkippedCounts?.[idx]
          return {
            attemptId: b.attemptId,
            challenge: b.challenge,
            probeObjectToken: b.probeObjectToken,
            ...(skipCount !== undefined && {
              skippedAttemptIds: makeSkipped(skipCount),
            }),
          }
        }
      )
      const first = lineageBindings[0]
      const last = lineageBindings[lineageBindings.length - 1]
      const currentBinding = ids.binding()
      const baselineHandoff: ContinuityBaselineHandoffMetadata = {
        originAttemptId: first.attemptId,
        originBeforeBaselineSeal: 'origin-seal',
        sourceAttemptId: last.attemptId,
        sourceChallenge: last.challenge,
        sourceProbeObjectToken: last.probeObjectToken,
        sourceBeforeBaselineSeal: 'source-seal',
        lineage,
        ...(input.metaSkippedCount !== undefined && {
          skippedAttemptIds: makeSkipped(input.metaSkippedCount),
        }),
        handedOffAt: 1_750_000_001_000,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
      }
      const state = makeCommittedSourceState({
        accountId,
        accountKey,
        binding: currentBinding,
        baselineHandoff,
      })
      if (input.pendingSkippedCount !== undefined) {
        state.pendingHandoff = {
          destination: ids.binding(),
          skippedAttemptIds: makeSkipped(input.pendingSkippedCount),
          sourceBeforeBaselineSeal: state.beforeBaselineSeal!,
          targetKeyEpoch: 2,
          targetKeyGeneration: 3,
        }
      }
      return state
    }

    const meta9 = buildDepthState({
      actualLineageCount: 1,
      metaSkippedCount: 9,
    })
    expectFormatError(() =>
      sealAndOpen(accountKey, meta9, bindingOf(meta9), ids.bytes(24))
    )

    const entry9 = buildDepthState({
      actualLineageCount: 2,
      entrySkippedCounts: { 1: 9 },
    })
    expectFormatError(() =>
      sealAndOpen(accountKey, entry9, bindingOf(entry9), ids.bytes(24))
    )

    const exact16NoPending = buildDepthState({
      actualLineageCount: 2,
      entrySkippedCounts: { 1: 7 },
      metaSkippedCount: 7,
    })
    expect(
      sealAndOpen(
        accountKey,
        exact16NoPending,
        bindingOf(exact16NoPending),
        ids.bytes(24)
      )
    ).toEqual(exact16NoPending)

    const over17NoPending = buildDepthState({
      actualLineageCount: 2,
      entrySkippedCounts: { 1: 8 },
      metaSkippedCount: 7,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        over17NoPending,
        bindingOf(over17NoPending),
        ids.bytes(24)
      )
    )

    const over17WithPendingZero = buildDepthState({
      actualLineageCount: 2,
      entrySkippedCounts: { 1: 7 },
      metaSkippedCount: 7,
      pendingSkippedCount: 0,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        over17WithPendingZero,
        bindingOf(over17WithPendingZero),
        ids.bytes(24)
      )
    )

    const exact16WithPendingZero = buildDepthState({
      actualLineageCount: 2,
      entrySkippedCounts: { 1: 6 },
      metaSkippedCount: 7,
      pendingSkippedCount: 0,
    })
    expect(
      sealAndOpen(
        accountKey,
        exact16WithPendingZero,
        bindingOf(exact16WithPendingZero),
        ids.bytes(24)
      )
    ).toEqual(exact16WithPendingZero)

    const over17WithPendingOne = buildDepthState({
      actualLineageCount: 2,
      entrySkippedCounts: { 1: 6 },
      metaSkippedCount: 7,
      pendingSkippedCount: 1,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        over17WithPendingOne,
        bindingOf(over17WithPendingOne),
        ids.bytes(24)
      )
    )

    const exact16WithPendingSix = buildDepthState({
      actualLineageCount: 1,
      metaSkippedCount: 8,
      pendingSkippedCount: 6,
    })
    expect(
      sealAndOpen(
        accountKey,
        exact16WithPendingSix,
        bindingOf(exact16WithPendingSix),
        ids.bytes(24)
      )
    ).toEqual(exact16WithPendingSix)

    const over17WithPendingSeven = buildDepthState({
      actualLineageCount: 1,
      metaSkippedCount: 8,
      pendingSkippedCount: 7,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        over17WithPendingSeven,
        bindingOf(over17WithPendingSeven),
        ids.bytes(24)
      )
    )

    const actual16NoPending = buildDepthState({
      actualLineageCount: MAX_HANDOFF_LINEAGE_DEPTH,
    })
    expect(
      sealAndOpen(
        accountKey,
        actual16NoPending,
        bindingOf(actual16NoPending),
        ids.bytes(24)
      )
    ).toEqual(actual16NoPending)

    const actual16WithPending = buildDepthState({
      actualLineageCount: MAX_HANDOFF_LINEAGE_DEPTH,
      pendingSkippedCount: 0,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        actual16WithPending,
        bindingOf(actual16WithPending),
        ids.bytes(24)
      )
    )

    const actual15WithPendingZero = buildDepthState({
      actualLineageCount: MAX_HANDOFF_LINEAGE_DEPTH - 1,
      pendingSkippedCount: 0,
    })
    expect(
      sealAndOpen(
        accountKey,
        actual15WithPendingZero,
        bindingOf(actual15WithPendingZero),
        ids.bytes(24)
      )
    ).toEqual(actual15WithPendingZero)

    const actual15WithPendingOne = buildDepthState({
      actualLineageCount: MAX_HANDOFF_LINEAGE_DEPTH - 1,
      pendingSkippedCount: 1,
    })
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        actual15WithPendingOne,
        bindingOf(actual15WithPendingOne),
        ids.bytes(24)
      )
    )
  })

  it('rejects ciphertext tamper, AAD mismatch, and forged or tampered baseline seals when pendingHandoff is present', () => {
    const ids = makeCanonicalIdFactory('tamper')
    const accountId = ids.accountId()
    const accountKey = ids.bytes(32)
    const wrongKey = ids.bytes(32)
    const origin = ids.binding()
    const source = ids.binding()
    const dest = ids.binding()
    const skipA = ids.attemptId()
    const skipB = ids.attemptId()

    const state = makeCommittedSourceState({
      accountId,
      accountKey,
      binding: source,
      baselineHandoff: {
        originAttemptId: origin.attemptId,
        originBeforeBaselineSeal: 'origin-seal',
        sourceAttemptId: origin.attemptId,
        sourceChallenge: origin.challenge,
        sourceProbeObjectToken: origin.probeObjectToken,
        sourceBeforeBaselineSeal: 'origin-seal',
        lineage: [
          {
            attemptId: origin.attemptId,
            challenge: origin.challenge,
            probeObjectToken: origin.probeObjectToken,
          },
        ],
        skippedAttemptIds: [skipA, skipB],
        handedOffAt: 1_750_000_001_000,
        targetKeyEpoch: 2,
        targetKeyGeneration: 3,
        stickyIncidentPresent: false,
        stickyIncidentCount: 0,
      },
    })
    state.pendingHandoff = {
      destination: dest,
      skippedAttemptIds: [ids.attemptId()],
      sourceBeforeBaselineSeal: state.beforeBaselineSeal!,
      targetKeyEpoch: 2,
      targetKeyGeneration: 3,
    }

    const sealed = sealCheckpoint(accountKey, state, ids.bytes(24))
    const rawBytes = fromB64u(sealed)
    const flipped = new Uint8Array(rawBytes)
    flipped[flipped.length - 1] ^= 0x01

    expectDecryptError(() =>
      openCheckpoint(accountKey, toB64u(flipped), bindingOf(state))
    )
    expectDecryptError(() => openCheckpoint(wrongKey, sealed, bindingOf(state)))
    expectDecryptError(() =>
      openCheckpoint(accountKey, sealed, {
        ...bindingOf(state),
        attemptId: ids.attemptId(),
      })
    )
    expectDecryptError(() =>
      openCheckpoint(accountKey, sealed, {
        ...bindingOf(state),
        challenge: ids.challenge(),
      })
    )
    expectDecryptError(() =>
      openCheckpoint(accountKey, sealed, {
        ...bindingOf(state),
        probeObjectToken: ids.probeObjectToken(),
      })
    )

    const tamperedBeforeItem = structuredClone(state)
    tamperedBeforeItem.before.backup.items[0].contentDigest = 'tampered-digest'
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        tamperedBeforeItem,
        bindingOf(tamperedBeforeItem),
        ids.bytes(24)
      )
    )

    const reorderedMetaSkipped = structuredClone(state)
    reorderedMetaSkipped.baselineHandoff!.skippedAttemptIds = [skipB, skipA]
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        reorderedMetaSkipped,
        bindingOf(reorderedMetaSkipped),
        ids.bytes(24)
      )
    )

    const forgedMatchingSeal = structuredClone(state)
    forgedMatchingSeal.beforeBaselineSeal = 'forged-seal-string'
    forgedMatchingSeal.pendingHandoff!.sourceBeforeBaselineSeal =
      'forged-seal-string'
    expectFormatError(() =>
      sealAndOpen(
        accountKey,
        forgedMatchingSeal,
        bindingOf(forgedMatchingSeal),
        ids.bytes(24)
      )
    )
  })
})
