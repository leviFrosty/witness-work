import { afterEach, describe, expect, it, vi } from 'vitest'
import interopVectors from '@shared/pq/interopVectors.json'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_ML_DSA_CONTEXT,
  PQ_PROOF_PROTOCOL_VERSION,
  type PqProofContext,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.byteLength; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

const realGlobalCrypto = globalThis.crypto

const setGlobalSubtle = (subtle: unknown) => {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: subtle === undefined ? undefined : { subtle },
  })
}

const loadWebProviderModule = async () => {
  vi.resetModules()
  return import('@/lib/serverAccount/accountProofProvider.web')
}

afterEach(() => {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: realGlobalCrypto,
  })
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('accountProofProvider.web', () => {
  it('does not probe crypto.subtle on module import', async () => {
    const subtleGetter = vi.fn(() => realGlobalCrypto.subtle)
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      get: () => ({
        get subtle() {
          return subtleGetter()
        },
      }),
    })
    await loadWebProviderModule()
    expect(subtleGetter).not.toHaveBeenCalled()
  })

  it('returns explicit discriminated webcrypto capability backed by real WebCrypto ML-DSA-65 and pins subtle', async () => {
    const mod = await loadWebProviderModule()
    const [first, second] = await Promise.all([
      mod.getAccountProofProvider(),
      mod.getAccountProofProvider(),
    ])
    expect(first).not.toBeNull()
    expect(second).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)

    if (!first || first.kind !== 'webcrypto') {
      throw new Error('Expected webcrypto account proof provider')
    }
    expect(first.provider).toBe('webcrypto')
    expect(first.algorithm).toBe(PQ_PROOF_ALGORITHM)
    expect(first.context).toBe(PQ_PROOF_ML_DSA_CONTEXT)

    setGlobalSubtle(undefined)

    for (const vector of interopVectors.vectors) {
      const seed = fromHex(vector.seedHex)
      const originalSeed = new Uint8Array(seed)
      const context: PqProofContext = {
        operation: vector.context.operation,
        subjectId: vector.context.subjectId,
        ...(vector.context.peerId ? { peerId: vector.context.peerId } : {}),
        keyEpoch: vector.context.keyEpoch,
        keyGeneration: vector.context.keyGeneration,
        payloadBytes: fromHex(vector.context.payloadHex),
      }

      const keypair = await first.deriveKeypair(seed)
      expect(seed).toEqual(originalSeed)
      expect(keypair.publicKey).toBe(vector.expectedPublicKey)
      expect(keypair.privateKey.extractable).toBe(false)

      const knownResult = await first.verifyProof(
        vector.proof,
        context,
        vector.expectedPublicKey
      )
      expect(knownResult).toEqual({
        ok: true,
        protocolVersion: PQ_PROOF_PROTOCOL_VERSION,
        publicKey: vector.expectedPublicKey,
      })

      await expect(
        first.signProof(context, {
          publicKey: keypair.publicKey,
          privateKey: {
            type: keypair.privateKey.type,
            extractable: true,
            algorithm: keypair.privateKey.algorithm,
            usages: keypair.privateKey.usages,
          },
        })
      ).rejects.toMatchObject({ code: 'invalidArgument' })
      const freshFromKey = await first.signProof(context, {
        publicKey: keypair.publicKey,
        privateKey: keypair.privateKey,
      })
      const freshFromSeed = await first.signProof(context, { seed })
      expect(seed).toEqual(originalSeed)

      expect(
        await first.verifyProof(freshFromKey, context, keypair.publicKeyBytes)
      ).toMatchObject({ ok: true, publicKey: vector.expectedPublicKey })
      expect(
        await first.verifyProof(
          freshFromSeed,
          context,
          vector.expectedPublicKey
        )
      ).toMatchObject({ ok: true, publicKey: vector.expectedPublicKey })

      const wrongContext: PqProofContext = {
        ...context,
        keyGeneration:
          context.keyGeneration === 0 ? 1 : context.keyGeneration - 1,
      }
      expect(
        await first.verifyProof(
          freshFromKey,
          wrongContext,
          vector.expectedPublicKey
        )
      ).toEqual({ ok: false, reason: 'verification_failed' })
    }
  })

  it('fails closed when WebCrypto or ML-DSA-65 is absent', async () => {
    setGlobalSubtle(undefined)
    const noCrypto = await loadWebProviderModule()
    expect(await noCrypto.getAccountProofProvider()).toBeNull()
    expect(await noCrypto.getAccountProofProvider()).toBeNull()

    setGlobalSubtle({
      importKey: vi.fn(async () => {
        throw new DOMException(
          'Unrecognized algorithm name',
          'NotSupportedError'
        )
      }),
      exportKey: vi.fn(),
      sign: vi.fn(),
      verify: vi.fn(),
      getPublicKey: vi.fn(),
    })
    const unsupportedAlg = await loadWebProviderModule()
    expect(await unsupportedAlg.getAccountProofProvider()).toBeNull()
  })

  it('fails closed if subtle lacks getPublicKey or ignores context or verifies everything as true', async () => {
    const realSubtle = realGlobalCrypto.subtle as unknown as PqSubtleCrypto

    const noGetPublicKey: Partial<PqSubtleCrypto> = {
      importKey: realSubtle.importKey.bind(realSubtle),
      exportKey: realSubtle.exportKey.bind(realSubtle),
      sign: realSubtle.sign.bind(realSubtle),
      verify: realSubtle.verify.bind(realSubtle),
    }
    setGlobalSubtle(noGetPublicKey)
    const modNoGetPub = await loadWebProviderModule()
    expect(await modNoGetPub.getAccountProofProvider()).toBeNull()

    const alwaysTrueVerify: PqSubtleCrypto = {
      importKey: realSubtle.importKey.bind(realSubtle),
      exportKey: realSubtle.exportKey.bind(realSubtle),
      sign: realSubtle.sign.bind(realSubtle),
      verify: vi.fn(async () => true),
      getPublicKey: realSubtle.getPublicKey!.bind(realSubtle),
    }
    setGlobalSubtle(alwaysTrueVerify)
    const modAlwaysTrue = await loadWebProviderModule()
    expect(await modAlwaysTrue.getAccountProofProvider()).toBeNull()

    const contextIgnoringSubtle: PqSubtleCrypto = {
      importKey: realSubtle.importKey.bind(realSubtle),
      exportKey: realSubtle.exportKey.bind(realSubtle),
      sign: (alg, key, data) => realSubtle.sign({ name: alg.name }, key, data),
      verify: (alg, key, sig, data) =>
        realSubtle.verify({ name: alg.name }, key, sig, data),
      getPublicKey: realSubtle.getPublicKey!.bind(realSubtle),
    }
    setGlobalSubtle(contextIgnoringSubtle)
    const modNoCtx = await loadWebProviderModule()
    expect(await modNoCtx.getAccountProofProvider()).toBeNull()
  })

  it('wipes transient seed snapshots and enforces size bounds and detached buffer checks', async () => {
    const realSubtle = realGlobalCrypto.subtle as unknown as PqSubtleCrypto
    const importedBuffers: Uint8Array[] = []
    const spySubtle: PqSubtleCrypto = {
      importKey: async (format, keyData, alg, extractable, usages) => {
        if (
          (format === 'raw-seed' || format === 'pkcs8') &&
          keyData instanceof Uint8Array
        ) {
          importedBuffers.push(keyData)
        }
        return realSubtle.importKey(format, keyData, alg, extractable, usages)
      },
      exportKey: realSubtle.exportKey.bind(realSubtle),
      sign: realSubtle.sign.bind(realSubtle),
      verify: realSubtle.verify.bind(realSubtle),
      getPublicKey: realSubtle.getPublicKey!.bind(realSubtle),
    }
    setGlobalSubtle(spySubtle)

    const mod = await loadWebProviderModule()
    const provider = await mod.getAccountProofProvider()
    if (!provider || provider.kind !== 'webcrypto') {
      throw new Error('Expected webcrypto provider')
    }
    for (const buf of importedBuffers) {
      expect(buf.every((byte) => byte === 0)).toBe(true)
    }

    importedBuffers.length = 0
    const vector = interopVectors.vectors[0]
    const validSeed = fromHex(vector.seedHex)
    const context: PqProofContext = {
      operation: vector.context.operation,
      subjectId: vector.context.subjectId,
      keyEpoch: vector.context.keyEpoch,
      keyGeneration: vector.context.keyGeneration,
      payloadBytes: fromHex(vector.context.payloadHex),
    }

    await provider.deriveKeypair(validSeed)
    await provider.signProof(context, { seed: validSeed })
    expect(importedBuffers.length).toBeGreaterThanOrEqual(2)
    for (const buf of importedBuffers) {
      expect(buf.every((byte) => byte === 0)).toBe(true)
    }

    await expect(
      provider.deriveKeypair(new Uint8Array(16))
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidSeed',
    })

    await expect(
      provider.signProof(
        {
          ...context,
          payloadBytes: new Uint8Array(
            mod.ACCOUNT_PROOF_PROVIDER_SIZES.maxPayloadBytes + 1
          ),
        },
        { seed: validSeed }
      )
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'inputTooLarge',
    })

    const detachedBuf = new ArrayBuffer(32)
    const detachedSeed = new Uint8Array(detachedBuf)
    structuredClone(detachedBuf, { transfer: [detachedBuf] })
    await expect(provider.deriveKeypair(detachedSeed)).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidArgument',
    })

    const detachedPayloadBuf = new ArrayBuffer(8)
    const detachedPayload = new Uint8Array(detachedPayloadBuf)
    structuredClone(detachedPayloadBuf, { transfer: [detachedPayloadBuf] })
    expect(
      await provider.verifyProof(
        vector.proof,
        { ...context, payloadBytes: detachedPayload },
        vector.expectedPublicKey
      )
    ).toEqual({ ok: false, reason: 'invalid_context' })

    const detachedKeyBuf = new ArrayBuffer(1952)
    const detachedKey = new Uint8Array(detachedKeyBuf)
    structuredClone(detachedKeyBuf, { transfer: [detachedKeyBuf] })
    expect(
      await provider.verifyProof(vector.proof, context, detachedKey)
    ).toEqual({ ok: false, reason: 'invalid_trusted_key' })
  })
})
