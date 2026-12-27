import {
  isLocale,
  MANIFEST_PATH,
  type HelpBundle,
  type HelpEntry,
  type HelpManifest,
} from './contract'
import { documentText, embed, EMBED_BATCH, EMBEDDING_MODEL } from './embed'
import {
  INDEX_VERSION,
  indexKey,
  storedEntry,
  type StoredEntry,
  type StoredIndex,
} from './searchIndex'

export async function hashEntry(entry: HelpEntry): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify([EMBEDDING_MODEL, documentText(entry)])
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest).slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export type SyncOptions = {
  origin?: string

  bundles?: HelpBundle[]

  force?: boolean

  budget?: number
}

export type LocaleSummary = {
  status: 'unchanged' | 'synced' | 'deferred' | 'error'

  embedded: number

  reused: number

  remaining: number
  error?: string
}

export type SyncSummary = {
  locales: Record<string, LocaleSummary>
  remaining: number
}

export type SyncEnv = {
  AI: Ai
  SYNC_STATE: KVNamespace
}

const DEFAULT_BUDGET = 5_000
const CONCURRENCY = 4

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    cf: { cacheTtl: 0 },
  })
  if (!response.ok) throw new Error(`GET ${url} → ${response.status}`)
  return (await response.json()) as T
}

function validBundle(bundle: HelpBundle, locale: string): string | undefined {
  if (bundle?.schemaVersion !== 1) return 'unsupported schemaVersion'
  if (bundle.locale !== locale) return `bundle locale ${bundle.locale}`
  if (!Array.isArray(bundle.entries)) return 'entries missing'
  if (new Set(bundle.entries.map((e) => e.slug)).size !== bundle.entries.length)
    return 'duplicate slugs'
}

async function pool<T>(
  items: T[],
  run: (item: T) => Promise<void>
): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) await run(items[next++])
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
}

const isRateLimited = (error: unknown) =>
  /rate.?limit|429|capacity/i.test(String(error))

export async function withRetry<T>(
  run: () => Promise<T>,
  { tries = 4, delayMs = 1_000 } = {}
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= tries || !isRateLimited(error)) throw error
      await new Promise((resolve) =>
        setTimeout(resolve, delayMs * 2 ** (attempt - 1))
      )
    }
  }
}

const MANIFEST_HASHES_KEY = 'manifest:hashes'

type StoredManifestHashes = {
  version: number
  model: string
  hashes: Record<string, string>
}

export async function runSync(
  env: SyncEnv,
  options: SyncOptions
): Promise<SyncSummary> {
  let budget = Math.max(0, options.budget ?? DEFAULT_BUDGET)
  let built = 0
  const summary: SyncSummary = { locales: {}, remaining: 0 }

  const vectors = new Map<string, string | Float32Array>()

  const sources = new Map<
    string,
    { hash: string; load: () => Promise<HelpBundle> }
  >()
  if (options.bundles) {
    for (const bundle of options.bundles)
      sources.set(bundle.locale, {
        hash: bundle.hash,
        load: async () => bundle,
      })
  } else {
    const origin = options.origin ?? 'https://witnesswork.app'
    const manifest = await fetchJson<HelpManifest>(origin + MANIFEST_PATH)
    if (manifest.schemaVersion !== 1)
      throw new Error(`unsupported manifest schemaVersion`)

    const locales = Object.entries(manifest.locales).sort(
      ([a], [b]) => Number(b === 'en-US') - Number(a === 'en-US')
    )
    for (const [locale, { hash, path }] of locales)
      sources.set(locale, {
        hash,

        load: () => fetchJson<HelpBundle>(new URL(path, origin).toString()),
      })
  }

  const useManifestCache = !options.force && !options.bundles
  const cachedManifest = useManifestCache
    ? await env.SYNC_STATE.get<StoredManifestHashes>(
        MANIFEST_HASHES_KEY,
        'json'
      )
    : null
  const knownHashes =
    cachedManifest?.version === INDEX_VERSION &&
    cachedManifest.model === EMBEDDING_MODEL &&
    cachedManifest.hashes
      ? { ...cachedManifest.hashes }
      : {}
  let hashesDirty =
    useManifestCache &&
    (cachedManifest == null ||
      cachedManifest.version !== INDEX_VERSION ||
      cachedManifest.model !== EMBEDDING_MODEL)

  for (const [locale, source] of sources) {
    const result: LocaleSummary = {
      status: 'unchanged',
      embedded: 0,
      reused: 0,
      remaining: 0,
    }
    summary.locales[locale] = result
    if (!isLocale(locale)) {
      result.status = 'error'
      result.error = 'unknown locale'
      continue
    }
    if (useManifestCache && knownHashes[locale] === source.hash) {
      continue
    }
    try {
      const stored = await env.SYNC_STATE.get<StoredIndex>(
        indexKey(locale),
        'json'
      )
      if (
        !options.force &&
        stored?.bundleHash === source.hash &&
        stored.model === EMBEDDING_MODEL &&
        stored.version === INDEX_VERSION
      ) {
        knownHashes[locale] = source.hash
        hashesDirty = true
        continue
      }
      for (const entry of stored?.entries ?? [])
        if (!vectors.has(entry.hash)) vectors.set(entry.hash, entry.vector)

      const bundle = await source.load()
      const invalid = validBundle(bundle, locale)
      if (invalid) throw new Error(invalid)

      const hashed = await Promise.all(
        bundle.entries.map(async (entry) => ({
          entry,
          hash: await hashEntry(entry),
        }))
      )
      const missing = new Map<string, HelpEntry>()
      for (const { entry, hash } of hashed)
        if (!vectors.has(hash)) missing.set(hash, entry)

      if (missing.size > 0 && missing.size > budget && built > 0) {
        result.status = 'deferred'
        result.remaining = missing.size
        summary.remaining += missing.size
        continue
      }

      const batches: [string, HelpEntry][][] = []
      const pending = [...missing]
      for (let i = 0; i < pending.length; i += EMBED_BATCH)
        batches.push(pending.slice(i, i + EMBED_BATCH))
      await pool(batches, async (batch) => {
        const embedded = await withRetry(() =>
          embed(
            env.AI,
            batch.map(([, entry]) => documentText(entry))
          )
        )
        batch.forEach(([hash], i) => vectors.set(hash, embedded[i]))
      })
      budget = Math.max(0, budget - missing.size)
      built++

      const entries: StoredEntry[] = hashed.map(({ entry, hash }) =>
        storedEntry(entry, hash, vectors.get(hash)!)
      )
      const index: StoredIndex = {
        version: INDEX_VERSION,
        model: EMBEDDING_MODEL,
        bundleHash: source.hash,
        builtAt: new Date().toISOString(),
        entries,
      }
      await env.SYNC_STATE.put(indexKey(locale), JSON.stringify(index))
      knownHashes[locale] = source.hash
      hashesDirty = true
      result.status = 'synced'
      result.embedded = missing.size
      result.reused = entries.length - missing.size
    } catch (error) {
      result.status = 'error'
      result.error = String(error instanceof Error ? error.message : error)
    }
  }
  if (useManifestCache && hashesDirty && Object.keys(knownHashes).length > 0) {
    await env.SYNC_STATE.put(
      MANIFEST_HASHES_KEY,
      JSON.stringify({
        version: INDEX_VERSION,
        model: EMBEDDING_MODEL,
        hashes: knownHashes,
      } satisfies StoredManifestHashes)
    )
  }
  return summary
}
