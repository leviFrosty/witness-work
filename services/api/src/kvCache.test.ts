import { describe, expect, it, vi } from 'vitest'
import { cachedKvGet, invalidateKvCache, resetKvCache } from './kvCache'

describe('cachedKvGet', () => {
  it('caches completed reads in isolate memory for production workers', async () => {
    let clock = 1_000
    const get = vi.fn(async () => 'on')
    const kv = { get }
    const env = { APP_ATTEST_ENVIRONMENT: 'production' }

    expect(
      await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock })
    ).toBe('on')
    expect(get).toHaveBeenCalledTimes(1)

    clock += 59_000
    expect(
      await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock })
    ).toBe('on')
    expect(get).toHaveBeenCalledTimes(1)

    clock += 2_000
    expect(
      await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock })
    ).toBe('on')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('does not share pending KV promises across concurrent requests', async () => {
    // Workers I/O promises belong to the request that created them; sharing an
    // in-flight kv.get() promise across concurrent requests throws
    // "Cannot perform I/O on behalf of a different request" in production.
    let resolveFirst!: (value: string | null) => void
    let calls = 0
    const get = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        return new Promise<string | null>((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve('true')
    })
    const kv = { get }
    const env = { APP_ATTEST_ENVIRONMENT: 'production' }

    const first = cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60 })
    const second = cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60 })

    // Second request must resolve on its own KV read even while the first is still pending.
    expect(await second).toBe('true')
    expect(get).toHaveBeenCalledTimes(2)

    resolveFirst('true')
    expect(await first).toBe('true')

    // Once settled, subsequent reads reuse the completed value from isolate memory.
    expect(await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60 })).toBe('true')
    expect(get).toHaveBeenCalledTimes(2)

    invalidateKvCache(kv, 'sync:enabled')
    expect(await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60 })).toBe('true')
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('bypasses isolate caching on development workers so local kv edits take effect immediately', async () => {
    let value = 'true'
    const get = vi.fn(async () => value)
    const kv = { get }
    const env = { APP_ATTEST_ENVIRONMENT: 'development' }

    expect(await cachedKvGet(kv, 'buddies:enabled', { env })).toBe('true')
    value = 'false'
    expect(await cachedKvGet(kv, 'buddies:enabled', { env })).toBe('false')
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('does not cache failed KV reads', async () => {
    let calls = 0
    const get = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new Error('kv down')
      return 'recovered'
    })
    const kv = { get }
    const env = { APP_ATTEST_ENVIRONMENT: 'production' }

    await expect(cachedKvGet(kv, 'app:min-version', { env })).rejects.toThrow('kv down')
    expect(await cachedKvGet(kv, 'app:min-version', { env })).toBe('recovered')
    expect(get).toHaveBeenCalledTimes(2)
    resetKvCache(kv)
  })
})
