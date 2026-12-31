import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { describe, expect, it, vi } from 'vitest'
import {
  PQ_PROOF_LIMITS,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  PqProofUnsupportedError,
  derivePqKeypairFromSeed,
  encodeBase64Url,
  encodeProofSigningInput,
  isPqProofSupported,
  signProof,
  verifyProof,
  type PqProofContext,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'
import {
  encodeRecoveryKey,
  parseRecoveryKey,
} from '@/lib/accountKey/recoveryKey'
import { fromB64u, toB64u, utf8 } from '@/lib/bytes'
import {
  ACCOUNT_PROOF_KEY_LABEL,
  ACCOUNT_PROOF_KEY_LIMITS,
  ACCOUNT_PROOF_KEY_SIZES,
  AccountProofKeyError,
  deriveAccountProofPublicKey,
  encodeAccountProofKdfInfo,
  signAccountProof,
  type AccountProofKeyScope,
  type NativeAccountProofProvider,
  type WebAccountProofKeyProvider,
} from '@/lib/serverAccount/accountProofKeys'
import {
  BackupOpenError,
  BACKUP_PLAINTEXT_VERSION,
  deriveBackupKey,
  openBackup,
  sealBackup,
  type BackupPlaintext,
} from '@/lib/serverAccount/backupCrypto'
import {
  appendKeyHistory,
  historyKeys,
  keyHistoryEntry,
  openKeyHistory,
  sealKeyHistory,
} from '@/lib/serverAccount/keyHistory'
import { accountPubOf, deriveAccountSigningKey } from '@/lib/serverAccount/keys'
import { openPasskeyWraps, wrapAccountKey } from '@/lib/serverAccount/passkeys'
import vectorsDoc from '@/lib/serverAccount/testing/accountProofKeyVectors.json'
import { createSoftwarePasskey } from '@/lib/serverAccount/testing/softwarePasskey'

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

function makeBytes(length: number, start: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = (start + i * 13) & 0xff
  }
  return out
}

function makeSyntheticRandom(seedByte: number): (length: number) => Uint8Array {
  let cursor = seedByte & 0xff
  return (length: number) => {
    const out = new Uint8Array(length)
    for (let i = 0; i < length; i++) {
      cursor = (cursor * 31 + 17 + i) & 0xff
      out[i] = cursor
    }
    return out
  }
}

function makeUnsupportedSubtle(): PqSubtleCrypto {
  const reject = () => Promise.reject(new Error('NotSupportedError: ML-DSA-65'))
  return {
    importKey: reject,
    exportKey: reject,
    sign: reject,
    verify: reject,
  }
}

function isAllZero(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    if (bytes[i] !== 0) return false
  }
  return true
}

function makeMockBytes(length: number, tag: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = (tag + i * 7) & 0xff
  }
  return out
}

describe('real WebCrypto ML-DSA-65 account proof derivation and signing (@shared/pq/proofs)', () => {
  it('runs against a real WebCrypto ML-DSA-65 runtime', async () => {
    expect(await isPqProofSupported()).toBe(true)
  })

  it('matches all frozen synthetic known vectors and stays independent from legacy signing keys', async () => {
    expect(vectorsDoc.protocolVersion).toBe(PQ_PROOF_PROTOCOL_VERSION)
    expect(vectorsDoc.kdfLabel).toBe(ACCOUNT_PROOF_KEY_LABEL)
    expect(vectorsDoc.vectors.length).toBeGreaterThanOrEqual(3)

    for (const vector of vectorsDoc.vectors) {
      const root = hexToBytes(vector.accountRootHex)
      const scope: AccountProofKeyScope = {
        accountId: vector.scope.accountId,
        keyEpoch: vector.scope.keyEpoch,
        keyGeneration: vector.scope.keyGeneration,
      }

      const kdfInfo = encodeAccountProofKdfInfo(scope)
      expect(kdfInfo.byteLength).toBe(ACCOUNT_PROOF_KEY_SIZES.kdfInfoBytes)
      expect(bytesToHex(kdfInfo)).toBe(vector.expectedKdfInfoHex)

      const derivedSeed = hkdf(
        sha256,
        root,
        new Uint8Array(0),
        kdfInfo,
        PQ_PROOF_SIZES.seedBytes
      )
      expect(bytesToHex(derivedSeed)).toBe(vector.expectedSeedHex)

      const legacySigningKey = deriveAccountSigningKey(root)
      expect(bytesToHex(legacySigningKey.seed)).toBe(
        vector.expectedLegacySigningSeedHex
      )
      expect(legacySigningKey.publicKey).toBe(vector.expectedLegacyAccountPub)
      expect(bytesToHex(derivedSeed)).not.toBe(
        vector.expectedLegacySigningSeedHex
      )

      const publicKey = await deriveAccountProofPublicKey(root, scope)
      expect(publicKey).toBe(vector.expectedPublicKey)
      expect(publicKey.length).toBe(ACCOUNT_PROOF_KEY_SIZES.publicKeyB64uLength)

      const fromLegacySeed = await deriveAccountProofPublicKey(
        legacySigningKey.seed,
        scope
      )
      expect(fromLegacySeed).not.toBe(publicKey)

      const context: PqProofContext = {
        operation: vector.context.operation,
        subjectId: vector.context.subjectId,
        ...('peerId' in vector.context && vector.context.peerId !== undefined
          ? { peerId: vector.context.peerId }
          : {}),
        keyEpoch: vector.context.keyEpoch,
        keyGeneration: vector.context.keyGeneration,
        payloadBytes: hexToBytes(vector.context.payloadHex),
      }
      expect(bytesToHex(encodeProofSigningInput(context))).toBe(
        vector.expectedSigningInputHex
      )

      const proof = await signAccountProof(root, scope, context)
      expect(proof.protocolVersion).toBe(PQ_PROOF_PROTOCOL_VERSION)
      expect(proof.publicKey).toBe(vector.expectedPublicKey)
      expect(proof.signature.length).toBe(
        ACCOUNT_PROOF_KEY_SIZES.signatureB64uLength
      )
      expect(
        await verifyProof(proof, context, vector.expectedPublicKey)
      ).toEqual({
        ok: true,
        protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
        publicKey: vector.expectedPublicKey,
      })
    }
  })

  it('enforces unambiguous domain separation across root, accountId, keyEpoch, and keyGeneration', async () => {
    const rootA = makeBytes(32, 0x10)
    const rootB = makeBytes(32, 0x11)
    const accountA = encodeBase64Url(makeBytes(16, 0x20))
    const accountB = encodeBase64Url(makeBytes(16, 0x21))

    const baseScope: AccountProofKeyScope = {
      accountId: accountA,
      keyEpoch: 1,
      keyGeneration: 2,
    }
    const baseInfo = bytesToHex(encodeAccountProofKdfInfo(baseScope))
    const swappedInfo = bytesToHex(
      encodeAccountProofKdfInfo({
        accountId: accountA,
        keyEpoch: 2,
        keyGeneration: 1,
      })
    )
    expect(swappedInfo).not.toBe(baseInfo)

    const [pubBase, pubRootB, pubAccountB, pubEpoch2, pubGen3, pubSwapped] =
      await Promise.all([
        deriveAccountProofPublicKey(rootA, baseScope),
        deriveAccountProofPublicKey(rootB, baseScope),
        deriveAccountProofPublicKey(rootA, {
          ...baseScope,
          accountId: accountB,
        }),
        deriveAccountProofPublicKey(rootA, { ...baseScope, keyEpoch: 2 }),
        deriveAccountProofPublicKey(rootA, { ...baseScope, keyGeneration: 3 }),
        deriveAccountProofPublicKey(rootA, {
          accountId: accountA,
          keyEpoch: 2,
          keyGeneration: 1,
        }),
      ])

    const uniqueKeys = new Set([
      pubBase,
      pubRootB,
      pubAccountB,
      pubEpoch2,
      pubGen3,
      pubSwapped,
    ])
    expect(uniqueKeys.size).toBe(6)

    const largerBuffer = new Uint8Array(64).fill(0xee)
    largerBuffer.set(rootA, 11)
    const subarrayRoot = largerBuffer.subarray(11, 43)
    expect(await deriveAccountProofPublicKey(subarrayRoot, baseScope)).toBe(
      pubBase
    )
  })

  it('recovers identical real ML-DSA-65 proof keys from existing passkey wrap and recovery-key code on clean simulated state', async () => {
    const accountRoot = makeBytes(32, 0x33)
    const accountId = encodeBase64Url(makeBytes(16, 0x44))
    const scope: AccountProofKeyScope = {
      accountId,
      keyEpoch: 0,
      keyGeneration: 1,
    }
    const expectedLegacyAccountPub = accountPubOf(accountRoot)
    const expectedPqPublicKey = await deriveAccountProofPublicKey(
      accountRoot,
      scope
    )

    const passkey = createSoftwarePasskey(makeSyntheticRandom(0x55), {
      rpId: 'witnesswork.example',
      origin: 'https://witnesswork.example',
    })
    const prfOutput = passkey.prfOutput()
    const wrap = wrapAccountKey(
      {
        accountId,
        credentialId: passkey.credentialId,
        keyEpoch: 0,
        prfOutput,
        accountKey: accountRoot,
      },
      makeBytes(24, 0x66)
    )
    const recoveryKeyText = encodeRecoveryKey(accountRoot)

    const passkeyRecovered = openPasskeyWraps({
      prfOutput,
      accountId,
      accountPub: expectedLegacyAccountPub,
      credentialId: passkey.credentialId,
      keyEpoch: 0,
      wraps: [{ wrapId: 'wrap-epoch-0', wrap, keyEpoch: 0 }],
    })
    expect(passkeyRecovered.ok).toBe(true)
    if (!passkeyRecovered.ok) {
      throw new Error('Expected passkey wrap recovery to succeed')
    }
    expect(accountPubOf(passkeyRecovered.accountKey)).toBe(
      expectedLegacyAccountPub
    )
    expect(
      await deriveAccountProofPublicKey(passkeyRecovered.accountKey, scope)
    ).toBe(expectedPqPublicKey)

    const recoveryKeyParsed = parseRecoveryKey(
      recoveryKeyText.toLowerCase().replace(/-/g, ' ')
    )
    expect(recoveryKeyParsed.ok).toBe(true)
    if (!recoveryKeyParsed.ok) {
      throw new Error('Expected recovery-key parsing to succeed')
    }
    expect(accountPubOf(recoveryKeyParsed.accountKey)).toBe(
      expectedLegacyAccountPub
    )
    expect(
      await deriveAccountProofPublicKey(recoveryKeyParsed.accountKey, scope)
    ).toBe(expectedPqPublicKey)

    const context: PqProofContext = {
      operation: 'account/session/open',
      subjectId: accountId,
      keyEpoch: 0,
      keyGeneration: 1,
      payloadBytes: utf8('{"synthetic":"clean-device-recovery"}'),
    }
    const proofFromPasskey = await signAccountProof(
      passkeyRecovered.accountKey,
      scope,
      context
    )
    const proofFromRecoveryKey = await signAccountProof(
      recoveryKeyParsed.accountKey,
      scope,
      context
    )
    expect(
      await verifyProof(proofFromPasskey, context, expectedPqPublicKey)
    ).toEqual({
      ok: true,
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: expectedPqPublicKey,
    })
    expect(
      await verifyProof(proofFromRecoveryKey, context, expectedPqPublicKey)
    ).toEqual({
      ok: true,
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: expectedPqPublicKey,
    })
  })

  it('supports post-key-change recovery, unchanged legacy accountPub, historical backup decryption, and rejects retired keys for current proofs', async () => {
    const accountId = encodeBase64Url(makeBytes(16, 0x71))
    const slotId = encodeBase64Url(makeBytes(16, 0x72))
    const rootEpoch0 = makeBytes(32, 0x81)
    const rootEpoch1 = makeBytes(32, 0x82)

    const legacyPubEpoch0 = accountPubOf(rootEpoch0)
    const legacyPubEpoch1 = accountPubOf(rootEpoch1)
    expect(legacyPubEpoch1).not.toBe(legacyPubEpoch0)

    const scopeEpoch0: AccountProofKeyScope = {
      accountId,
      keyEpoch: 0,
      keyGeneration: 1,
    }
    const scopeEpoch1: AccountProofKeyScope = {
      accountId,
      keyEpoch: 1,
      keyGeneration: 2,
    }

    const pqPubEpoch0 = await deriveAccountProofPublicKey(
      rootEpoch0,
      scopeEpoch0
    )
    const pqPubEpoch1 = await deriveAccountProofPublicKey(
      rootEpoch1,
      scopeEpoch1
    )
    expect(pqPubEpoch1).not.toBe(pqPubEpoch0)

    const oldBackupPlaintext: BackupPlaintext = {
      v: BACKUP_PLAINTEXT_VERSION,
      deviceName: 'Synthetic Phone',
      platform: 'ios',
      createdAt: 1_767_225_600_000,
      payload: { syntheticRecord: 'pre-rekey-data', entries: [1, 2, 3] },
    }
    const oldBackupCiphertext = sealBackup(
      deriveBackupKey(rootEpoch0),
      oldBackupPlaintext,
      { accountId, slotId },
      makeBytes(24, 0x91)
    )

    const history = appendKeyHistory(
      null,
      keyHistoryEntry(rootEpoch0, 0, 1_767_312_000_000)
    )
    const sealedHistory = sealKeyHistory(
      rootEpoch1,
      accountId,
      1,
      history,
      makeBytes(24, 0x92)
    )

    const passkey = createSoftwarePasskey(makeSyntheticRandom(0x93), {
      rpId: 'witnesswork.example',
      origin: 'https://witnesswork.example',
    })
    const prfOutput = passkey.prfOutput()
    const wrapEpoch0 = wrapAccountKey(
      {
        accountId,
        credentialId: passkey.credentialId,
        keyEpoch: 0,
        prfOutput,
        accountKey: rootEpoch0,
      },
      makeBytes(24, 0x94)
    )
    const wrapEpoch1 = wrapAccountKey(
      {
        accountId,
        credentialId: passkey.credentialId,
        keyEpoch: 1,
        prfOutput,
        accountKey: rootEpoch1,
      },
      makeBytes(24, 0x95)
    )
    const recoveryKeyEpoch1 = encodeRecoveryKey(rootEpoch1)

    const recoveredByPasskey = openPasskeyWraps({
      prfOutput,
      accountId,
      accountPub: legacyPubEpoch1,
      credentialId: passkey.credentialId,
      keyEpoch: 1,
      wraps: [
        { wrapId: 'wrap-old', wrap: wrapEpoch0, keyEpoch: 0 },
        { wrapId: 'wrap-current', wrap: wrapEpoch1, keyEpoch: 1 },
      ],
    })
    expect(recoveredByPasskey.ok).toBe(true)
    if (!recoveredByPasskey.ok) {
      throw new Error('Expected epoch-1 passkey recovery to succeed')
    }
    expect(recoveredByPasskey.wrapId).toBe('wrap-current')
    expect(recoveredByPasskey.keyEpoch).toBe(1)

    const recoveredByRecoveryKey = parseRecoveryKey(recoveryKeyEpoch1)
    expect(recoveredByRecoveryKey.ok).toBe(true)
    if (!recoveredByRecoveryKey.ok) {
      throw new Error('Expected epoch-1 recovery key parsing to succeed')
    }

    for (const recoveredRoot of [
      recoveredByPasskey.accountKey,
      recoveredByRecoveryKey.accountKey,
    ]) {
      expect(accountPubOf(recoveredRoot)).toBe(legacyPubEpoch1)
      expect(
        await deriveAccountProofPublicKey(recoveredRoot, scopeEpoch1)
      ).toBe(pqPubEpoch1)

      expect(() =>
        openBackup(deriveBackupKey(recoveredRoot), oldBackupCiphertext, {
          accountId,
          slotId,
        })
      ).toThrow(BackupOpenError)

      const openedHistory = openKeyHistory(
        recoveredRoot,
        accountId,
        1,
        sealedHistory
      )
      const historyJson = JSON.stringify(openedHistory)
      expect(historyJson).not.toContain(toB64u(rootEpoch0))
      expect(historyJson).not.toContain(toB64u(rootEpoch1))

      const olderBackupKeys = historyKeys(openedHistory, 'backup')
      expect(olderBackupKeys).toHaveLength(1)
      const decryptedOldBackup = openBackup(
        deriveBackupKey(recoveredRoot),
        oldBackupCiphertext,
        { accountId, slotId },
        olderBackupKeys
      )
      expect(decryptedOldBackup).toEqual(oldBackupPlaintext)
    }

    const currentContext: PqProofContext = {
      operation: 'account/session/open',
      subjectId: accountId,
      keyEpoch: 1,
      keyGeneration: 2,
      payloadBytes: utf8('{"synthetic":"post-rekey-current-session"}'),
    }
    const currentProof = await signAccountProof(
      recoveredByPasskey.accountKey,
      scopeEpoch1,
      currentContext
    )
    expect(
      await verifyProof(currentProof, currentContext, pqPubEpoch1)
    ).toEqual({
      ok: true,
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: pqPubEpoch1,
    })

    const oldScopeContext: PqProofContext = {
      ...currentContext,
      keyEpoch: 0,
      keyGeneration: 1,
    }
    const retiredOldScopeProof = await signAccountProof(
      rootEpoch0,
      scopeEpoch0,
      oldScopeContext
    )
    expect(
      await verifyProof(retiredOldScopeProof, currentContext, pqPubEpoch1)
    ).toEqual({
      ok: false,
      reason: 'key_mismatch',
    })
    expect(
      await verifyProof(retiredOldScopeProof, currentContext, pqPubEpoch0)
    ).toEqual({
      ok: false,
      reason: 'verification_failed',
    })

    const retiredRootCurrentScopeProof = await signAccountProof(
      rootEpoch0,
      scopeEpoch1,
      currentContext
    )
    expect(retiredRootCurrentScopeProof.publicKey).not.toBe(pqPubEpoch1)
    expect(
      await verifyProof(
        retiredRootCurrentScopeProof,
        currentContext,
        pqPubEpoch1
      )
    ).toEqual({
      ok: false,
      reason: 'key_mismatch',
    })

    const openedHistory = openKeyHistory(
      rootEpoch1,
      accountId,
      1,
      sealedHistory
    )
    const firstEntry = openedHistory.entries[0]
    expect('backup' in firstEntry).toBe(true)
    if ('backup' in firstEntry) {
      const retiredDerivedKeys = [
        fromB64u(firstEntry.backup),
        fromB64u(firstEntry.backupFile),
        fromB64u(firstEntry.sync),
        fromB64u(firstEntry.syncPhoto),
        fromB64u(firstEntry.syncPhotoName),
        fromB64u(firstEntry.device),
      ]
      for (const retiredDerived of retiredDerivedKeys) {
        const derivedPub = await deriveAccountProofPublicKey(
          retiredDerived,
          scopeEpoch1
        )
        expect(derivedPub).not.toBe(pqPubEpoch1)
        const forged = await signAccountProof(
          retiredDerived,
          scopeEpoch1,
          currentContext
        )
        expect(await verifyProof(forged, currentContext, pqPubEpoch1)).toEqual({
          ok: false,
          reason: 'key_mismatch',
        })
      }
    }

    const staleGenContext: PqProofContext = {
      ...currentContext,
      keyGeneration: 1,
    }
    const staleGenProof = await signAccountProof(
      rootEpoch1,
      { accountId, keyEpoch: 1, keyGeneration: 1 },
      staleGenContext
    )
    expect(
      await verifyProof(staleGenProof, currentContext, pqPubEpoch1)
    ).toEqual({
      ok: false,
      reason: 'key_mismatch',
    })

    const legacySeedProof = await signAccountProof(
      deriveAccountSigningKey(rootEpoch1).seed,
      scopeEpoch1,
      currentContext
    )
    expect(
      await verifyProof(legacySeedProof, currentContext, pqPubEpoch1)
    ).toEqual({
      ok: false,
      reason: 'key_mismatch',
    })
  })

  it('snapshots mutable root, scope, and context synchronously before async WebCrypto awaits', async () => {
    const originalRoot = makeBytes(32, 0xa1)
    const accountId = encodeBase64Url(makeBytes(16, 0xa2))
    const originalScope: AccountProofKeyScope = {
      accountId,
      keyEpoch: 2,
      keyGeneration: 4,
    }
    const originalPayload = utf8('{"synthetic":"snapshot-before-await"}')
    const expectedPub = await deriveAccountProofPublicKey(
      originalRoot,
      originalScope
    )

    const mutableRootForDerive = new Uint8Array(originalRoot)
    const mutableScopeForDerive: AccountProofKeyScope = { ...originalScope }
    const derivePromise = deriveAccountProofPublicKey(
      mutableRootForDerive,
      mutableScopeForDerive
    )
    mutableRootForDerive.fill(0xff)
    mutableScopeForDerive.accountId = encodeBase64Url(makeBytes(16, 0xff))
    mutableScopeForDerive.keyEpoch = 999
    mutableScopeForDerive.keyGeneration = 999
    expect(await derivePromise).toBe(expectedPub)

    const mutableRootForSign = new Uint8Array(originalRoot)
    const mutableScopeForSign: AccountProofKeyScope = { ...originalScope }
    const mutablePayload = new Uint8Array(originalPayload)
    const mutableContext: PqProofContext = {
      operation: 'account/session/open',
      subjectId: accountId,
      keyEpoch: 2,
      keyGeneration: 4,
      payloadBytes: mutablePayload,
    }
    const signPromise = signAccountProof(
      mutableRootForSign,
      mutableScopeForSign,
      mutableContext
    )
    mutableRootForSign.fill(0xee)
    mutableScopeForSign.keyEpoch = 888
    mutableScopeForSign.keyGeneration = 888
    mutableContext.operation = 'tampered/op'
    mutableContext.keyEpoch = 888
    mutableContext.keyGeneration = 888
    mutablePayload.fill(0xdd)

    const proof = await signPromise
    expect(proof.publicKey).toBe(expectedPub)
    expect(
      await verifyProof(
        proof,
        {
          operation: 'account/session/open',
          subjectId: accountId,
          keyEpoch: 2,
          keyGeneration: 4,
          payloadBytes: originalPayload,
        },
        expectedPub
      )
    ).toEqual({
      ok: true,
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: expectedPub,
    })
    expect(
      await verifyProof(
        proof,
        {
          operation: 'account/session/open',
          subjectId: accountId,
          keyEpoch: 2,
          keyGeneration: 4,
          payloadBytes: mutablePayload,
        },
        expectedPub
      )
    ).toEqual({
      ok: false,
      reason: 'verification_failed',
    })
  })

  it('fails closed with provider_unavailable when the selected ML-DSA-65 provider is unavailable (no fallback)', async () => {
    const root = makeBytes(32, 0xb1)
    const accountId = encodeBase64Url(makeBytes(16, 0xb2))
    const scope: AccountProofKeyScope = {
      accountId,
      keyEpoch: 0,
      keyGeneration: 1,
    }
    const context: PqProofContext = {
      operation: 'account/session/open',
      subjectId: accountId,
      keyEpoch: 0,
      keyGeneration: 1,
      payloadBytes: utf8('{"synthetic":"unavailable"}'),
    }

    for (const options of [
      { subtle: makeUnsupportedSubtle() },
      { subtle: undefined },
      { native: undefined },
      { subtle: null },
    ]) {
      await expect(
        deriveAccountProofPublicKey(root, scope, options)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'provider_unavailable',
      })
      await expect(
        signAccountProof(root, scope, context, options)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'provider_unavailable',
      })
    }
  })
})

describe('validation, context enforcement, bounds, and zero-log invariants', () => {
  const validRoot = makeBytes(32, 0xc1)
  const validAccountId = encodeBase64Url(makeBytes(16, 0xc2))
  const validScope: AccountProofKeyScope = {
    accountId: validAccountId,
    keyEpoch: 1,
    keyGeneration: 2,
  }
  const validContext: PqProofContext = {
    operation: 'account/session/open',
    subjectId: validAccountId,
    keyEpoch: 1,
    keyGeneration: 2,
    payloadBytes: utf8('{"synthetic":"valid"}'),
  }

  it('rejects malformed account roots fail-closed', async () => {
    for (const badRoot of [
      new Uint8Array(0),
      new Uint8Array(31),
      new Uint8Array(33),
      'not-a-uint8array' as unknown as Uint8Array,
      null as unknown as Uint8Array,
      Array.from({ length: 32 }, () => 1) as unknown as Uint8Array,
    ]) {
      await expect(
        deriveAccountProofPublicKey(badRoot, validScope)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_account_root',
      })
      await expect(
        signAccountProof(badRoot, validScope, validContext)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_account_root',
      })
    }
  })

  it('rejects invalid scopes, non-canonical 16-byte b64url accountIds, bad epochs, and non-positive generations', async () => {
    class FakeScope {
      accountId = validAccountId
      keyEpoch = 0
      keyGeneration = 1
    }

    for (const badScope of [
      null,
      undefined,
      [],
      new FakeScope(),
    ] as unknown as AccountProofKeyScope[]) {
      expect(() => encodeAccountProofKdfInfo(badScope)).toThrowError(
        AccountProofKeyError
      )
      await expect(
        deriveAccountProofPublicKey(validRoot, badScope)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_scope',
      })
    }

    const nonCanonicalTrailingBits = `${'A'.repeat(21)}B`
    for (const badAccountId of [
      '',
      'A'.repeat(21),
      'A'.repeat(23),
      'A'.repeat(20) + '==',
      `${'A'.repeat(20)}+A`,
      `${'A'.repeat(20)}/A`,
      nonCanonicalTrailingBits,
      'A'.repeat(1024),
      123 as unknown as string,
    ]) {
      const scope = { ...validScope, accountId: badAccountId }
      expect(() => encodeAccountProofKdfInfo(scope)).toThrowError(
        AccountProofKeyError
      )
      await expect(
        deriveAccountProofPublicKey(validRoot, scope)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_account_id',
      })
    }

    for (const badEpoch of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '0' as unknown as number,
    ]) {
      const scope = { ...validScope, keyEpoch: badEpoch }
      await expect(
        deriveAccountProofPublicKey(validRoot, scope)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_key_epoch',
      })
    }

    for (const badGeneration of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '1' as unknown as number,
    ]) {
      const scope = { ...validScope, keyGeneration: badGeneration }
      await expect(
        deriveAccountProofPublicKey(validRoot, scope)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_key_generation',
      })
    }
  })

  it('enforces exact context matching and bounded context sizes', async () => {
    const otherAccountId = encodeBase64Url(makeBytes(16, 0xc3))
    for (const mismatched of [
      { ...validContext, subjectId: otherAccountId },
      { ...validContext, keyEpoch: 0 },
      { ...validContext, keyGeneration: 1 },
      { ...validContext, keyGeneration: 0 },
    ]) {
      await expect(
        signAccountProof(validRoot, validScope, mismatched)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'context_mismatch',
      })
    }

    await expect(
      signAccountProof(validRoot, validScope, {
        ...validContext,
        payloadBytes: new Uint8Array(
          ACCOUNT_PROOF_KEY_LIMITS.maxPayloadBytes + 1
        ),
      })
    ).rejects.toMatchObject({
      name: 'AccountProofKeyError',
      code: 'payload_too_large',
    })

    for (const invalidCtx of [
      null as unknown as PqProofContext,
      { ...validContext, operation: '' },
      { ...validContext, operation: 'bad op with space' },
      {
        ...validContext,
        operation: 'a'.repeat(PQ_PROOF_LIMITS.maxOperationLength + 1),
      },
      { ...validContext, peerId: '' },
      { ...validContext, peerId: 'bad peer!' },
      { ...validContext, payloadBytes: 'not-bytes' as unknown as Uint8Array },
    ]) {
      await expect(
        signAccountProof(validRoot, validScope, invalidCtx)
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_context',
      })
    }
  })

  it('rejects a detached payload before calling the signer', async () => {
    const payloadBytes = new Uint8Array(8)
    structuredClone(payloadBytes, { transfer: [payloadBytes.buffer] })
    const native = { publicKey: vi.fn(), sign: vi.fn() }
    await expect(
      signAccountProof(
        validRoot,
        validScope,
        { ...validContext, payloadBytes },
        { native }
      )
    ).rejects.toMatchObject({ code: 'invalid_context' })
    expect(native.publicKey).not.toHaveBeenCalled()
    expect(native.sign).not.toHaveBeenCalled()
  })

  it('captures native methods once and reports a missing bridge as unavailable', async () => {
    const publicKey = vi.fn(() => {
      throw Object.assign(new Error('bridge unavailable'), {
        code: 'unavailable',
      })
    })
    const readPublicKey = vi.fn(() => publicKey)
    const readSign = vi.fn(() => vi.fn())
    const native = {
      get publicKey() {
        return readPublicKey()
      },
      get sign() {
        return readSign()
      },
    }
    await expect(
      signAccountProof(validRoot, validScope, validContext, { native })
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
    expect(readPublicKey).toHaveBeenCalledOnce()
    expect(readSign).toHaveBeenCalledOnce()
    expect(publicKey).toHaveBeenCalledOnce()
  })

  it('rejects malformed provider options fail-closed', async () => {
    const validMockNative: NativeAccountProofProvider = {
      publicKey: () => makeMockBytes(PQ_PROOF_SIZES.publicKeyBytes, 1),
      sign: () => makeMockBytes(PQ_PROOF_SIZES.signatureBytes, 2),
    }

    for (const badOptions of [
      null,
      [],
      { native: null },
      { native: {} },
      { native: { publicKey: () => new Uint8Array(0) } },
      { native: { sign: () => new Uint8Array(0) } },
      { native: validMockNative, subtle: makeUnsupportedSubtle() },
      { native: validMockNative, subtle: undefined },
      { native: undefined, subtle: undefined },
    ]) {
      await expect(
        deriveAccountProofPublicKey(
          validRoot,
          validScope,
          badOptions as unknown as undefined
        )
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_provider',
      })
    }
  })

  it('emits zero console logs across success and failure paths', async () => {
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ]
    try {
      await deriveAccountProofPublicKey(validRoot, validScope)
      await signAccountProof(validRoot, validScope, validContext)
      await expect(
        deriveAccountProofPublicKey(new Uint8Array(16), validScope)
      ).rejects.toThrow(AccountProofKeyError)
      await expect(
        signAccountProof(
          validRoot,
          validScope,
          { ...validContext, keyEpoch: 99 },
          { subtle: makeUnsupportedSubtle() }
        )
      ).rejects.toThrow(AccountProofKeyError)

      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled()
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore()
      }
    }
  })
})

describe('mock native provider injection contract (non-real ML-DSA-65 mock)', () => {
  const vector = vectorsDoc.vectors[1]
  const vectorRoot = hexToBytes(vector.accountRootHex)
  const vectorScope: AccountProofKeyScope = {
    accountId: vector.scope.accountId,
    keyEpoch: vector.scope.keyEpoch,
    keyGeneration: vector.scope.keyGeneration,
  }
  const vectorContext: PqProofContext = {
    operation: vector.context.operation,
    subjectId: vector.context.subjectId,
    peerId: vector.context.peerId,
    keyEpoch: vector.context.keyEpoch,
    keyGeneration: vector.context.keyGeneration,
    payloadBytes: hexToBytes(vector.context.payloadHex),
  }

  it('passes exact HKDF seed and encodeProofSigningInput(ctx) to injected native provider and zeros transient seed copies', async () => {
    const mockPubBytes = makeMockBytes(PQ_PROOF_SIZES.publicKeyBytes, 0x31)
    const mockSigBytes = makeMockBytes(PQ_PROOF_SIZES.signatureBytes, 0x41)
    const observedPubSeeds: Uint8Array[] = []
    const observedPubSeedHexes: string[] = []
    const observedSignSeeds: Uint8Array[] = []
    const observedSignSeedHexes: string[] = []
    const observedSigningInputs: string[] = []

    const mockNative: NativeAccountProofProvider = {
      publicKey: async (seed) => {
        observedPubSeeds.push(seed)
        observedPubSeedHexes.push(bytesToHex(seed))
        seed[0] ^= 0xff
        return mockPubBytes
      },
      sign: async (seed, signingInput) => {
        observedSignSeeds.push(seed)
        observedSignSeedHexes.push(bytesToHex(seed))
        observedSigningInputs.push(bytesToHex(signingInput))
        return mockSigBytes
      },
    }

    const rootSnapshot = new Uint8Array(vectorRoot)
    const derivedPub = await deriveAccountProofPublicKey(
      vectorRoot,
      vectorScope,
      { native: mockNative }
    )
    expect(derivedPub).toBe(encodeBase64Url(mockPubBytes))
    expect(vectorRoot).toEqual(rootSnapshot)
    expect(observedPubSeedHexes).toEqual([vector.expectedSeedHex])
    expect(isAllZero(observedPubSeeds[0])).toBe(true)

    const mockProof = await signAccountProof(
      vectorRoot,
      vectorScope,
      vectorContext,
      { native: mockNative }
    )
    expect(mockProof).toEqual({
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: encodeBase64Url(mockPubBytes),
      signature: encodeBase64Url(mockSigBytes),
    })
    expect(observedPubSeedHexes).toEqual([
      vector.expectedSeedHex,
      vector.expectedSeedHex,
    ])
    expect(observedSignSeedHexes).toEqual([vector.expectedSeedHex])
    expect(observedSigningInputs).toEqual([vector.expectedSigningInputHex])
    expect(isAllZero(observedPubSeeds[1])).toBe(true)
    expect(isAllZero(observedSignSeeds[0])).toBe(true)
  })

  it('supports canonical base64url strings and class-instance host objects for native injection', async () => {
    const mockPubB64u = encodeBase64Url(
      makeMockBytes(PQ_PROOF_SIZES.publicKeyBytes, 0x51)
    )
    const mockSigB64u = encodeBase64Url(
      makeMockBytes(PQ_PROOF_SIZES.signatureBytes, 0x61)
    )

    class MockNativeBridge implements NativeAccountProofProvider {
      private readonly tag = 'host-bridge'

      publicKey(seed: Uint8Array<ArrayBuffer>): string {
        expect(this.tag).toBe('host-bridge')
        expect(bytesToHex(seed)).toBe(vector.expectedSeedHex)
        return mockPubB64u
      }

      sign(
        seed: Uint8Array<ArrayBuffer>,
        signingInput: Uint8Array<ArrayBuffer>
      ): string {
        expect(this.tag).toBe('host-bridge')
        expect(bytesToHex(seed)).toBe(vector.expectedSeedHex)
        expect(bytesToHex(signingInput)).toBe(vector.expectedSigningInputHex)
        return mockSigB64u
      }
    }

    const proof = await signAccountProof(
      vectorRoot,
      vectorScope,
      vectorContext,
      { native: new MockNativeBridge() }
    )
    expect(proof).toEqual({
      protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
      publicKey: mockPubB64u,
      signature: mockSigB64u,
    })
  })

  it('snapshots native methods before await and zeros transient seeds on native failure with no WebCrypto fallback', async () => {
    const mockPubBytes = makeMockBytes(PQ_PROOF_SIZES.publicKeyBytes, 0x71)
    const mockSigBytes = makeMockBytes(PQ_PROOF_SIZES.signatureBytes, 0x72)
    let releasePublicKey!: () => void
    const publicKeyGate = new Promise<void>((resolve) => {
      releasePublicKey = resolve
    })
    let originalSignCalled = false
    let replacedSignCalled = false

    const mutableNative: NativeAccountProofProvider = {
      publicKey: async () => {
        await publicKeyGate
        return mockPubBytes
      },
      sign: async () => {
        originalSignCalled = true
        return mockSigBytes
      },
    }

    const pending = signAccountProof(vectorRoot, vectorScope, vectorContext, {
      native: mutableNative,
    })
    mutableNative.sign = async () => {
      replacedSignCalled = true
      return mockSigBytes
    }
    releasePublicKey()

    const proof = await pending
    expect(proof.signature).toBe(encodeBase64Url(mockSigBytes))
    expect(originalSignCalled).toBe(true)
    expect(replacedSignCalled).toBe(false)

    let failedPubSeed: Uint8Array | null = null
    let failedSignSeed: Uint8Array | null = null
    const throwingNative: NativeAccountProofProvider = {
      publicKey: async (seed) => {
        failedPubSeed = seed
        throw new Error('simulated native failure')
      },
      sign: async () => mockSigBytes,
    }
    await expect(
      deriveAccountProofPublicKey(vectorRoot, vectorScope, {
        native: throwingNative,
      })
    ).rejects.toMatchObject({
      name: 'AccountProofKeyError',
      code: 'provider_failed',
    })
    expect(failedPubSeed).not.toBeNull()
    expect(isAllZero(failedPubSeed!)).toBe(true)

    const unsupportedNative: NativeAccountProofProvider = {
      publicKey: async () => mockPubBytes,
      sign: async (seed) => {
        failedSignSeed = seed
        throw new PqProofUnsupportedError('native module unavailable')
      },
    }
    await expect(
      signAccountProof(vectorRoot, vectorScope, vectorContext, {
        native: unsupportedNative,
      })
    ).rejects.toMatchObject({
      name: 'AccountProofKeyError',
      code: 'provider_unavailable',
    })
    expect(failedSignSeed).not.toBeNull()
    expect(isAllZero(failedSignSeed!)).toBe(true)
  })

  it('rejects malformed native provider outputs fail-closed without falling back to WebCrypto', async () => {
    const validPub = makeMockBytes(PQ_PROOF_SIZES.publicKeyBytes, 0x81)
    const validSig = makeMockBytes(PQ_PROOF_SIZES.signatureBytes, 0x82)
    const nonCanonicalPub = `${encodeBase64Url(validPub).slice(0, -1)}B`

    for (const badPub of [
      new Uint8Array(PQ_PROOF_SIZES.publicKeyBytes - 1),
      new Uint8Array(PQ_PROOF_SIZES.publicKeyBytes + 1),
      'too-short',
      nonCanonicalPub,
      null as unknown as Uint8Array,
      123 as unknown as Uint8Array,
      new ArrayBuffer(PQ_PROOF_SIZES.publicKeyBytes) as unknown as Uint8Array,
    ]) {
      let signCalled = false
      const badProvider: NativeAccountProofProvider = {
        publicKey: () => badPub,
        sign: () => {
          signCalled = true
          return validSig
        },
      }
      await expect(
        deriveAccountProofPublicKey(vectorRoot, vectorScope, {
          native: badProvider,
        })
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_provider_output',
      })
      await expect(
        signAccountProof(vectorRoot, vectorScope, vectorContext, {
          native: badProvider,
        })
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_provider_output',
      })
      expect(signCalled).toBe(false)
    }

    for (const badSig of [
      new Uint8Array(PQ_PROOF_SIZES.signatureBytes - 1),
      new Uint8Array(PQ_PROOF_SIZES.signatureBytes + 1),
      'too-short',
      `${'A'.repeat(PQ_PROOF_SIZES.signatureB64uLength - 1)}!`,
      null as unknown as Uint8Array,
      new ArrayBuffer(PQ_PROOF_SIZES.signatureBytes) as unknown as Uint8Array,
    ]) {
      const badProvider: NativeAccountProofProvider = {
        publicKey: () => validPub,
        sign: () => badSig,
      }
      await expect(
        signAccountProof(vectorRoot, vectorScope, vectorContext, {
          native: badProvider,
        })
      ).rejects.toMatchObject({
        name: 'AccountProofKeyError',
        code: 'invalid_provider_output',
      })
    }
  })

  it('accepts a verified web provider directly, wipes seed before signProof, and enforces expectedPublicKey and beforeSign', async () => {
    const expectedPub = await deriveAccountProofPublicKey(
      vectorRoot,
      vectorScope
    )
    let observedDeriveSeed: Uint8Array | null = null
    let seedZeroedBeforeSignProof = false
    const signProofSpy = vi.fn(async (context, signingKey) => {
      seedZeroedBeforeSignProof =
        observedDeriveSeed !== null && isAllZero(observedDeriveSeed)
      return signProof(context, signingKey)
    })
    const webProvider: WebAccountProofKeyProvider = {
      deriveKeypair: async (seed) => {
        observedDeriveSeed = seed
        return derivePqKeypairFromSeed(seed)
      },
      signProof: signProofSpy,
    }

    const derived = await deriveAccountProofPublicKey(vectorRoot, vectorScope, {
      web: webProvider,
      expectedPublicKey: expectedPub,
    })
    expect(derived).toBe(expectedPub)
    expect(observedDeriveSeed).not.toBeNull()
    expect(isAllZero(observedDeriveSeed!)).toBe(true)

    observedDeriveSeed = null
    let beforeSignCalled = false
    const proof = await signAccountProof(
      vectorRoot,
      vectorScope,
      vectorContext,
      {
        web: webProvider,
        expectedPublicKey: expectedPub,
        beforeSign: () => {
          beforeSignCalled = true
          expect(observedDeriveSeed).not.toBeNull()
          expect(isAllZero(observedDeriveSeed!)).toBe(true)
        },
      }
    )
    expect(beforeSignCalled).toBe(true)
    expect(seedZeroedBeforeSignProof).toBe(true)
    expect(signProofSpy).toHaveBeenCalledTimes(1)
    expect(await verifyProof(proof, vectorContext, expectedPub)).toMatchObject({
      ok: true,
      publicKey: expectedPub,
    })

    signProofSpy.mockClear()
    const wrongPub = await deriveAccountProofPublicKey(
      makeBytes(32, 0x55),
      vectorScope
    )
    await expect(
      signAccountProof(vectorRoot, vectorScope, vectorContext, {
        web: webProvider,
        expectedPublicKey: wrongPub,
      })
    ).rejects.toMatchObject({
      name: 'AccountProofKeyError',
      code: 'public_key_mismatch',
    })
    expect(signProofSpy).not.toHaveBeenCalled()

    const customAbort = new Error('aborted-before-sign')
    await expect(
      signAccountProof(vectorRoot, vectorScope, vectorContext, {
        web: webProvider,
        expectedPublicKey: expectedPub,
        beforeSign: () => {
          throw customAbort
        },
      })
    ).rejects.toBe(customAbort)
    expect(signProofSpy).not.toHaveBeenCalled()

    await expect(
      deriveAccountProofPublicKey(vectorRoot, vectorScope, {
        web: undefined,
      })
    ).rejects.toMatchObject({ code: 'provider_unavailable' })
    await expect(
      deriveAccountProofPublicKey(vectorRoot, vectorScope, {
        web: webProvider,
        subtle: globalThis.crypto.subtle,
      })
    ).rejects.toMatchObject({ code: 'invalid_provider' })
    await expect(
      deriveAccountProofPublicKey(vectorRoot, vectorScope, {
        web: {
          deriveKeypair: async (seed) => {
            const kp = await derivePqKeypairFromSeed(seed)
            return {
              ...kp,
              privateKey: { ...kp.privateKey, extractable: true },
            }
          },
          signProof: signProofSpy,
        },
      })
    ).rejects.toMatchObject({ code: 'invalid_provider_output' })
  })
})
