import { describe, expect, it, vi } from 'vitest'
import { cachedKvGet, resetKvCache } from './kvCache'

describe('cachedKvGet', () => {
  it('caches reads in isolate memory for production workers and coalesces concurrent calls', async () => {
    let clock = 1_000
    const get = vi.fn(async () => 'on')
    const kv = { get }
    const env = { APP_ATTEST_ENVIRONMENT: 'production' }

    const [a, b] = await Promise.all([
      cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock }),
      cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock }),
    ])
    expect(a).toBe('on')
    expect(b).toBe('on')
    expect(get).toHaveBeenCalledTimes(1)

    clock += 59_000
    expect(await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock })).toBe('on')
    expect(get).toHaveBeenCalledTimes(1)

    clock += 2_000
    expect(await cachedKvGet(kv, 'sync:enabled', { env, ttlSeconds: 60, now: () => clock })).toBe('on')
    expect(get).toHaveBeenCalledTimes(2)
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
