import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import interopVectors from '@shared/pq/interopVectors.json'
import {
  PQ_PROOF_ALGORITHM,
  PQ_PROOF_ML_DSA_CONTEXT,
  decodeStrictBase64Url,
  encodeProofSigningInput,
  unwrapMlDsa65PublicKeyFromSpki,
  wrapMlDsa65PublicKeyAsSpki,
  wrapMlDsa65SeedAsPkcs8,
  type PqSubtleCrypto,
} from '@shared/pq/proofs'
import { AccountProofsError } from '../../../modules/account-proofs/errorCodes'
import { AndroidAccountProofsError } from '../../../modules/android-account-proofs/errorCodes'

type PlatformOS = 'ios' | 'android' | 'web'

const ML_DSA_CONTEXT_BYTES = new TextEncoder().encode(PQ_PROOF_ML_DSA_CONTEXT)

const toOwned = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.byteLength; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

const getNodeSubtle = (): PqSubtleCrypto =>
  globalThis.crypto.subtle as unknown as PqSubtleCrypto

const makeRealMlDsaOps = (contextText: string = PQ_PROOF_ML_DSA_CONTEXT) => {
  const subtle = getNodeSubtle()
  const contextBytes = new TextEncoder().encode(contextText)
  const importPrivate = async (seed: Uint8Array) => {
    const pkcs8 = wrapMlDsa65SeedAsPkcs8(seed)
    try {
      return await subtle.importKey(
        'pkcs8',
        pkcs8,
        { name: PQ_PROOF_ALGORITHM },
        false,
        ['sign']
      )
    } finally {
      pkcs8.fill(0)
    }
  }
  const importPublic = async (publicKey: Uint8Array) => {
    const spki = wrapMlDsa65PublicKeyAsSpki(publicKey)
    return subtle.importKey('spki', spki, { name: PQ_PROOF_ALGORITHM }, false, [
      'verify',
    ])
  }
  return {
    publicKey: async (seed: Uint8Array): Promise<Uint8Array<ArrayBuffer>> => {
      const privateKey = await importPrivate(seed)
      const publicKeyCrypto = await subtle.getPublicKey!(privateKey, ['verify'])
      const spki = await subtle.exportKey('spki', publicKeyCrypto)
      const raw = unwrapMlDsa65PublicKeyFromSpki(
        new Uint8Array(spki as ArrayBuffer)
      )
      if (!raw) throw new Error('Failed to unwrap SPKI public key')
      return raw
    },
    sign: async (
      seed: Uint8Array,
      signingInput: Uint8Array
    ): Promise<Uint8Array<ArrayBuffer>> => {
      const privateKey = await importPrivate(seed)
      const sig = await subtle.sign(
        { name: PQ_PROOF_ALGORITHM, context: contextBytes },
        privateKey,
        toOwned(signingInput)
      )
      return new Uint8Array(sig)
    },
    verify: async (
      publicKey: Uint8Array,
      signingInput: Uint8Array,
      signature: Uint8Array
    ): Promise<boolean> => {
      const publicKeyCrypto = await importPublic(publicKey)
      return subtle.verify(
        { name: PQ_PROOF_ALGORITHM, context: contextBytes },
        publicKeyCrypto,
        toOwned(signature),
        toOwned(signingInput)
      )
    },
  }
}

type MockSetup = {
  platform: PlatformOS
  ios?: Partial<{
    getCapability: ReturnType<typeof vi.fn>
    publicKey: ReturnType<typeof vi.fn>
    sign: ReturnType<typeof vi.fn>
    verify: ReturnType<typeof vi.fn>
  }>
  android?: Partial<{
    isSupported: ReturnType<typeof vi.fn>
    derivePublicKey: ReturnType<typeof vi.fn>
    sign: ReturnType<typeof vi.fn>
    verify: ReturnType<typeof vi.fn>
  }>
}

async function loadProviderModule(setup: MockSetup) {
  vi.resetModules()
  const realOps = makeRealMlDsaOps()
  const iosMock = {
    ACCOUNT_PROOFS_ALGORITHM: PQ_PROOF_ALGORITHM,
    ACCOUNT_PROOFS_ML_DSA_CONTEXT: PQ_PROOF_ML_DSA_CONTEXT,
    AccountProofsError,
    classifyError: (error: unknown) =>
      error instanceof AccountProofsError ? error.code : null,
    getCapability:
      setup.ios?.getCapability ??
      vi.fn(async () => ({
        available: true as const,
        provider: 'apple-cryptokit' as const,
        algorithm: PQ_PROOF_ALGORITHM,
        context: PQ_PROOF_ML_DSA_CONTEXT,
      })),
    publicKey: setup.ios?.publicKey ?? vi.fn(realOps.publicKey),
    sign: setup.ios?.sign ?? vi.fn(realOps.sign),
    verify: setup.ios?.verify ?? vi.fn(realOps.verify),
  }
  const androidMock = {
    ANDROID_ACCOUNT_PROOFS_ALGORITHM: PQ_PROOF_ALGORITHM,
    ANDROID_ACCOUNT_PROOFS_CONTEXT: PQ_PROOF_ML_DSA_CONTEXT,
    AndroidAccountProofsError,
    classifyError: (error: unknown) =>
      error instanceof AndroidAccountProofsError ? error.code : null,
    isSupported: setup.android?.isSupported ?? vi.fn(() => true),
    derivePublicKey: setup.android?.derivePublicKey ?? vi.fn(realOps.publicKey),
    sign: setup.android?.sign ?? vi.fn(realOps.sign),
    verify: setup.android?.verify ?? vi.fn(realOps.verify),
  }

  vi.doMock('react-native', () => ({
    Platform: { OS: setup.platform },
  }))
  vi.doMock('../../../modules/account-proofs', () => iosMock)
  vi.doMock('../../../modules/android-account-proofs', () => androidMock)

  const mod = await import('@/lib/serverAccount/accountProofProvider')
  return { mod, iosMock, androidMock }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('accountProofProvider (native)', () => {
  it('does not run any probe on module import', async () => {
    const { iosMock, androidMock } = await loadProviderModule({
      platform: 'ios',
    })
    expect(iosMock.getCapability).not.toHaveBeenCalled()
    expect(iosMock.publicKey).not.toHaveBeenCalled()
    expect(iosMock.sign).not.toHaveBeenCalled()
    expect(iosMock.verify).not.toHaveBeenCalled()
    expect(androidMock.isSupported).not.toHaveBeenCalled()
    expect(androidMock.derivePublicKey).not.toHaveBeenCalled()
  })

  it('validates and returns the iOS Apple CryptoKit provider, caching single-flight without runtime switching', async () => {
    const { mod, iosMock, androidMock } = await loadProviderModule({
      platform: 'ios',
    })
    const [first, second] = await Promise.all([
      mod.getAccountProofProvider(),
      mod.getAccountProofProvider(),
    ])
    expect(first).not.toBeNull()
    expect(second).toBe(first)
    expect(Object.isFrozen(first)).toBe(true)
    expect(iosMock.getCapability).toHaveBeenCalledTimes(1)
    expect(androidMock.isSupported).not.toHaveBeenCalled()

    if (!first || first.kind !== 'native') {
      throw new Error('Expected native iOS provider')
    }
    expect(first.provider).toBe('apple-cryptokit')
    expect(first.algorithm).toBe('ML-DSA-65')
    expect(first.context).toBe('witness-work/pq-proof/v2')

    for (const vector of interopVectors.vectors) {
      const seed = fromHex(vector.seedHex)
      const signingInput = encodeProofSigningInput({
        operation: vector.context.operation,
        subjectId: vector.context.subjectId,
        ...(vector.context.peerId ? { peerId: vector.context.peerId } : {}),
        keyEpoch: vector.context.keyEpoch,
        keyGeneration: vector.context.keyGeneration,
        payloadBytes: fromHex(vector.context.payloadHex),
      })
      const expectedPk = decodeStrictBase64Url(vector.expectedPublicKey, 1952)!
      const knownSig = decodeStrictBase64Url(vector.proof.signature, 3309)!

      const derivedPk = await first.publicKey(seed)
      expect(derivedPk).toEqual(expectedPk)
      expect(await first.verify(derivedPk, signingInput, knownSig)).toBe(true)

      const freshSig = await first.sign(seed, signingInput)
      expect(freshSig.byteLength).toBe(3309)
      expect(await first.verify(derivedPk, signingInput, freshSig)).toBe(true)
    }
  })

  it('validates and returns the Android Bouncy Castle provider without touching iOS', async () => {
    const { mod, iosMock, androidMock } = await loadProviderModule({
      platform: 'android',
    })
    const provider = await mod.getAccountProofProvider()
    expect(provider).not.toBeNull()
    expect(iosMock.getCapability).not.toHaveBeenCalled()
    expect(androidMock.isSupported).toHaveBeenCalledTimes(1)

    if (!provider || provider.kind !== 'native') {
      throw new Error('Expected native Android provider')
    }
    expect(provider.provider).toBe('android-bouncycastle')
    expect(provider.algorithm).toBe('ML-DSA-65')
    expect(provider.context).toBe('witness-work/pq-proof/v2')

    const vector = interopVectors.vectors[1]
    const seed = fromHex(vector.seedHex)
    const signingInput = fromHex(vector.signingInputHex)
    const pk = await provider.publicKey(seed)
    const sig = await provider.sign(seed, signingInput)
    expect(await provider.verify(pk, signingInput, sig)).toBe(true)
    const tampered = toOwned(signingInput)
    tampered[0] ^= 0x01
    expect(await provider.verify(pk, tampered, sig)).toBe(false)
  })

  it('fails closed on older binaries with missing iOS or Android native bridges', async () => {
    const iosMissing = await loadProviderModule({
      platform: 'ios',
      ios: {
        getCapability: vi.fn(async () => ({
          available: false as const,
          reason: 'missing_bridge' as const,
        })),
      },
    })
    expect(await iosMissing.mod.getAccountProofProvider()).toBeNull()
    expect(await iosMissing.mod.getAccountProofProvider()).toBeNull()
    expect(iosMissing.iosMock.getCapability).toHaveBeenCalledTimes(1)
    expect(iosMissing.iosMock.publicKey).not.toHaveBeenCalled()

    const iosOldOs = await loadProviderModule({
      platform: 'ios',
      ios: {
        getCapability: vi.fn(async () => ({
          available: false as const,
          reason: 'unsupported_os' as const,
        })),
      },
    })
    expect(await iosOldOs.mod.getAccountProofProvider()).toBeNull()

    const androidMissing = await loadProviderModule({
      platform: 'android',
      android: {
        isSupported: vi.fn(() => false),
      },
    })
    expect(await androidMissing.mod.getAccountProofProvider()).toBeNull()
    expect(androidMissing.androidMock.derivePublicKey).not.toHaveBeenCalled()
  })

  it('fails closed on non-native platforms when native entry is loaded directly', async () => {
    const { mod, iosMock, androidMock } = await loadProviderModule({
      platform: 'web',
    })
    expect(await mod.getAccountProofProvider()).toBeNull()
    expect(iosMock.getCapability).not.toHaveBeenCalled()
    expect(androidMock.isSupported).not.toHaveBeenCalled()
  })

  it('fails closed if the native implementation uses the wrong ML-DSA context', async () => {
    const wrongCtx = makeRealMlDsaOps('witness-work/wrong-context/v1')
    const { mod } = await loadProviderModule({
      platform: 'ios',
      ios: {
        publicKey: vi.fn(wrongCtx.publicKey),
        sign: vi.fn(wrongCtx.sign),
        verify: vi.fn(wrongCtx.verify),
      },
    })
    expect(await mod.getAccountProofProvider()).toBeNull()
  })

  it('fails closed if native verify always returns true (negative sanity check)', async () => {
    const { mod } = await loadProviderModule({
      platform: 'android',
      android: {
        verify: vi.fn(async () => true),
      },
    })
    expect(await mod.getAccountProofProvider()).toBeNull()
  })

  it('fails closed if native publicKey returns a mismatched key', async () => {
    const { mod } = await loadProviderModule({
      platform: 'ios',
      ios: {
        publicKey: vi.fn(async () => new Uint8Array(1952).fill(7)),
      },
    })
    expect(await mod.getAccountProofProvider()).toBeNull()
  })

  it('fails closed if native sign rejects or returns an invalid signature length', async () => {
    const badLen = await loadProviderModule({
      platform: 'android',
      android: {
        sign: vi.fn(async () => new Uint8Array(100)),
      },
    })
    expect(await badLen.mod.getAccountProofProvider()).toBeNull()

    const throwing = await loadProviderModule({
      platform: 'ios',
      ios: {
        sign: vi.fn(async () => {
          throw new AccountProofsError('cryptoFailed')
        }),
      },
    })
    expect(await throwing.mod.getAccountProofProvider()).toBeNull()
  })

  it('snapshots and wipes transient seed buffers on success and error without mutating caller buffers', async () => {
    const realOps = makeRealMlDsaOps()
    const observedSeeds: Uint8Array[] = []
    let failNextSign = false

    const { mod } = await loadProviderModule({
      platform: 'ios',
      ios: {
        publicKey: vi.fn(async (seed: Uint8Array) => {
          observedSeeds.push(seed)
          return realOps.publicKey(seed)
        }),
        sign: vi.fn(async (seed: Uint8Array, input: Uint8Array) => {
          observedSeeds.push(seed)
          if (failNextSign) {
            throw new AccountProofsError('cryptoFailed')
          }
          return realOps.sign(seed, input)
        }),
        verify: vi.fn(realOps.verify),
      },
    })

    const provider = await mod.getAccountProofProvider()
    if (!provider || provider.kind !== 'native') {
      throw new Error('Expected native provider')
    }
    for (const seedBuf of observedSeeds) {
      expect(seedBuf.every((byte) => byte === 0)).toBe(true)
    }

    observedSeeds.length = 0
    const backing = new Uint8Array(64).fill(0xab)
    const slicedSeed = backing.subarray(10, 42)
    const originalSeedSnapshot = toOwned(slicedSeed)
    await provider.publicKey(slicedSeed)
    await provider.sign(slicedSeed, new Uint8Array([1, 2, 3]))
    failNextSign = true
    await expect(
      provider.sign(slicedSeed, new Uint8Array([1, 2, 3]))
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'cryptoFailed',
    })

    expect(observedSeeds.length).toBe(3)
    for (const seedBuf of observedSeeds) {
      expect(seedBuf).not.toBe(slicedSeed)
      expect(seedBuf.every((byte) => byte === 0)).toBe(true)
    }
    expect(slicedSeed).toEqual(originalSeedSnapshot)
  })

  it.each(['ios', 'android'] as const)(
    'strips %s provider diagnostics and preserves unavailable',
    async (platform) => {
      const { mod, iosMock, androidMock } = await loadProviderModule({
        platform,
      })
      const provider = await mod.getAccountProofProvider()
      if (!provider || provider.kind !== 'native')
        throw new Error('Expected native provider')
      const bridge = platform === 'ios' ? iosMock : androidMock
      const failure =
        platform === 'ios'
          ? new AccountProofsError('unavailable')
          : new AndroidAccountProofsError('unavailable')
      failure.message = 'private bridge diagnostic'
      bridge.sign.mockRejectedValueOnce(failure)
      await expect(
        provider.sign(new Uint8Array(32), new Uint8Array(1))
      ).rejects.toMatchObject({
        name: 'AccountProofProviderError',
        code: 'unavailable',
        message: 'Account proof provider operation failed (unavailable)',
      })
    }
  )

  it('enforces strict size bounds, detached buffer rejection, and mapped errors', async () => {
    const { mod } = await loadProviderModule({ platform: 'android' })
    const provider = await mod.getAccountProofProvider()
    if (!provider || provider.kind !== 'native') {
      throw new Error('Expected native provider')
    }
    const vector = interopVectors.vectors[0]
    const validSeed = fromHex(vector.seedHex)
    const validPk = decodeStrictBase64Url(vector.expectedPublicKey, 1952)!
    const validSig = decodeStrictBase64Url(vector.proof.signature, 3309)!

    await expect(provider.publicKey(new Uint8Array(31))).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidSeed',
    })
    await expect(
      provider.sign(new Uint8Array(33), new Uint8Array(1))
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidSeed',
    })
    await expect(
      provider.sign(
        validSeed,
        new Uint8Array(
          mod.ACCOUNT_PROOF_PROVIDER_SIZES.maxSigningInputBytes + 1
        )
      )
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'inputTooLarge',
    })
    await expect(
      provider.verify(new Uint8Array(10), new Uint8Array(1), validSig)
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidPublicKey',
    })
    await expect(
      provider.verify(validPk, new Uint8Array(1), new Uint8Array(10))
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidSignature',
    })
    await expect(
      provider.verify(
        validPk,
        new Uint8Array(
          mod.ACCOUNT_PROOF_PROVIDER_SIZES.maxSigningInputBytes + 1
        ),
        validSig
      )
    ).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'inputTooLarge',
    })

    const detachedBuffer = new ArrayBuffer(32)
    const detachedSeed = new Uint8Array(detachedBuffer)
    structuredClone(detachedBuffer, { transfer: [detachedBuffer] })
    await expect(provider.publicKey(detachedSeed)).rejects.toMatchObject({
      name: 'AccountProofProviderError',
      code: 'invalidArgument',
    })

    expect(
      mod.classifyAccountProofProviderError(
        new mod.AccountProofProviderError('unavailable')
      )
    ).toBe('unavailable')
    expect(mod.classifyAccountProofProviderError(new Error('other'))).toBeNull()
  })

  it('keeps both local Expo native modules packaged and force-loaded where required', () => {
    const repoPath = (relative: string) =>
      fileURLToPath(new URL(`../../../${relative}`, import.meta.url))

    const iosConfig = JSON.parse(
      readFileSync(
        repoPath('modules/account-proofs/expo-module.config.json'),
        'utf8'
      )
    )
    expect(iosConfig.platforms).toEqual(['ios'])
    expect(iosConfig.ios.modules).toEqual(['AccountProofsModule'])
    expect(
      existsSync(repoPath('modules/account-proofs/ios/AccountProofs.podspec'))
    ).toBe(true)

    const androidConfig = JSON.parse(
      readFileSync(
        repoPath('modules/android-account-proofs/expo-module.config.json'),
        'utf8'
      )
    )
    expect(androidConfig.platforms).toEqual(['android'])
    expect(androidConfig.android.modules).toEqual([
      'expo.modules.androidaccountproofs.AndroidAccountProofsModule',
    ])
    expect(
      existsSync(
        repoPath('modules/android-account-proofs/android/build.gradle')
      )
    ).toBe(true)

    const forceLoadPlugin = readFileSync(
      repoPath('plugins/with-force-load-local-modules.js'),
      'utf8'
    )
    expect(forceLoadPlugin).toContain("importName: 'AccountProofs'")
    expect(forceLoadPlugin).toContain("className: 'AccountProofsModule'")
    expect(ML_DSA_CONTEXT_BYTES.byteLength).toBe(24)
  })
})
