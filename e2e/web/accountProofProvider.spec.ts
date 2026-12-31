import { expect, test } from './fixtures'

test.skip(
  !process.env.E2E_EXTERNAL,
  'Requires the dev server account proof harness'
)

test.describe('accountProofProvider web capability', () => {
  test('real browser WebCrypto behavior matches ML-DSA-65 support (fail closed if unsupported)', async ({
    app,
    browserName,
  }) => {
    const result = await app.evaluate(async () => {
      const dev = (
        globalThis as unknown as {
          __WW_DEV__?: {
            checkAccountProofProvider: () => Promise<Record<string, unknown>>
          }
        }
      ).__WW_DEV__
      if (!dev) throw new Error('__WW_DEV__ not installed')
      return dev.checkAccountProofProvider()
    })

    if (browserName === 'chromium') expect(result.available).toBe(true)
    if (result.available === true) {
      expect(result.kind).toBe('webcrypto')
      expect(result.provider).toBe('webcrypto')
      expect(result.algorithm).toBe('ML-DSA-65')
      expect(result.context).toBe('witness-work/pq-proof/v2')
      expect(result.cachedSame).toBe(true)
      expect(result.frozen).toBe(true)
      expect(result.badSeedCode).toBe('invalidSeed')
      expect(result.oversizedCode).toBe('inputTooLarge')
      expect(result.vectorResults).toHaveLength(3)
      for (const vec of result.vectorResults as Record<string, unknown>[]) {
        expect(vec.pkMatches).toBe(true)
        expect(vec.nonExtractable).toBe(true)
        expect(vec.knownOk).toBe(true)
        expect(vec.wrongCtxOk).toBe(false)
        expect(vec.freshOk).toBe(true)
        expect(vec.freshWrongCtxOk).toBe(false)
        expect(vec.seedUntouched).toBe(true)
      }
    } else {
      expect(result).toEqual({ available: false, cachedSame: true })
    }
  })
})
