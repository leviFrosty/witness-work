import { create } from 'zustand'
import { createJSONStorage } from 'zustand/middleware'
import { keepPersistedState, persist } from '@/stores/persist'
import { MmkvStorage } from '@/stores/mmkv'

export const SPLIT_SHEET_MIN_RATIO = 0.3
export const SPLIT_SHEET_MAX_RATIO = 0.9
export const SPLIT_SHEET_DEFAULT_RATIO = 0.5

export const SPLIT_SHEET_KEYBOARD_RATIO = 0.85

export const clampSplitSheetRatio = (ratio: number) =>
  Math.min(Math.max(ratio, SPLIT_SHEET_MIN_RATIO), SPLIT_SHEET_MAX_RATIO)

export const resolveSplitSheetHeights = ({
  windowHeight,
  topInset = 0,
  ratio,
  minRatio,
  keyboardUp = false,
}: {
  windowHeight: number
  topInset?: number
  ratio: number
  minRatio?: number
  keyboardUp?: boolean
}) => {
  const minHeight = windowHeight * SPLIT_SHEET_MIN_RATIO
  const maxHeight = Math.max(
    minHeight,
    Math.min(windowHeight * SPLIT_SHEET_MAX_RATIO, windowHeight - topInset)
  )
  const restingHeight = Math.min(
    maxHeight,
    windowHeight * Math.max(clampSplitSheetRatio(ratio), minRatio ?? 0)
  )
  const targetHeight = keyboardUp
    ? Math.min(
        maxHeight,
        Math.max(restingHeight, windowHeight * SPLIT_SHEET_KEYBOARD_RATIO)
      )
    : restingHeight

  return { minHeight, maxHeight, restingHeight, targetHeight }
}

type SplitSheetPreferences = {
  ratio: number
  setRatio: (ratio: number) => void
}

export const useSplitSheetPreferences = create<SplitSheetPreferences>()(
  persist(
    (set) => ({
      ratio: SPLIT_SHEET_DEFAULT_RATIO,
      setRatio: (ratio) => set({ ratio: clampSplitSheetRatio(ratio) }),
    }),
    {
      name: 'split-sheet-layout',
      migrate: keepPersistedState,
      storage: createJSONStorage(() => MmkvStorage),
      partialize: ({ ratio }) => ({ ratio }),
    }
  )
)
