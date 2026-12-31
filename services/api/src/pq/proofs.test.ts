import nodeCrypto from 'node:crypto'
import { decode as decodeCbor } from 'cbor2'
import { describe, expect, it } from 'vitest'
import vectorsDoc from '@shared/pq/interopVectors.json'
import {
  PQ_PROOF_DOMAIN,
  PQ_PROOF_LIMITS,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  PqProofUnsupportedError,
  decodeStrictBase64Url,
  derivePqKeypairFromSeed,
  encodeProofSigningInput,
  isPqProofSupported,
  signProof,
  verifyProof,
  wrapMlDsa65PublicKeyAsSpki,
  type PqProofContext,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'
import { signedMessage, verifyEd25519 } from '../buddies/envelope'
import { bytesToBase64Url } from '../crypto'

const encoder = new TextEncoder()

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

describe('services/api shared ML-DSA-65 proof integration', () => {
  it('verifies shared synthetic Node API interop vectors and decodes RFC 8949 CBOR with cbor2', async () => {
    expect(await isPqProofSupported()).toBe(true)

    for (const vector of vectorsDoc.vectors) {
      const seed = hexToBytes(vector.seedHex)
      const payloadBytes = hexToBytes(vector.context.payloadHex)
      const context: PqProofContext = {
        operation: vector.context.operation,
        subjectId: vector.context.subjectId,
        ...('peerId' in vector.context && vector.context.peerId !== undefined
          ? { peerId: vector.context.peerId }
          : {}),
        keyEpoch: vector.context.keyEpoch,
        keyGeneration: vector.context.keyGeneration,
        payloadBytes,
      }

      const keypair = await derivePqKeypairFromSeed(seed)
      expect(keypair.privateKey.extractable).toBe(false)
      expect(keypair.publicKey).toBe(vector.expectedPublicKey)

      const signingInput = encodeProofSigningInput(context)
      const decoded = decodeCbor(signingInput) as unknown[]
      expect(decoded).toEqual([
        PQ_PROOF_DOMAIN,
        PQ_PROOF_PROTOCOL_VERSION,
        context.operation,
        context.subjectId,
        context.peerId ?? null,
        context.keyEpoch,
        context.keyGeneration,
        payloadBytes,
      ])

      expect(
        await verifyProof(vector.proof, context, vector.expectedPublicKey)
      ).toEqual({
        ok: true,
        protocolVersion: 2,
        publicKey: vector.expectedPublicKey,
      })

      const freshProof = await signProof(context, { seed })
      const sigBytes = decodeStrictBase64Url(
        freshProof.signature,
        PQ_PROOF_SIZES.signatureBytes
      )
      expect(sigBytes).not.toBeNull()
      const nodePub = nodeCrypto.createPublicKey({
        key: Buffer.from(wrapMlDsa65PublicKeyAsSpki(keypair.publicKeyBytes)),
        format: 'der',
        type: 'spki',
      })
      expect(
        nodeCrypto.verify(
          null,
          signingInput,
          { key: nodePub, context: encoder.encode(PQ_PROOF_ML_DSA_CONTEXT) },
          sigBytes!
        )
      ).toBe(true)
    }
  })

  it('enforces version, participant, generation, operation, and size limits in Worker tests', async () => {
    const seed = new Uint8Array(PQ_PROOF_SIZES.seedBytes).fill(0x2a)
    const keypair = await derivePqKeypairFromSeed(seed)
    const context: PqProofContext = {
      operation: 'account/rekey',
      subjectId: 'acct_worker_subject_01',
      peerId: 'device_worker_peer_02',
      keyEpoch: 4,
      keyGeneration: 9,
      payloadBytes: encoder.encode('{"synthetic":"worker-rekey"}'),
    }
    const proof = await signProof(context, keypair)

    expect(await verifyProof(proof, context, keypair.publicKey)).toEqual({
      ok: true,
      protocolVersion: 2,
      publicKey: keypair.publicKey,
    })
    expect(
      await verifyProof(
        { ...proof, protocolVersion: 1 },
        context,
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'unsupported_version' })
    expect(
      await verifyProof(
        proof,
        { ...context, operation: 'account/register' },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })
    expect(
      await verifyProof(
        proof,
        { ...context, peerId: 'device_worker_peer_other' },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })
    expect(
      await verifyProof(
        proof,
        { ...context, keyGeneration: 10 },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })
    expect(
      await verifyProof(
        proof,
        {
          ...context,
          payloadBytes: new Uint8Array(PQ_PROOF_LIMITS.maxPayloadBytes + 1),
        },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'payload_too_large' })
  })

  it('fails closed when Worker runtime predates webcrypto_modern_algorithms or lacks getPublicKey', async () => {
    const seed = new Uint8Array(PQ_PROOF_SIZES.seedBytes).fill(0x3b)
    const keypair = await derivePqKeypairFromSeed(seed)
    expect(keypair.privateKey.extractable).toBe(false)
    const context: PqProofContext = {
      operation: 'inbox/register',
      subjectId: 'inbox_worker_subject_01',
      keyEpoch: 1,
      keyGeneration: 1,
      payloadBytes: encoder.encode('{"synthetic":"worker-register"}'),
    }
    const proof = await signProof(context, keypair)

    const legacyWorkerdSubtle: PqSubtleCrypto = {
      importKey: () =>
        Promise.reject(
          new Error('NotSupportedError: Unrecognized algorithm name: ML-DSA-65')
        ),
      exportKey: () => Promise.reject(new Error('NotSupportedError')),
      sign: () => Promise.reject(new Error('NotSupportedError')),
      verify: () => Promise.reject(new Error('NotSupportedError')),
    }

    expect(await isPqProofSupported({ subtle: legacyWorkerdSubtle })).toBe(
      false
    )
    await expect(
      derivePqKeypairFromSeed(seed, { subtle: legacyWorkerdSubtle })
    ).rejects.toBeInstanceOf(PqProofUnsupportedError)
    await expect(
      signProof(context, { seed }, { subtle: legacyWorkerdSubtle })
    ).rejects.toBeInstanceOf(PqProofUnsupportedError)
    expect(
      await verifyProof(proof, context, keypair.publicKey, {
        subtle: legacyWorkerdSubtle,
      })
    ).toEqual({
      ok: false,
      reason: 'provider_unavailable',
    })

    const realSubtle = globalThis.crypto.subtle as unknown as PqSubtleCrypto
    const noGetPublicKeySubtle: PqSubtleCrypto = {
      importKey: (...args) => realSubtle.importKey(...args),
      exportKey: (...args) => realSubtle.exportKey(...args),
      sign: (...args) => realSubtle.sign(...args),
      verify: (...args) => realSubtle.verify(...args),
    }
    expect(await isPqProofSupported({ subtle: noGetPublicKeySubtle })).toBe(
      false
    )
    expect(
      await verifyProof(proof, context, keypair.publicKey, {
        subtle: noGetPublicKeySubtle,
      })
    ).toEqual({
      ok: false,
      reason: 'provider_unavailable',
    })
  })

  it('snapshots mutable seed and payload buffers before async waits', async () => {
    const seed = new Uint8Array(PQ_PROOF_SIZES.seedBytes).fill(0x4c)
    const expected = await derivePqKeypairFromSeed(seed)
    const mutableSeed = new Uint8Array(seed)
    const payload = encoder.encode('{"synthetic":"worker-snapshot"}')
    const mutablePayload = new Uint8Array(payload)

    const signPromise = signProof(
      {
        operation: 'inbox/register',
        subjectId: 'inbox_worker_subject_02',
        keyEpoch: 2,
        keyGeneration: 3,
        payloadBytes: mutablePayload,
      },
      { seed: mutableSeed }
    )
    mutableSeed.fill(0)
    mutablePayload.fill(0)

    const proof = await signPromise
    expect(proof.publicKey).toBe(expected.publicKey)
    expect(
      await verifyProof(
        proof,
        {
          operation: 'inbox/register',
          subjectId: 'inbox_worker_subject_02',
          keyEpoch: 2,
          keyGeneration: 3,
          payloadBytes: payload,
        },
        expected.publicKey
      )
    ).toEqual({
      ok: true,
      protocolVersion: 2,
      publicKey: expected.publicKey,
    })
  })

  it('keeps legacy Ed25519 envelope verification unchanged', async () => {
    const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ed25519')
    const rawPub = new Uint8Array(
      publicKey.export({ type: 'spki', format: 'der' })
    ).subarray(-32)
    const payloadBytes = encoder.encode('{"synthetic":"legacy-v1"}')
    const message = signedMessage('inbox/sync', payloadBytes)
    const sig = new Uint8Array(nodeCrypto.sign(null, message, privateKey))

    expect(await verifyEd25519(bytesToBase64Url(rawPub), message, sig)).toBe(
      true
    )
  })
})
