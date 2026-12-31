import { beforeEach, describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({
  platform: 'android',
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

const makeBytes = (length: number, fill = 0x2a) =>
  new Uint8Array(length).fill(fill)

const makeDetachedBytes = (length: number): Uint8Array => {
  const buffer = new ArrayBuffer(length)
  const view = new Uint8Array(buffer)
  buffer.transfer()
  return view
}

const makeFullMockNative = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  androidAccountProofsVersion: 1,
  isSupported: vi.fn(() => true),
  derivePublicKey: vi.fn(async () => makeBytes(1952)),
  sign: vi.fn(async () => makeBytes(3309)),
  verify: vi.fn(async () => true),
  ...overrides,
})

beforeEach(() => {
  vi.resetModules()
  runtime.platform = 'android'
  runtime.native = null
})

describe('android-account-proofs bridge', () => {
  it('fails closed on non-Android platforms even if a native module object exists', async () => {
    const mockNative = makeFullMockNative()

    for (const platform of ['ios', 'web']) {
      vi.resetModules()
      runtime.platform = platform
      runtime.native = mockNative
      const mod = await import('./index')

      expect(mod.isSupported()).toBe(false)
      await expect(mod.derivePublicKey(makeBytes(32))).rejects.toMatchObject({
        name: 'AndroidAccountProofsError',
        code: 'unavailable',
      })
      await expect(mod.sign(makeBytes(32), makeBytes(8))).rejects.toMatchObject(
        {
          name: 'AndroidAccountProofsError',
          code: 'unavailable',
        }
      )
      await expect(
        mod.verify(makeBytes(1952), makeBytes(8), makeBytes(3309))
      ).rejects.toMatchObject({
        name: 'AndroidAccountProofsError',
        code: 'unavailable',
      })
    }

    expect(mockNative.isSupported).not.toHaveBeenCalled()
    expect(mockNative.derivePublicKey).not.toHaveBeenCalled()
    expect(mockNative.sign).not.toHaveBeenCalled()
    expect(mockNative.verify).not.toHaveBeenCalled()
  })

  it('requires integer supported bridge version and callable required methods', async () => {
    const invalidCases: Array<Record<string, unknown> | null> = [
      null,
      makeFullMockNative({ androidAccountProofsVersion: 0 }),
      makeFullMockNative({ androidAccountProofsVersion: -1 }),
      makeFullMockNative({ androidAccountProofsVersion: 1.5 }),
      makeFullMockNative({ androidAccountProofsVersion: Number.NaN }),
      makeFullMockNative({
        androidAccountProofsVersion: Number.POSITIVE_INFINITY,
      }),
      makeFullMockNative({ androidAccountProofsVersion: '1' }),
      makeFullMockNative({ androidAccountProofsVersion: undefined }),
      makeFullMockNative({ isSupported: undefined }),
      makeFullMockNative({ isSupported: true }),
      makeFullMockNative({ derivePublicKey: undefined }),
      makeFullMockNative({ sign: null }),
      makeFullMockNative({ verify: 'not-a-fn' }),
      makeFullMockNative({ isSupported: () => false }),
      makeFullMockNative({
        isSupported: () => {
          throw new Error('probe failed')
        },
      }),
    ]

    for (const candidate of invalidCases) {
      vi.resetModules()
      runtime.platform = 'android'
      runtime.native = candidate
      const mod = await import('./index')

      expect(mod.isSupported()).toBe(false)
      await expect(mod.derivePublicKey(makeBytes(32))).rejects.toMatchObject({
        code: 'unavailable',
      })
      await expect(mod.sign(makeBytes(32), makeBytes(4))).rejects.toMatchObject(
        {
          code: 'unavailable',
        }
      )
      await expect(
        mod.verify(makeBytes(1952), makeBytes(4), makeBytes(3309))
      ).rejects.toMatchObject({
        code: 'unavailable',
      })
    }
  })

  it('copies bounded slices, zeroizes seed copies, and returns validated outputs', async () => {
    const receivedSeeds: Uint8Array[] = []
    const expectedPk = makeBytes(1952, 0x11)
    const expectedSig = makeBytes(3309, 0x22)

    runtime.native = makeFullMockNative({
      derivePublicKey: vi.fn(async (seed: Uint8Array) => {
        receivedSeeds.push(seed)
        expect(seed.byteOffset).toBe(0)
        expect(seed.buffer.byteLength).toBe(32)
        return expectedPk
      }),
      sign: vi.fn(async (seed: Uint8Array, message: Uint8Array) => {
        receivedSeeds.push(seed)
        expect(seed.byteOffset).toBe(0)
        expect(seed.buffer.byteLength).toBe(32)
        expect(message.byteOffset).toBe(0)
        expect(message.byteLength).toBe(4)
        return expectedSig
      }),
      verify: vi.fn(
        async (
          publicKey: Uint8Array,
          message: Uint8Array,
          signature: Uint8Array
        ) => {
          expect(publicKey.byteLength).toBe(1952)
          expect(message.byteLength).toBe(4)
          expect(signature.byteLength).toBe(3309)
          return true
        }
      ),
    })

    const mod = await import('./index')
    expect(mod.isSupported()).toBe(true)
    expect(mod.ANDROID_ACCOUNT_PROOFS_ALGORITHM).toBe('ML-DSA-65')
    expect(mod.ANDROID_ACCOUNT_PROOFS_CONTEXT).toBe('witness-work/pq-proof/v2')

    const backing = new Uint8Array(64).fill(0x55)
    const seedSlice = backing.subarray(8, 40)
    const msgSlice = backing.subarray(2, 6)

    const pk = await mod.derivePublicKey(seedSlice)
    const sig = await mod.sign(seedSlice, msgSlice)
    const ok = await mod.verify(pk, msgSlice, sig)

    expect(pk).toBe(expectedPk)
    expect(sig).toBe(expectedSig)
    expect(ok).toBe(true)

    expect(seedSlice).toEqual(makeBytes(32, 0x55))
    expect(receivedSeeds).toHaveLength(2)
    for (const captured of receivedSeeds) {
      expect(captured).toEqual(new Uint8Array(32))
    }
  })

  it('zeroizes seed copies even when native derivePublicKey or sign fails', async () => {
    const receivedSeeds: Uint8Array[] = []
    runtime.native = makeFullMockNative({
      derivePublicKey: vi.fn(async (seed: Uint8Array) => {
        receivedSeeds.push(seed)
        throw Object.assign(new Error('boom'), {
          code: 'ANDROID_ACCOUNT_PROOFS_CRYPTO_FAILED',
        })
      }),
      sign: vi.fn(async (seed: Uint8Array) => {
        receivedSeeds.push(seed)
        throw Object.assign(new Error('boom'), {
          code: 'ANDROID_ACCOUNT_PROOFS_CRYPTO_FAILED',
        })
      }),
    })

    const mod = await import('./index')
    const seed = makeBytes(32, 0xab)

    await expect(mod.derivePublicKey(seed)).rejects.toMatchObject({
      code: 'cryptoFailed',
    })
    await expect(mod.sign(seed, makeBytes(8))).rejects.toMatchObject({
      code: 'cryptoFailed',
    })

    expect(seed).toEqual(makeBytes(32, 0xab))
    expect(receivedSeeds).toHaveLength(2)
    for (const captured of receivedSeeds) {
      expect(captured).toEqual(new Uint8Array(32))
    }
  })

  it('maps detached Uint8Array inputs and copy failures to invalidArgument', async () => {
    const mockNative = makeFullMockNative()
    runtime.native = mockNative
    const mod = await import('./index')

    await expect(
      mod.derivePublicKey(makeDetachedBytes(32))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.sign(makeDetachedBytes(32), makeBytes(4))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.sign(makeBytes(32), makeDetachedBytes(0))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.verify(makeDetachedBytes(1952), makeBytes(4), makeBytes(3309))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.verify(makeBytes(1952), makeDetachedBytes(0), makeBytes(3309))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.verify(makeBytes(1952), makeBytes(4), makeDetachedBytes(3309))
    ).rejects.toMatchObject({ code: 'invalidArgument' })

    const throwingView = new Uint8Array(32)
    Object.defineProperty(throwingView, 'buffer', {
      value: {},
    })
    const copySpy = vi
      .spyOn(Uint8Array.prototype, 'set')
      .mockImplementationOnce(() => {
        throw new TypeError('detached during copy')
      })
    try {
      await expect(mod.derivePublicKey(throwingView)).rejects.toMatchObject({
        code: 'invalidArgument',
      })
    } finally {
      copySpy.mockRestore()
    }

    expect(mockNative.derivePublicKey).not.toHaveBeenCalled()
    expect(mockNative.sign).not.toHaveBeenCalled()
    expect(mockNative.verify).not.toHaveBeenCalled()
  })

  it('rejects invalid argument types, lengths, and oversized messages before calling native', async () => {
    const mockNative = makeFullMockNative()
    runtime.native = mockNative
    const mod = await import('./index')

    await expect(
      mod.derivePublicKey('not-bytes' as unknown as Uint8Array)
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(mod.derivePublicKey(makeBytes(31))).rejects.toMatchObject({
      code: 'invalidArgument',
    })
    await expect(mod.derivePublicKey(makeBytes(33))).rejects.toMatchObject({
      code: 'invalidArgument',
    })

    const tooLarge = new Uint8Array(
      mod.ANDROID_ACCOUNT_PROOFS_SIZES.maxMessageBytes + 1
    )
    await expect(mod.sign(makeBytes(32), tooLarge)).rejects.toMatchObject({
      code: 'invalidArgument',
    })
    await expect(
      mod.verify(makeBytes(1951), makeBytes(1), makeBytes(3309))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.verify(makeBytes(1952), makeBytes(1), makeBytes(3308))
    ).rejects.toMatchObject({ code: 'invalidArgument' })
    await expect(
      mod.verify(makeBytes(1952), tooLarge, makeBytes(3309))
    ).rejects.toMatchObject({ code: 'invalidArgument' })

    expect(mockNative.derivePublicKey).not.toHaveBeenCalled()
    expect(mockNative.sign).not.toHaveBeenCalled()
    expect(mockNative.verify).not.toHaveBeenCalled()
  })

  it('maps native error codes and rejects malformed native return values', async () => {
    runtime.native = makeFullMockNative({
      derivePublicKey: vi.fn(async () => makeBytes(10)),
      sign: vi.fn(async () => {
        throw Object.assign(new Error('raw secret 001122'), {
          code: 'ANDROID_ACCOUNT_PROOFS_PROVIDER_UNAVAILABLE',
        })
      }),
      verify: vi.fn(async () => {
        throw new Error(
          'Wrapper dropped code (ANDROID_ACCOUNT_PROOFS_INVALID_ARGUMENT)'
        )
      }),
    })
    const mod = await import('./index')

    await expect(mod.derivePublicKey(makeBytes(32))).rejects.toMatchObject({
      code: 'cryptoFailed',
    })
    try {
      await mod.sign(makeBytes(32), makeBytes(4))
      expect.fail('Expected sign to reject')
    } catch (error) {
      expect(mod.classifyError(error)).toBe('unavailable')
      expect((error as Error).message).not.toContain('001122')
    }
    try {
      await mod.verify(makeBytes(1952), makeBytes(4), makeBytes(3309))
      expect.fail('Expected verify to reject')
    } catch (error) {
      expect(mod.classifyError(error)).toBe('invalidArgument')
    }
    expect(mod.classifyError(new Error('other'))).toBeNull()
  })
})
