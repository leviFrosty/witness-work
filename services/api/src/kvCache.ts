import type { Environment } from './types'

/**
 * In-isolate memory cache for `NOTES_KV` switch reads.
 *
 * Cloudflare KV bills every `kv.get(key, { cacheTtl })` call even when the
 * edge cache serves it ($0.50/M reads past 10M). Caching switch reads per
 * isolate for 60 seconds cuts billable KV reads by >99% without changing any
 * KV key name or rollout semantics.
 *
 * Scoped per `KVNamespace` object (`WeakMap`) so unit tests with distinct fake
 * KVs never leak state across tests, and bypassed on `development` workers
 * (`APP_ATTEST_ENVIRONMENT === 'development'`) so `wrangler dev --local` e2e
 * tests see `kv put` on the very next request.
 */

export const DEFAULT_KV_CACHE_TTL_SECONDS = 60

interface CacheEntry {
  value: string | null
  expiresAt: number
}

type KvReader = {
  get(key: string, options?: { cacheTtl?: number }): Promise<string | null>
}
type KvCacheEnv = Partial<Pick<Environment, 'APP_ATTEST_ENVIRONMENT'>>

const store = new WeakMap<object, Map<string, CacheEntry>>()
const inflight = new WeakMap<object, Map<string, Promise<string | null>>>()

const mapFor = <V>(weak: WeakMap<object, Map<string, V>>, kv: object): Map<string, V> => {
  let map = weak.get(kv)
  if (!map) {
    map = new Map()
    weak.set(kv, map)
  }
  return map
}

export const shouldCacheKv = (env?: KvCacheEnv): boolean =>
  env?.APP_ATTEST_ENVIRONMENT === 'production'

export const resetKvCache = (kv?: KvReader): void => {
  if (kv) {
    store.delete(kv)
    inflight.delete(kv)
  }
}

export const invalidateKvCache = (kv: object, key: string): void => {
  store.get(kv)?.delete(key)
  inflight.get(kv)?.delete(key)
}

export const cachedKvGet = async (
  kv: KvReader,
  key: string,
  options: {
    env?: KvCacheEnv
    ttlSeconds?: number
    now?: () => number
  } = {}
): Promise<string | null> => {
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_KV_CACHE_TTL_SECONDS
  if (!shouldCacheKv(options.env) || ttlSeconds <= 0) {
    return kv.get(key, { cacheTtl: ttlSeconds })
  }

  const now = (options.now ?? Date.now)()
  const entries = mapFor(store, kv)
  const hit = entries.get(key)
  if (hit && hit.expiresAt > now) return hit.value

  const pending = mapFor(inflight, kv)
  const existing = pending.get(key)
  if (existing) return existing

  const promise = Promise.resolve()
    .then(() => kv.get(key, { cacheTtl: ttlSeconds }))
    .then((value) => {
      entries.set(key, { value, expiresAt: (options.now ?? Date.now)() + ttlSeconds * 1_000 })
      return value
    })
    .finally(() => {
      pending.delete(key)
    })

  pending.set(key, promise)
  return promise
}
