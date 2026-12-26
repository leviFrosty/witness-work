import { SkiaViewNativeId } from '@shopify/react-native-skia/src/views/SkiaViewNativeId'
import { isStorageLocked, mmkvStorage } from '@/stores/mmkv'

const SESSION_KEY = 'skia.viewIdSession'
export const SKIA_VIEW_ID_BASE = 1_000
export const SKIA_VIEW_ID_STRIDE = 100_000
export const SKIA_VIEW_ID_SLOTS = 19_999

type SessionStorage = {
  getNumber: (key: string) => number | undefined
  set: (key: string, value: number) => void
}

const randomSlot = (random: () => number) =>
  Math.floor(
    Math.min(Math.max(random(), 0), 0.999999999) * SKIA_VIEW_ID_SLOTS
  ) + 1

export function nextSkiaViewIdStart({
  storage = mmkvStorage,
  locked = isStorageLocked(),
  random = Math.random,
}: {
  storage?: SessionStorage
  locked?: boolean
  random?: () => number
} = {}): number {
  let slot: number | null = null
  if (!locked) {
    try {
      const previous = storage.getNumber(SESSION_KEY)
      slot =
        previous !== undefined &&
        Number.isInteger(previous) &&
        previous >= 1 &&
        previous <= SKIA_VIEW_ID_SLOTS
          ? (previous % SKIA_VIEW_ID_SLOTS) + 1
          : randomSlot(random)
      storage.set(SESSION_KEY, slot)
    } catch {
      slot = null
    }
  }
  if (slot === null) slot = randomSlot(random)
  return SKIA_VIEW_ID_BASE + slot * SKIA_VIEW_ID_STRIDE
}

export function advanceSkiaViewIdsForSession(): number {
  const start = nextSkiaViewIdStart()
  SkiaViewNativeId.current = start
  return start
}
