import { create } from 'zustand'
import { createJSONStorage } from 'zustand/middleware'
import { persist } from '@/stores/persist'
import { MmkvStorage } from '@/stores/mmkv'
import type { ScribeSuggestionTemplateWire } from '@/features/scribe/lib/wire'

export const SCRIBE_SUGGESTIONS_TTL_MS = 36 * 60 * 60 * 1000

export interface ScribeSuggestionsState {
  templates: ScribeSuggestionTemplateWire[]
  fetchedAt: number
  locale: string | null
  renderedSuggestions: string[]
  renderedFingerprint: string | null
  renderedCatalogAt: number
  revision: number
  bustCount: number
}

const INITIAL_STATE: ScribeSuggestionsState = {
  templates: [],
  fetchedAt: 0,
  locale: null,
  renderedSuggestions: [],
  renderedFingerprint: null,
  renderedCatalogAt: 0,
  revision: 0,
  bustCount: 0,
}

export const useScribeSuggestionsStore = create<ScribeSuggestionsState>()(
  persist<ScribeSuggestionsState>(() => INITIAL_STATE, {
    name: 'scribe-suggestions',
    version: 2,
    migrate: () => INITIAL_STATE,
    storage: createJSONStorage(() => MmkvStorage),
  })
)

export function isSuggestionsCatalogFresh(
  state: Pick<ScribeSuggestionsState, 'templates' | 'locale' | 'fetchedAt'>,
  target: { locale: string; now?: number }
): boolean {
  const now = target.now ?? Date.now()
  return (
    state.templates.length >= 4 &&
    state.locale === target.locale &&
    state.fetchedAt > 0 &&
    now - state.fetchedAt < SCRIBE_SUGGESTIONS_TTL_MS
  )
}

export function commitRenderedSuggestions(args: {
  suggestions: string[]
  fingerprint: string
  catalogAt: number
  revision: number
}): void {
  const current = useScribeSuggestionsStore.getState()
  if (
    current.renderedFingerprint === args.fingerprint &&
    current.renderedCatalogAt === args.catalogAt
  ) {
    return
  }
  useScribeSuggestionsStore.setState({
    renderedSuggestions: args.suggestions,
    renderedFingerprint: args.fingerprint,
    renderedCatalogAt: args.catalogAt,
    revision: args.revision,
  })
}

export function bustScribeSuggestionsSelection(): void {
  useScribeSuggestionsStore.setState((state) => ({
    bustCount: state.bustCount + 1,
    renderedFingerprint: null,
  }))
}

export function clearScribeSuggestionsCache(): void {
  useScribeSuggestionsStore.setState(INITIAL_STATE)
}
