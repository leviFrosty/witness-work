import { getOnline } from '@/lib/http/online'
import { scribeClient } from '@/features/scribe/lib/defaultClient'
import { appLocale } from '@/features/scribe/lib/locale'
import { currentUsageSnapshot } from '@/features/scribe/lib/usageSnapshot'
import { scribeTermsPending } from '@/features/scribe/stores/consent'
import {
  isSuggestionsCatalogFresh,
  useScribeSuggestionsStore,
} from '@/features/scribe/stores/suggestions'
import { useScribeUsageStore } from '@/features/scribe/stores/usage'

let inFlight: Promise<void> | null = null

export async function refreshScribeSuggestions(
  options: { force?: boolean } = {}
): Promise<void> {
  if (scribeTermsPending()) return
  if (getOnline() === false) return
  const usage = useScribeUsageStore.getState().snapshot
  if (usage && currentUsageSnapshot(usage, Date.now()).limited) return

  const locale = appLocale()
  if (
    !options.force &&
    isSuggestionsCatalogFresh(useScribeSuggestionsStore.getState(), { locale })
  ) {
    return
  }

  if (inFlight) return inFlight

  const run = (async () => {
    try {
      const response = await scribeClient().suggestions(locale)
      if (response.templates.length >= 4) {
        useScribeSuggestionsStore.setState({
          templates: response.templates,
          fetchedAt: response.generatedAt || Date.now(),
          locale,
        })
      }
    } catch {
      return
    } finally {
      inFlight = null
    }
  })()

  inFlight = run
  return run
}
