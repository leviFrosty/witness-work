import { create } from 'zustand'

export type WhatsNewSheetSource = 'launch' | 'dev'

export type WhatsNewSheetRequest = {
  sinceVersion: string
  source: WhatsNewSheetSource
}

type WhatsNewSheetStore = {
  request: WhatsNewSheetRequest | null
  open: (sinceVersion: string, source: WhatsNewSheetSource) => void
  dismiss: () => void
}

export const useWhatsNewSheetStore = create<WhatsNewSheetStore>((set) => ({
  request: null,
  open: (sinceVersion, source) => set({ request: { sinceVersion, source } }),
  dismiss: () => set({ request: null }),
}))
