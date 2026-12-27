import fs from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HelpLocale } from '@/features/updates/types/helpCenter'

const mocks = vi.hoisted(() => ({
  fetched: {} as Partial<Record<HelpLocale, unknown>>,
  fetchSnapshot: vi.fn<(locale: HelpLocale) => Promise<void>>(),
}))

vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }))
vi.mock('@/features/updates/lib/helpCenter/snapshots', () => ({
  snapshots: new Proxy(
    {},
    {
      get: (_target, prop: string) => () => mocks.fetched[prop as HelpLocale],
    }
  ),
  fetchSnapshot: (locale: HelpLocale) => mocks.fetchSnapshot(locale),
}))

const packedEnglish = JSON.parse(
  fs.readFileSync('src/assets/help-center/en-US.json', 'utf8')
) as unknown

const deferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('loadSnapshot', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    for (const key of Object.keys(mocks.fetched)) {
      delete mocks.fetched[key as HelpLocale]
    }
  })

  it('waits for the English fallback to finish loading when the locale fetch fails fast', async () => {
    const englishFetch = deferred<void>()
    const localeError = new Error('chunk 404')
    mocks.fetchSnapshot.mockImplementation((locale) => {
      if (locale === 'en-US') {
        return englishFetch.promise.then(() => {
          mocks.fetched['en-US'] = packedEnglish
        })
      }
      return Promise.reject(localeError)
    })

    const { loadSnapshot, readSnapshot } = await import(
      '@/features/updates/lib/helpCenter/snapshot'
    )

    let settled = false
    const loading = loadSnapshot('es-ES').then(
      () => {
        settled = true
        return { ok: true as const }
      },
      (error: unknown) => {
        settled = true
        return { ok: false as const, error }
      }
    )

    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    englishFetch.resolve()
    const outcome = await loading
    expect(outcome).toEqual({ ok: false, error: localeError })
    expect(readSnapshot('es-ES').locale).toBe('en-US')
  })

  it('fetches English only once when loading the default locale', async () => {
    mocks.fetchSnapshot.mockImplementation(async (locale) => {
      mocks.fetched[locale] = packedEnglish
    })

    const { loadSnapshot } = await import(
      '@/features/updates/lib/helpCenter/snapshot'
    )

    await loadSnapshot('en-US')
    expect(mocks.fetchSnapshot).toHaveBeenCalledTimes(1)
    expect(mocks.fetchSnapshot).toHaveBeenCalledWith('en-US')
  })

  it('resolves when both English and locale snapshots succeed', async () => {
    mocks.fetchSnapshot.mockResolvedValue(undefined)

    const { loadSnapshot } = await import(
      '@/features/updates/lib/helpCenter/snapshot'
    )

    await expect(loadSnapshot('de-DE')).resolves.toBeUndefined()
    expect(mocks.fetchSnapshot).toHaveBeenCalledWith('en-US')
    expect(mocks.fetchSnapshot).toHaveBeenCalledWith('de-DE')
  })
})
