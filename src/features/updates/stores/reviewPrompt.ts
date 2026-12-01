import { create } from 'zustand'
import { hasCapability } from '@/lib/platformCapabilities'
import { usePreferences } from '@/stores/preferences'
import { isReviewPromptEligible } from '@/features/updates/lib/reviewPrompt'

export type ReviewPromptSource = 'update_reveal' | 'whats_new' | 'dev'

type ReviewPromptStore = {
  source: ReviewPromptSource | null
  request: (source: ReviewPromptSource) => void
  dismiss: () => void
}

export const useReviewPromptStore = create<ReviewPromptStore>((set) => ({
  source: null,
  request: (source) => set({ source }),
  dismiss: () => set({ source: null }),
}))

export function maybeRequestReviewPrompt(
  source: Exclude<ReviewPromptSource, 'dev'>
): boolean {
  const { installedOn, lastTimeRequestedAReview } = usePreferences.getState()
  const eligible = isReviewPromptEligible({
    installedOn,
    lastTimeRequestedAReview,
    canRequestReview: hasCapability('storeReview'),
  })
  if (!eligible) return false
  useReviewPromptStore.getState().request(source)
  return true
}
