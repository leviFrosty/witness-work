import nodeCrypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import vectorsDoc from '@shared/pq/interopVectors.json'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_DOMAIN,
  PQ_PROOF_LIMITS,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  PQ_PROOF_SIZES,
  PqProofUnsupportedError,
  decodeStrictBase64Url,
  derivePqKeypairFromSeed,
  encodeBase64Url,
  encodeProofSigningInput,
  isPqProofSupported,
  parseProof,
  parseProofJson,
  signProof,
  unwrapMlDsa65PublicKeyFromSpki,
  verifyProof,
  wrapMlDsa65PublicKeyAsSpki,
  wrapMlDsa65SeedAsPkcs8,
  type PqProof,
  type PqProofContext,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'

const encoder = new TextEncoder()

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

function makeSeed(fill: number): Uint8Array<ArrayBuffer> {
  const seed = new Uint8Array(PQ_PROOF_SIZES.seedBytes)
  for (let i = 0; i < seed.length; i++) {
    seed[i] = (fill + i * 7) & 0xff
  }
  return seed
}

function makeBaseContext(overrides?: Partial<PqProofContext>): PqProofContext {
  return {
    operation: 'event/put',
    subjectId: 'inbox_synthetic_owner_a',
    peerId: 'inbox_synthetic_peer_b',
    keyEpoch: 2,
    keyGeneration: 5,
    payloadBytes: encoder.encode('{"synthetic":"payload"}'),
    ...overrides,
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

describe('shared/pq/proofs (ML-DSA-65 WebCrypto proofs)', () => {
  it('detects standards-based WebCrypto ML-DSA-65 support in Node 24', async () => {
    expect(await isPqProofSupported()).toBe(true)
  })

  it('derives deterministic non-extractable ML-DSA-65 keypairs from a 32-byte seed matching Node API interop', async () => {
    const seed = makeSeed(0x11)
    const snapshot = new Uint8Array(seed)
    const first = await derivePqKeypairFromSeed(seed)
    const second = await derivePqKeypairFromSeed(seed)

    expect(seed).toEqual(snapshot)
    expect(first.protocolVersion).toBe(PQ_PROOF_PROTOCOL_VERSION)
    expect(first.algorithm).toBe(PQ_PROOF_ALGORITHM)
    expect(first.privateKey.extractable).toBe(false)
    expect(second.privateKey.extractable).toBe(false)
    expect(first.publicKey).toBe(second.publicKey)
    expect(first.publicKey.length).toBe(PQ_PROOF_SIZES.publicKeyB64uLength)
    expect(first.publicKeyBytes.byteLength).toBe(PQ_PROOF_SIZES.publicKeyBytes)
    expect(first.publicKeyBytes).toEqual(second.publicKeyBytes)

    const realSubtle = globalThis.crypto.subtle as unknown as PqSubtleCrypto
    await expect(
      realSubtle.exportKey('pkcs8', first.privateKey)
    ).rejects.toThrow()
    await expect(
      realSubtle.exportKey('raw-seed', first.privateKey)
    ).rejects.toThrow()
    await expect(
      realSubtle.exportKey('jwk', first.privateKey)
    ).rejects.toThrow()

    const pkcs8OnlySubtle: PqSubtleCrypto = {
      importKey: (format, keyData, algorithm, extractable, keyUsages) => {
        if (format === 'raw-seed') {
          return Promise.reject(new Error('raw-seed unsupported'))
        }
        return realSubtle.importKey(
          format,
          keyData,
          algorithm,
          extractable,
          keyUsages
        )
      },
      exportKey: (...args) => realSubtle.exportKey(...args),
      getPublicKey: realSubtle.getPublicKey
        ? (...args) => realSubtle.getPublicKey!(...args)
        : undefined,
      sign: (...args) => realSubtle.sign(...args),
      verify: (...args) => realSubtle.verify(...args),
    }
    const viaPkcs8 = await derivePqKeypairFromSeed(seed, {
      subtle: pkcs8OnlySubtle,
    })
    expect(viaPkcs8.privateKey.extractable).toBe(false)
    expect(viaPkcs8.publicKey).toBe(first.publicKey)
    await expect(
      realSubtle.exportKey('pkcs8', viaPkcs8.privateKey)
    ).rejects.toThrow()
    await expect(
      realSubtle.exportKey('jwk', viaPkcs8.privateKey)
    ).rejects.toThrow()

    const nodePriv = nodeCrypto.createPrivateKey({
      key: Buffer.from(wrapMlDsa65SeedAsPkcs8(seed)),
      format: 'der',
      type: 'pkcs8',
    })
    const nodeSpki = new Uint8Array(
      nodeCrypto.createPublicKey(nodePriv).export({
        type: 'spki',
        format: 'der',
      })
    )
    const unwrapped = unwrapMlDsa65PublicKeyFromSpki(nodeSpki)
    expect(unwrapped).not.toBeNull()
    expect(encodeBase64Url(unwrapped!)).toBe(first.publicKey)
    expect(wrapMlDsa65PublicKeyAsSpki(first.publicKeyBytes)).toEqual(nodeSpki)
  })

  it('snapshots mutable seed, payloadBytes, and trustedPublicKey synchronously before async waits', async () => {
    const originalSeed = makeSeed(0x19)
    const expectedKeypair = await derivePqKeypairFromSeed(originalSeed)

    const mutableSeedForDerive = new Uint8Array(originalSeed)
    const derivePromise = derivePqKeypairFromSeed(mutableSeedForDerive)
    mutableSeedForDerive.fill(0xff)
    const derived = await derivePromise
    expect(derived.publicKey).toBe(expectedKeypair.publicKey)

    const originalPayload = encoder.encode('{"synthetic":"snapshot-check"}')
    const mutablePayload = new Uint8Array(originalPayload)
    const mutableSeedForSign = new Uint8Array(originalSeed)
    const signPromise = signProof(
      makeBaseContext({ payloadBytes: mutablePayload }),
      { seed: mutableSeedForSign }
    )
    mutablePayload.fill(0xaa)
    mutableSeedForSign.fill(0xbb)
    const signedProof = await signPromise
    expect(signedProof.publicKey).toBe(expectedKeypair.publicKey)

    const verifyPayload = new Uint8Array(originalPayload)
    const mutableTrustedKey = new Uint8Array(expectedKeypair.publicKeyBytes)
    const verifyPromise = verifyProof(
      signedProof,
      makeBaseContext({ payloadBytes: verifyPayload }),
      mutableTrustedKey
    )
    verifyPayload.fill(0xcc)
    mutableTrustedKey.fill(0xdd)
    expect(await verifyPromise).toEqual({
      ok: true,
      protocolVersion: 2,
      publicKey: expectedKeypair.publicKey,
    })

    expect(
      await verifyProof(
        signedProof,
        makeBaseContext({ payloadBytes: mutablePayload }),
        expectedKeypair.publicKey
      )
    ).toEqual({
      ok: false,
      reason: 'verification_failed',
    })
  })

  it('rejects invalid seed lengths and non-Uint8Array seeds', async () => {
    await expect(
      derivePqKeypairFromSeed(new Uint8Array(31))
    ).rejects.toThrowError(/32 bytes/)
    await expect(
      derivePqKeypairFromSeed(new Uint8Array(33))
    ).rejects.toThrowError(/32 bytes/)
    await expect(
      derivePqKeypairFromSeed('not-bytes' as unknown as Uint8Array)
    ).rejects.toThrowError(TypeError)
  })

  it('verifies all frozen synthetic Node API interop vectors', async () => {
    expect(vectorsDoc.protocolVersion).toBe(PQ_PROOF_PROTOCOL_VERSION)
    expect(vectorsDoc.algorithm).toBe(PQ_PROOF_ALGORITHM)
    expect(vectorsDoc.domain).toBe(PQ_PROOF_DOMAIN)
    expect(vectorsDoc.mlDsaContext).toBe(PQ_PROOF_ML_DSA_CONTEXT)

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
      expect(keypair.publicKey).toBe(vector.expectedPublicKey)

      const signingInput = encodeProofSigningInput(context)
      expect(bytesToHex(signingInput)).toBe(vector.signingInputHex)

      const verifiedFrozen = await verifyProof(
        vector.proof,
        context,
        vector.expectedPublicKey
      )
      expect(verifiedFrozen).toEqual({
        ok: true,
        protocolVersion: 2,
        publicKey: vector.expectedPublicKey,
      })

      const freshProof = await signProof(context, keypair)
      expect(freshProof.protocolVersion).toBe(2)
      expect(freshProof.publicKey).toBe(vector.expectedPublicKey)
      expect(freshProof.signature.length).toBe(
        PQ_PROOF_SIZES.signatureB64uLength
      )
      expect(
        await verifyProof(freshProof, context, keypair.publicKeyBytes)
      ).toEqual({
        ok: true,
        protocolVersion: 2,
        publicKey: vector.expectedPublicKey,
      })

      const nodePub = nodeCrypto.createPublicKey({
        key: Buffer.from(wrapMlDsa65PublicKeyAsSpki(keypair.publicKeyBytes)),
        format: 'der',
        type: 'spki',
      })
      const sigBytes = decodeStrictBase64Url(
        freshProof.signature,
        PQ_PROOF_SIZES.signatureBytes
      )
      expect(sigBytes).not.toBeNull()
      expect(
        nodeCrypto.verify(
          null,
          signingInput,
          { key: nodePub, context: encoder.encode(PQ_PROOF_ML_DSA_CONTEXT) },
          sigBytes!
        )
      ).toBe(true)
      expect(
        nodeCrypto.verify(
          null,
          signingInput,
          { key: nodePub, context: encoder.encode('witness-work/pq-proof/v1') },
          sigBytes!
        )
      ).toBe(false)
      expect(nodeCrypto.verify(null, signingInput, nodePub, sigBytes!)).toBe(
        false
      )
    }
  })

  it('binds operation, subjectId, peerId, keyEpoch, keyGeneration, and exact payloadBytes', async () => {
    const keypair = await derivePqKeypairFromSeed(makeSeed(0x22))
    const context = makeBaseContext()
    const proof = await signProof(context, keypair)

    expect(await verifyProof(proof, context, keypair.publicKey)).toEqual({
      ok: true,
      protocolVersion: 2,
      publicKey: keypair.publicKey,
    })

    expect(
      await verifyProof(
        proof,
        { ...context, operation: 'card/put' },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(
        proof,
        { ...context, subjectId: 'inbox_synthetic_owner_other' },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(
        proof,
        { ...context, peerId: 'inbox_synthetic_peer_other' },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(
        proof,
        { ...context, peerId: undefined },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(
        proof,
        {
          ...context,
          subjectId: context.peerId!,
          peerId: context.subjectId,
        },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(proof, { ...context, keyEpoch: 3 }, keypair.publicKey)
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(
        proof,
        { ...context, keyGeneration: 6 },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    expect(
      await verifyProof(
        proof,
        {
          ...context,
          keyEpoch: context.keyGeneration,
          keyGeneration: context.keyEpoch,
        },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    const flippedPayload = new Uint8Array(context.payloadBytes)
    flippedPayload[0] ^= 0x01
    expect(
      await verifyProof(
        proof,
        { ...context, payloadBytes: flippedPayload },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    const extendedPayload = new Uint8Array(context.payloadBytes.byteLength + 1)
    extendedPayload.set(context.payloadBytes, 0)
    expect(
      await verifyProof(
        proof,
        { ...context, payloadBytes: extendedPayload },
        keypair.publicKey
      )
    ).toEqual({ ok: false, reason: 'verification_failed' })

    const backed = new Uint8Array(context.payloadBytes.byteLength + 12).fill(
      0xee
    )
    backed.set(context.payloadBytes, 5)
    const slice = backed.subarray(5, 5 + context.payloadBytes.byteLength)
    expect(
      await verifyProof(
        proof,
        { ...context, payloadBytes: slice },
        keypair.publicKey
      )
    ).toEqual({
      ok: true,
      protocolVersion: 2,
      publicKey: keypair.publicKey,
    })
  })

  it('rejects missing, legacy v1, unknown version, extra fields, and untrusted keys with no fallback', async () => {
    const trusted = await derivePqKeypairFromSeed(makeSeed(0x33))
    const attacker = await derivePqKeypairFromSeed(makeSeed(0x44))
    const context = makeBaseContext()
    const validProof = await signProof(context, trusted)
    const attackerProof = await signProof(context, attacker)

    expect(await verifyProof(undefined, context, trusted.publicKey)).toEqual({
      ok: false,
      reason: 'missing_proof',
    })
    expect(await verifyProof(null, context, trusted.publicKey)).toEqual({
      ok: false,
      reason: 'missing_proof',
    })
    expect(
      await verifyProof(
        {
          protocolVersion: 1,
          publicKey: validProof.publicKey,
          signature: validProof.signature,
        },
        context,
        trusted.publicKey
      )
    ).toEqual({ ok: false, reason: 'unsupported_version' })
    expect(
      await verifyProof(
        {
          protocolVersion: 3,
          publicKey: validProof.publicKey,
          signature: validProof.signature,
        },
        context,
        trusted.publicKey
      )
    ).toEqual({ ok: false, reason: 'unsupported_version' })
    expect(
      await verifyProof(
        {
          protocolVersion: '2',
          publicKey: validProof.publicKey,
          signature: validProof.signature,
        },
        context,
        trusted.publicKey
      )
    ).toEqual({ ok: false, reason: 'unsupported_version' })
    expect(
      await verifyProof(
        { payload: 'legacy', signature: 'legacy' },
        context,
        trusted.publicKey
      )
    ).toEqual({ ok: false, reason: 'unsupported_version' })
    expect(
      await verifyProof(
        { ...validProof, extra: true },
        context,
        trusted.publicKey
      )
    ).toEqual({ ok: false, reason: 'invalid_proof_shape' })

    expect(
      await verifyProof(attackerProof, context, trusted.publicKey)
    ).toEqual({
      ok: false,
      reason: 'key_mismatch',
    })

    expect(
      await verifyProof(
        { ...attackerProof, publicKey: trusted.publicKey },
        context,
        trusted.publicKey
      )
    ).toEqual({
      ok: false,
      reason: 'verification_failed',
    })

    expect(await verifyProof(validProof, context, '')).toEqual({
      ok: false,
      reason: 'invalid_trusted_key',
    })
    expect(await verifyProof(validProof, context, new Uint8Array(32))).toEqual({
      ok: false,
      reason: 'invalid_trusted_key',
    })
  })

  it('enforces strict canonical base64url and byte/size limits', async () => {
    const keypair = await derivePqKeypairFromSeed(makeSeed(0x55))
    const context = makeBaseContext()
    const validProof = await signProof(context, keypair)

    expect(decodeStrictBase64Url('AQ==')).toBeNull()
    expect(decodeStrictBase64Url('ab+c')).toBeNull()
    expect(decodeStrictBase64Url('ab/c')).toBeNull()
    expect(decodeStrictBase64Url('abc\n')).toBeNull()
    expect(decodeStrictBase64Url('AB')).toBeNull()
    expect(decodeStrictBase64Url('AAB')).toBeNull()
    expect(decodeStrictBase64Url('AA', 1)).toEqual(new Uint8Array([0]))

    const nonCanonicalPub = `${validProof.publicKey.slice(0, -1)}B`
    expect(parseProof({ ...validProof, publicKey: nonCanonicalPub })).toEqual({
      ok: false,
      reason: 'invalid_public_key',
    })
    expect(
      parseProof({ ...validProof, publicKey: `${validProof.publicKey}=` })
    ).toEqual({ ok: false, reason: 'invalid_public_key' })
    expect(
      parseProof({
        ...validProof,
        signature: `${validProof.signature.slice(0, -1)}/`,
      })
    ).toEqual({ ok: false, reason: 'invalid_signature' })

    const serialized = JSON.stringify(validProof)
    expect(serialized.length).toBeLessThanOrEqual(
      PQ_PROOF_LIMITS.maxProofJsonBytes
    )
    expect(parseProofJson(serialized)).toEqual({ ok: true, proof: validProof })
    expect(parseProofJson('')).toEqual({ ok: false, reason: 'missing_proof' })
    expect(
      parseProofJson(' '.repeat(PQ_PROOF_LIMITS.maxProofJsonBytes + 1))
    ).toEqual({ ok: false, reason: 'payload_too_large' })

    const maxOp = 'a'.repeat(PQ_PROOF_LIMITS.maxOperationLength)
    const tooLongOp = 'a'.repeat(PQ_PROOF_LIMITS.maxOperationLength + 1)
    expect(
      encodeProofSigningInput({ ...context, operation: maxOp })
    ).toBeInstanceOf(Uint8Array)
    expect(() =>
      encodeProofSigningInput({ ...context, operation: tooLongOp })
    ).toThrowError(RangeError)
    expect(() =>
      encodeProofSigningInput({ ...context, operation: 'bad op' })
    ).toThrowError(RangeError)
    expect(() =>
      encodeProofSigningInput({
        ...context,
        subjectId: 'x'.repeat(PQ_PROOF_LIMITS.maxSubjectIdLength + 1),
      })
    ).toThrowError(RangeError)
    expect(() =>
      encodeProofSigningInput({ ...context, peerId: '' })
    ).toThrowError(RangeError)
    expect(() =>
      encodeProofSigningInput({ ...context, keyEpoch: -1 })
    ).toThrowError(RangeError)
    expect(() =>
      encodeProofSigningInput({ ...context, keyGeneration: 1.5 })
    ).toThrowError(RangeError)

    const maxPayloadContext = makeBaseContext({
      payloadBytes: new Uint8Array(PQ_PROOF_LIMITS.maxPayloadBytes),
    })
    const maxPayloadProof = await signProof(maxPayloadContext, keypair)
    expect(
      await verifyProof(maxPayloadProof, maxPayloadContext, keypair.publicKey)
    ).toEqual({
      ok: true,
      protocolVersion: 2,
      publicKey: keypair.publicKey,
    })

    const overPayloadContext = makeBaseContext({
      payloadBytes: new Uint8Array(PQ_PROOF_LIMITS.maxPayloadBytes + 1),
    })
    await expect(signProof(overPayloadContext, keypair)).rejects.toThrowError(
      RangeError
    )
    expect(
      await verifyProof(validProof, overPayloadContext, keypair.publicKey)
    ).toEqual({
      ok: false,
      reason: 'payload_too_large',
    })
  })

  it('fails closed when WebCrypto ML-DSA-65 is unavailable, lacks getPublicKey, or ignores context', async () => {
    const keypair = await derivePqKeypairFromSeed(makeSeed(0x66))
    const context = makeBaseContext()
    const validProof: PqProof = await signProof(context, keypair)

    expect(await isPqProofSupported({ subtle: undefined })).toBe(false)
    await expect(
      derivePqKeypairFromSeed(makeSeed(0x66), { subtle: undefined })
    ).rejects.toBeInstanceOf(PqProofUnsupportedError)
    await expect(
      signProof(context, { seed: makeSeed(0x66) }, { subtle: undefined })
    ).rejects.toBeInstanceOf(PqProofUnsupportedError)
    expect(
      await verifyProof(validProof, context, keypair.publicKey, {
        subtle: undefined,
      })
    ).toEqual({
      ok: false,
      reason: 'provider_unavailable',
    })

    const unsupported = makeUnsupportedSubtle()
    expect(await isPqProofSupported({ subtle: unsupported })).toBe(false)
    expect(
      await verifyProof(validProof, context, keypair.publicKey, {
        subtle: unsupported,
      })
    ).toEqual({
      ok: false,
      reason: 'provider_unavailable',
    })

    const realSubtle = globalThis.crypto.subtle as unknown as PqSubtleCrypto
    let exportJwkCalled = false
    const noGetPublicKeySubtle: PqSubtleCrypto = {
      importKey: (...args) => realSubtle.importKey(...args),
      exportKey: (format, key) => {
        if (format === 'jwk') exportJwkCalled = true
        return realSubtle.exportKey(format, key)
      },
      sign: (...args) => realSubtle.sign(...args),
      verify: (...args) => realSubtle.verify(...args),
    }
    expect(await isPqProofSupported({ subtle: noGetPublicKeySubtle })).toBe(
      false
    )
    await expect(
      derivePqKeypairFromSeed(makeSeed(0x66), { subtle: noGetPublicKeySubtle })
    ).rejects.toBeInstanceOf(PqProofUnsupportedError)
    expect(
      await verifyProof(validProof, context, keypair.publicKey, {
        subtle: noGetPublicKeySubtle,
      })
    ).toEqual({
      ok: false,
      reason: 'provider_unavailable',
    })
    expect(exportJwkCalled).toBe(false)

    const contextIgnoringSubtle: PqSubtleCrypto = {
      importKey: (...args) => realSubtle.importKey(...args),
      exportKey: (...args) => realSubtle.exportKey(...args),
      getPublicKey: realSubtle.getPublicKey
        ? (...args) => realSubtle.getPublicKey!(...args)
        : undefined,
      sign: (alg, key, data) => realSubtle.sign({ name: alg.name }, key, data),
      verify: (alg, key, sig, data) =>
        realSubtle.verify({ name: alg.name }, key, sig, data),
    }
    expect(await isPqProofSupported({ subtle: contextIgnoringSubtle })).toBe(
      false
    )
    expect(
      await verifyProof(validProof, context, keypair.publicKey, {
        subtle: contextIgnoringSubtle,
      })
    ).toEqual({
      ok: false,
      reason: 'provider_unavailable',
    })
  })

  it('completes representative sign and verify iterations within practical bounds', async () => {
    const keypair = await derivePqKeypairFromSeed(makeSeed(0x77))
    const context = makeBaseContext({
      payloadBytes: new Uint8Array(1024).fill(0x3c),
    })

    const iterations = 10
    const signStart = performance.now()
    let lastProof: PqProof | null = null
    for (let i = 0; i < iterations; i++) {
      lastProof = await signProof(context, keypair)
    }
    const signAvgMs = (performance.now() - signStart) / iterations

    const verifyStart = performance.now()
    for (let i = 0; i < iterations; i++) {
      const res = await verifyProof(lastProof!, context, keypair.publicKey)
      expect(res.ok).toBe(true)
    }
    const verifyAvgMs = (performance.now() - verifyStart) / iterations

    expect(signAvgMs).toBeLessThan(100)
    expect(verifyAvgMs).toBeLessThan(100)
  })
})
