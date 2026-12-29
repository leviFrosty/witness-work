import { create } from 'zustand'
import type { UpdateRequired } from '@/lib/appUpdate/updateRequired'

export const useLocalOnly = create<{ restriction: UpdateRequired | null }>(
  () => ({ restriction: null })
)

export const isLocalOnly = () => useLocalOnly.getState().restriction !== null

export function onLocalOnly(stop: () => void) {
  return useLocalOnly.subscribe(({ restriction }) => {
    if (restriction) stop()
  })
}
