import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  nativeId: { current: 1000 },
  locked: false,
  values: new Map<string, number>(),
}))

vi.mock('@shopify/react-native-skia/src/views/SkiaViewNativeId', () => ({
  SkiaViewNativeId: state.nativeId,
}))
vi.mock('@/stores/mmkv', () => ({
  isStorageLocked: () => state.locked,
  mmkvStorage: {
    getNumber: (key: string) => state.values.get(key),
    set: (key: string, value: number) => state.values.set(key, value),
  },
}))

import {
  advanceSkiaViewIdsForSession,
  nextSkiaViewIdStart,
  SKIA_VIEW_ID_BASE,
  SKIA_VIEW_ID_SLOTS,
  SKIA_VIEW_ID_STRIDE,
} from '@/lib/skiaReload'

describe('skiaReload', () => {
  it('picks a non-zero initial slot and advances monotonically across reloads', () => {
    const store = new Map<string, number>()
    const storage = {
      getNumber: (key: string) => store.get(key),
      set: (key: string, value: number) => void store.set(key, value),
    }

    const first = nextSkiaViewIdStart({
      storage,
      locked: false,
      random: () => 0,
    })
    expect(first).toBe(SKIA_VIEW_ID_BASE + SKIA_VIEW_ID_STRIDE)

    const second = nextSkiaViewIdStart({
      storage,
      locked: false,
      random: () => 0,
    })
    expect(second).toBe(SKIA_VIEW_ID_BASE + 2 * SKIA_VIEW_ID_STRIDE)
    expect(second - first).toBe(SKIA_VIEW_ID_STRIDE)
  })

  it('wraps cleanly within signed 32-bit int bounds without revisiting slot 0', () => {
    const store = new Map<string, number>([
      ['skia.viewIdSession', SKIA_VIEW_ID_SLOTS],
    ])
    const storage = {
      getNumber: (key: string) => store.get(key),
      set: (key: string, value: number) => void store.set(key, value),
    }

    const maxSlotEnd =
      SKIA_VIEW_ID_BASE +
      SKIA_VIEW_ID_SLOTS * SKIA_VIEW_ID_STRIDE +
      SKIA_VIEW_ID_STRIDE -
      1
    expect(maxSlotEnd).toBeLessThan(2_147_483_647)

    const wrapped = nextSkiaViewIdStart({ storage, locked: false })
    expect(wrapped).toBe(SKIA_VIEW_ID_BASE + SKIA_VIEW_ID_STRIDE)
  })

  it('falls back to a random non-zero slot when storage is locked or throws', () => {
    const lockedStart = nextSkiaViewIdStart({
      locked: true,
      random: () => 0.5,
    })
    expect(lockedStart).toBeGreaterThanOrEqual(
      SKIA_VIEW_ID_BASE + SKIA_VIEW_ID_STRIDE
    )

    const throwing = {
      getNumber: () => {
        throw new Error('locked')
      },
      set: () => {
        throw new Error('locked')
      },
    }
    const fallback = nextSkiaViewIdStart({
      storage: throwing,
      locked: false,
      random: () => 0.25,
    })
    expect(fallback).toBeGreaterThanOrEqual(
      SKIA_VIEW_ID_BASE + SKIA_VIEW_ID_STRIDE
    )
  })

  it('updates SkiaViewNativeId.current for the session', () => {
    state.values.clear()
    state.locked = false
    state.nativeId.current = 1000

    const first = advanceSkiaViewIdsForSession()
    expect(state.nativeId.current).toBe(first)
    expect(first).toBeGreaterThanOrEqual(
      SKIA_VIEW_ID_BASE + SKIA_VIEW_ID_STRIDE
    )

    const second = advanceSkiaViewIdsForSession()
    expect(state.nativeId.current).toBe(second)
    expect(second).not.toBe(first)
  })
})
