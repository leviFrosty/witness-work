'use client'
import { LoaderCircle, Search as SearchIcon, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { searchLocal, searchRemote } from '@/lib/help-center/search'
import {
  platformNoteKey,
  type PlatformNoteKey,
} from '@/lib/help-center/platforms'
import type { HelpBundle, HelpEntry } from '@/lib/help-center/types'
import PlatformFilter, {
  type DeviceLabels,
  type PlatformChoice,
} from './platform-filter'

function noteLabel(entry: HelpEntry, labels: Record<PlatformNoteKey, string>) {
  const key = platformNoteKey(entry.platforms)
  return key && ` · ${labels[key]}`
}

const bundles = new Map<string, Promise<HelpBundle>>()

function loadBundle(path: string): Promise<HelpBundle> {
  let bundle = bundles.get(path)
  if (!bundle) {
    bundle = fetch(path).then((response) => {
      if (!response.ok) throw new Error(`Bundle ${response.status}`)
      return response.json() as Promise<HelpBundle>
    })
    bundle.catch(() => bundles.delete(path))
    bundles.set(path, bundle)
  }
  return bundle
}

type Results = {
  query: string
  platform: PlatformChoice
  source: 'remote' | 'local' | 'unavailable'
  entries: HelpEntry[]
  pending: boolean
}

export default function HelpSearch({
  bundlePath,
  device,
  placeholder,
  unavailable,
  noResults,
  searching,
  clearLabel,
  categoryTitles,
  onlyLabels,
}: {
  bundlePath: string
  device: DeviceLabels
  placeholder: string
  unavailable: string
  noResults: string
  searching: string
  clearLabel: string
  categoryTitles: Record<string, string>
  onlyLabels: Record<PlatformNoteKey, string>
}) {
  const [query, setQuery] = useState('')
  const [platform, setPlatform] = useState<PlatformChoice>('all')
  const [matches, setMatches] = useState<Results | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const trimmed = query.trim()

  useEffect(() => {
    if (trimmed.length < 2) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>

    // Search the downloaded bundle immediately. Only send settled queries to the Worker.
    async function search() {
      let bundle: HelpBundle
      try {
        bundle = await loadBundle(bundlePath)
      } catch {
        if (!signal.aborted)
          setMatches({
            query: trimmed,
            platform,
            entries: [],
            source: 'unavailable',
            pending: false,
          })
        return
      }
      if (signal.aborted) return
      const local: Results = {
        query: trimmed,
        platform,
        entries: searchLocal(bundle, trimmed, platform),
        source: 'local',
        pending: navigator.onLine !== false,
      }
      setMatches(local)
      if (!local.pending) return
      timer = setTimeout(async () => {
        const entries = await searchRemote(bundle, trimmed, platform, signal)
        if (signal.aborted) return
        setMatches(
          entries?.length
            ? {
                query: trimmed,
                platform,
                entries,
                source: 'remote',
                pending: false,
              }
            : { ...local, pending: false }
        )
      }, 600)
    }
    void search()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [trimmed, platform, bundlePath])

  const results =
    matches?.query === trimmed && matches.platform === platform ? matches : null
  const pending = trimmed.length >= 2 && (!results || results.pending)
  const visible = results?.entries.slice(0, 8) ?? []

  return (
    <div
      className='flex flex-col items-center gap-4'
      data-help-search=''
      role='search'
    >
      <div className='ww-search'>
        <SearchIcon
          className='size-6 shrink-0 text-[var(--ww-mint)]'
          aria-hidden
        />
        <input
          ref={inputRef}
          type='search'
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => void loadBundle(bundlePath).catch(() => {})}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') setQuery('')
            if (event.key === 'Enter' && visible[0]) {
              window.location.assign(new URL(visible[0].url).pathname)
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className='h-full min-w-0 flex-1 bg-transparent text-lg text-[var(--ww-ink)] outline-none placeholder:text-[var(--ww-muted)] [&::-webkit-search-cancel-button]:hidden'
        />
        {pending && (
          <LoaderCircle
            className='size-4 shrink-0 animate-spin text-[var(--ww-muted)]'
            aria-hidden
            data-search-pending=''
          />
        )}
        {query && (
          <button
            type='button'
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
            className='ww-icon-btn -me-2 flex shrink-0 items-center justify-center'
            aria-label={clearLabel}
          >
            <X className='size-4' />
          </button>
        )}
      </div>
      <PlatformFilter {...device} onChange={setPlatform} />
      <div
        className='w-full empty:hidden'
        aria-live='polite'
        aria-busy={pending && !results}
      >
        {results && (
          <div data-results-source={results.source}>
            {visible.length === 0 ? (
              <p
                className='px-5 py-4 text-sm text-[var(--ww-muted)]'
                data-search-state={results.pending ? 'searching' : 'empty'}
              >
                {results.source === 'unavailable'
                  ? unavailable
                  : results.pending
                    ? searching
                    : noResults}
              </p>
            ) : (
              <ul className='divide-y divide-[var(--ww-line)]'>
                {visible.map((entry) => (
                  <li key={entry.id}>
                    <a
                      href={new URL(entry.url).pathname}
                      className='ww-search-result'
                      aria-label={entry.question}
                      lang={entry.fallback ? 'en-US' : undefined}
                      data-result-slug={entry.slug}
                    >
                      <span className='text-[13px] text-[var(--ww-muted)]'>
                        {categoryTitles[entry.category] ?? entry.category}
                        {noteLabel(entry, onlyLabels)}
                      </span>
                      <span
                        dir='auto'
                        className='font-semibold text-[var(--ww-ink)]'
                      >
                        {entry.question}
                      </span>
                      <span
                        dir='auto'
                        className='line-clamp-2 text-sm text-[var(--ww-muted)]'
                      >
                        {entry.plainText}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
