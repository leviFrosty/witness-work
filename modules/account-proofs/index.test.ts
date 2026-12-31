import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  platform: 'ios',
  native: null as Record<string, unknown> | null,
}))

vi.mock('expo-modules-core', () => ({
  Platform: {
    get OS() {
      return runtime.platform
    },
  },
  requireOptionalNativeModule: () => runtime.native,
}))

const makeSeed = (fill = 0x11) => new Uint8Array(32).fill(fill)
const makePublicKey = (fill = 0x22) => new Uint8Array(1952).fill(fill)
const makeSignature = (fill = 0x33) => new Uint8Array(3309).fill(fill)

const makeDeferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeNative = (overrides: Record<string, unknown> = {}) => ({
  accountProofsVersion: 1,
  isAvailable: vi.fn(async () => true),
  publicKey: vi.fn(async () => makePublicKey()),
  sign: vi.fn(async () => makeSignature()),
  verify: vi.fn(async () => true),
  ...overrides,
})

beforeEach(() => {
  vi.resetModules()
  runtime.platform = 'ios'
  runtime.native = null
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('account-proofs capability and unavailable paths', () => {
  it.each(['android', 'web'] as const)(
    'returns unavailable on %s even if a native mock exists',
    async (platform) => {
      runtime.platform = platform
      runtime.native = makeNative()
      const mod = await import('./index')

      expect(await mod.getCapability()).toEqual({
        available: false,
        reason: 'unsupported_platform',
      })
      expect(await mod.isAvailable()).toBe(false)
      await expect(mod.publicKey(makeSeed())).rejects.toMatchObject({
        name: 'AccountProofsError',
        code: 'unavailable',
      })
      await expect(
        mod.sign(makeSeed(), new Uint8Array([1, 2, 3]))
      ).rejects.toMatchObject({
        name: 'AccountProofsError',
        code: 'unavailable',
      })
      await expect(
        mod.verify(makePublicKey(), new Uint8Array([1, 2, 3]), makeSignature())
      ).rejects.toMatchObject({
        name: 'AccountProofsError',
        code: 'unavailable',
      })
    }
  )

  it('returns missing_bridge on iOS when the native module is absent', async () => {
    runtime.platform = 'ios'
    runtime.native = null
    const mod = await import('./index')

    expect(await mod.getCapability()).toEqual({
      available: false,
      reason: 'missing_bridge',
    })
    expect(await mod.isAvailable()).toBe(false)
    await expect(mod.publicKey(makeSeed())).rejects.toMatchObject({
      code: 'unavailable',
    })
  })

  it('returns missing_bridge on iOS when native bridge version is missing or incomplete', async () => {
    runtime.platform = 'ios'
    runtime.native = { isAvailable: vi.fn(async () => true) }
    const mod = await import('./index')

    expect(await mod.getCapability()).toEqual({
      available: false,
      reason: 'missing_bridge',
    })
    expect(await mod.isAvailable()).toBe(false)
    await expect(
      mod.sign(makeSeed(), new Uint8Array([1]))
    ).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('returns unsupported_os on iOS < 26 and zeroizes temporary seed snapshots in finally', async () => {
    runtime.platform = 'ios'
    runtime.native = makeNative({
      isAvailable: vi.fn(async () => false),
    })
    const mod = await import('./index')

    expect(await mod.getCapability()).toEqual({
      available: false,
      reason: 'unsupported_os',
    })
    expect(await mod.isAvailable()).toBe(false)

    const seedForPub = makeSeed(0x61)
    const seedForSign = makeSeed(0x62)
    const zeroedCopies: Uint8Array[] = []
    const originalFill = Uint8Array.prototype.fill
    vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (
      this: Uint8Array,
      value: number,
      start?: number,
      end?: number
    ) {
      if (value === 0 && this.byteLength === 32) {
        zeroedCopies.push(this)
      }
      return originalFill.call(this, value, start, end)
    })

    await expect(mod.publicKey(seedForPub)).rejects.toMatchObject({
      code: 'unavailable',
    })
    await expect(
      mod.sign(seedForSign, new Uint8Array([1]))
    ).rejects.toMatchObject({
      code: 'unavailable',
    })
    await expect(
      mod.verify(makePublicKey(), new Uint8Array([1]), makeSignature())
    ).rejects.toMatchObject({
      code: 'unavailable',
    })

    expect(zeroedCopies).toHaveLength(2)
    expect(zeroedCopies[0]).not.toBe(seedForPub)
    expect(zeroedCopies[1]).not.toBe(seedForSign)
    expect(zeroedCopies[0]).toEqual(new Uint8Array(32))
    expect(zeroedCopies[1]).toEqual(new Uint8Array(32))
    expect(seedForPub).toEqual(new Uint8Array(32).fill(0x61))
    expect(seedForSign).toEqual(new Uint8Array(32).fill(0x62))
  })

  it('zeroizes temporary seed snapshots when native isAvailable rejects', async () => {
    runtime.platform = 'ios'
    runtime.native = makeNative({
      isAvailable: vi.fn(async () => {
        throw new Error('bridge fault')
      }),
    })
    const mod = await import('./index')

    const seed = makeSeed(0x63)
    const zeroedCopies: Uint8Array[] = []
    const originalFill = Uint8Array.prototype.fill
    vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (
      this: Uint8Array,
      value: number,
      start?: number,
      end?: number
    ) {
      if (value === 0 && this.byteLength === 32) {
        zeroedCopies.push(this)
      }
      return originalFill.call(this, value, start, end)
    })

    await expect(mod.publicKey(seed)).rejects.toMatchObject({
      code: 'unavailable',
    })
    expect(zeroedCopies).toHaveLength(1)
    expect(zeroedCopies[0]).not.toBe(seed)
    expect(zeroedCopies[0]).toEqual(new Uint8Array(32))
    expect(seed).toEqual(new Uint8Array(32).fill(0x63))
  })
})

describe('account-proofs iOS 26+ bridge contract', () => {
  it('exposes only the narrow public API with no private key export or storage methods', async () => {
    runtime.native = makeNative()
    const mod = await import('./index')
    expect(Object.keys(mod).sort()).toEqual([
      'ACCOUNT_PROOFS_ALGORITHM',
      'ACCOUNT_PROOFS_ML_DSA_CONTEXT',
      'ACCOUNT_PROOFS_SIZES',
      'AccountProofsError',
      'classifyError',
      'getCapability',
      'isAvailable',
      'publicKey',
      'sign',
      'verify',
    ])
    expect(mod.ACCOUNT_PROOFS_ALGORITHM).toBe('ML-DSA-65')
    expect(mod.ACCOUNT_PROOFS_ML_DSA_CONTEXT).toBe('witness-work/pq-proof/v2')
    expect(mod.ACCOUNT_PROOFS_SIZES).toEqual({
      seedBytes: 32,
      publicKeyBytes: 1952,
      signatureBytes: 3309,
      maxSigningInputBytes: 256 * 1024 + 512,
    })
  })

  it('reports full capability on iOS 26+', async () => {
    runtime.native = makeNative()
    const mod = await import('./index')

    expect(await mod.getCapability()).toEqual({
      available: true,
      provider: 'apple-cryptokit',
      algorithm: 'ML-DSA-65',
      context: 'witness-work/pq-proof/v2',
    })
    expect(await mod.isAvailable()).toBe(true)
  })

  it('copies and zeroizes the temporary seed buffer for publicKey without mutating caller bytes', async () => {
    let observedSeed: Uint8Array | null = null
    let observedSeedSnapshot: Uint8Array | null = null
    const native = makeNative({
      publicKey: vi.fn(async (seed: Uint8Array) => {
        observedSeed = seed
        observedSeedSnapshot = new Uint8Array(seed)
        return makePublicKey(0x44)
      }),
    })
    runtime.native = native
    const mod = await import('./index')

    const backing = new Uint8Array(40).fill(0xaa)
    const slice = backing.subarray(4, 36)
    slice.fill(0x55)

    const result = await mod.publicKey(slice)
    expect(result).toBeInstanceOf(Uint8Array)
    expect(result.byteLength).toBe(1952)
    expect(result[0]).toBe(0x44)
    expect(observedSeed).not.toBe(slice)
    expect(observedSeed!.byteOffset).toBe(0)
    expect(observedSeedSnapshot!).toEqual(new Uint8Array(32).fill(0x55))
    expect(observedSeed!).toEqual(new Uint8Array(32).fill(0))
    expect(slice).toEqual(new Uint8Array(32).fill(0x55))
  })

  it('snapshots buffers synchronously before the first await for publicKey, sign, and verify', async () => {
    const pubAvail = makeDeferred<boolean>()
    const signAvail = makeDeferred<boolean>()
    const verifyAvail = makeDeferred<boolean>()

    let seenPubSeed: Uint8Array | null = null
    let seenPubSeedRef: Uint8Array | null = null
    let seenSignSeed: Uint8Array | null = null
    let seenSignSeedRef: Uint8Array | null = null
    let seenSignInput: Uint8Array | null = null
    let seenVerifyPub: Uint8Array | null = null
    let seenVerifyInput: Uint8Array | null = null
    let seenVerifySig: Uint8Array | null = null

    let availCall = 0
    const native = makeNative({
      isAvailable: vi.fn(() => {
        availCall += 1
        if (availCall === 1) return pubAvail.promise
        if (availCall === 2) return signAvail.promise
        return verifyAvail.promise
      }),
      publicKey: vi.fn(async (seed: Uint8Array) => {
        seenPubSeedRef = seed
        seenPubSeed = new Uint8Array(seed)
        return makePublicKey(0x91)
      }),
      sign: vi.fn(async (seed: Uint8Array, input: Uint8Array) => {
        seenSignSeedRef = seed
        seenSignSeed = new Uint8Array(seed)
        seenSignInput = new Uint8Array(input)
        return makeSignature(0x92)
      }),
      verify: vi.fn(
        async (pub: Uint8Array, input: Uint8Array, sig: Uint8Array) => {
          seenVerifyPub = new Uint8Array(pub)
          seenVerifyInput = new Uint8Array(input)
          seenVerifySig = new Uint8Array(sig)
          return true
        }
      ),
    })
    runtime.native = native
    const mod = await import('./index')

    const pubSeed = makeSeed(0x1a)
    const pubPromise = mod.publicKey(pubSeed)
    pubSeed.fill(0)
    pubAvail.resolve(true)
    const pubResult = await pubPromise
    expect(pubResult[0]).toBe(0x91)
    expect(seenPubSeed!).toEqual(new Uint8Array(32).fill(0x1a))
    expect(seenPubSeedRef!).toEqual(new Uint8Array(32))

    const signSeed = makeSeed(0x2b)
    const signInput = new Uint8Array([0, 10, 20, 30, 40, 0]).subarray(1, 5)
    const signPromise = mod.sign(signSeed, signInput)
    signSeed.fill(0)
    signInput.fill(0xff)
    signAvail.resolve(true)
    const sigResult = await signPromise
    expect(sigResult[0]).toBe(0x92)
    expect(seenSignSeed!).toEqual(new Uint8Array(32).fill(0x2b))
    expect(seenSignSeedRef!).toEqual(new Uint8Array(32))
    expect(seenSignInput!).toEqual(new Uint8Array([10, 20, 30, 40]))

    const verifyPub = makePublicKey(0x3c)
    const verifyInput = new Uint8Array([0, 50, 60, 70, 0]).subarray(1, 4)
    const verifySig = makeSignature(0x4d)
    const verifyPromise = mod.verify(verifyPub, verifyInput, verifySig)
    verifyPub.fill(0)
    verifyInput.fill(0)
    verifySig.fill(0)
    verifyAvail.resolve(true)
    expect(await verifyPromise).toBe(true)
    expect(seenVerifyPub!).toEqual(new Uint8Array(1952).fill(0x3c))
    expect(seenVerifyInput!).toEqual(new Uint8Array([50, 60, 70]))
    expect(seenVerifySig!).toEqual(new Uint8Array(3309).fill(0x4d))
  })

  it('enforces exact input size bounds for sign and verify', async () => {
    const native = makeNative()
    runtime.native = native
    const mod = await import('./index')

    const maxInput = new Uint8Array(256 * 1024 + 512)
    const tooLargeInput = new Uint8Array(256 * 1024 + 513)

    const sig = await mod.sign(makeSeed(), maxInput)
    expect(sig.byteLength).toBe(3309)
    expect(await mod.verify(makePublicKey(), maxInput, sig)).toBe(true)

    await expect(mod.sign(makeSeed(), tooLargeInput)).rejects.toMatchObject({
      code: 'inputTooLarge',
    })
    await expect(
      mod.verify(makePublicKey(), tooLargeInput, makeSignature())
    ).rejects.toMatchObject({
      code: 'inputTooLarge',
    })

    await expect(mod.publicKey(new Uint8Array(31))).rejects.toMatchObject({
      code: 'invalidSeed',
    })
    await expect(mod.publicKey(new Uint8Array(33))).rejects.toMatchObject({
      code: 'invalidSeed',
    })
    await expect(
      mod.sign(new Uint8Array(0), new Uint8Array([1]))
    ).rejects.toMatchObject({
      code: 'invalidSeed',
    })
    await expect(
      mod.verify(new Uint8Array(1951), new Uint8Array([1]), makeSignature())
    ).rejects.toMatchObject({
      code: 'invalidPublicKey',
    })
    await expect(
      mod.verify(makePublicKey(), new Uint8Array([1]), new Uint8Array(3308))
    ).rejects.toMatchObject({
      code: 'invalidSignature',
    })
    await expect(
      mod.publicKey('not-bytes' as unknown as Uint8Array)
    ).rejects.toMatchObject({
      code: 'invalidArgument',
    })
  })

  it('zeroizes temporary seed copy even when sign input validation fails', async () => {
    const native = makeNative()
    runtime.native = native
    const mod = await import('./index')

    const seed = makeSeed(0x77)
    const zeroedCopies: Uint8Array[] = []
    const originalFill = Uint8Array.prototype.fill
    vi.spyOn(Uint8Array.prototype, 'fill').mockImplementation(function (
      this: Uint8Array,
      value: number,
      start?: number,
      end?: number
    ) {
      if (value === 0 && this.byteLength === 32) {
        zeroedCopies.push(this)
      }
      return originalFill.call(this, value, start, end)
    })

    await expect(
      mod.sign(seed, new Uint8Array(256 * 1024 + 513))
    ).rejects.toMatchObject({
      code: 'inputTooLarge',
    })
    const input = new Uint8Array([1])
    structuredClone(input.buffer, { transfer: [input.buffer] })
    await expect(mod.sign(seed, input)).rejects.toMatchObject({
      name: 'AccountProofsError',
      code: 'invalidArgument',
    })
    await expect(
      mod.verify(makePublicKey(), input, makeSignature())
    ).rejects.toMatchObject({
      name: 'AccountProofsError',
      code: 'invalidArgument',
    })
    expect(native.sign).not.toHaveBeenCalled()
    expect(native.verify).not.toHaveBeenCalled()
    expect(zeroedCopies).toHaveLength(2)
    for (const copy of zeroedCopies) {
      expect(copy).not.toBe(seed)
      expect(copy).toEqual(new Uint8Array(32))
    }
    expect(seed).toEqual(new Uint8Array(32).fill(0x77))
  })

  it('maps native error tokens from code or message without leaking key material', async () => {
    runtime.native = makeNative({
      publicKey: vi.fn(async () => {
        const err = new Error(
          'Account proofs operation failed (ACCOUNT_PROOFS_UNAVAILABLE)'
        )
        throw err
      }),
      sign: vi.fn(async () => {
        const err = Object.assign(new Error('native failure'), {
          code: 'ACCOUNT_PROOFS_CRYPTO_FAILED',
        })
        throw err
      }),
      verify: vi.fn(async () => {
        throw new Error('unexpected native error')
      }),
    })
    const mod = await import('./index')

    const err1 = await mod.publicKey(makeSeed()).catch((e: unknown) => e)
    expect(mod.classifyError(err1)).toBe('unavailable')
    expect(err1).toBeInstanceOf(mod.AccountProofsError)

    const err2 = await mod
      .sign(makeSeed(), new Uint8Array([1, 2]))
      .catch((e: unknown) => e)
    expect(mod.classifyError(err2)).toBe('cryptoFailed')

    const err3 = await mod
      .verify(makePublicKey(), new Uint8Array([1, 2]), makeSignature())
      .catch((e: unknown) => e)
    expect(mod.classifyError(err3)).toBe('unknown')
    expect(mod.classifyError(new Error('plain'))).toBeNull()
  })

  it('rejects malformed native return payloads with cryptoFailed', async () => {
    runtime.native = makeNative({
      publicKey: vi.fn(async () => new Uint8Array(10)),
      sign: vi.fn(async () => new Uint8Array(10)),
      verify: vi.fn(async () => 'true' as unknown as boolean),
    })
    const mod = await import('./index')

    await expect(mod.publicKey(makeSeed())).rejects.toMatchObject({
      code: 'cryptoFailed',
    })
    await expect(
      mod.sign(makeSeed(), new Uint8Array([1]))
    ).rejects.toMatchObject({
      code: 'cryptoFailed',
    })
    await expect(
      mod.verify(makePublicKey(), new Uint8Array([1]), makeSignature())
    ).rejects.toMatchObject({
      code: 'cryptoFailed',
    })
  })
})
