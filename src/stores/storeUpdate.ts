import { create } from 'zustand'
import type { StoreCheck } from '@/lib/appUpdate/storeRelease'

export type StoreRelease = Extract<StoreCheck, { kind: 'available' }>
export type UpdateResult = { store: StoreCheck; ready: boolean }

type StoreUpdateState = {
  reminder: StoreRelease | null
  result: UpdateResult | null
}

export const useStoreUpdate = create<StoreUpdateState>(() => ({
  reminder: null,
  result: null,
}))
