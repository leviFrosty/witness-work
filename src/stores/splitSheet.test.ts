import { describe, expect, it, vi } from 'vitest'

vi.mock('@/stores/mmkv', () => ({
  MmkvStorage: {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  },
}))

import {
  clampSplitSheetRatio,
  resolveSplitSheetHeights,
  SPLIT_SHEET_KEYBOARD_RATIO,
  SPLIT_SHEET_MAX_RATIO,
  SPLIT_SHEET_MIN_RATIO,
} from '@/stores/splitSheet'

describe('splitSheet sizing', () => {
  it('allows dragging up to 90% of the screen', () => {
    expect(SPLIT_SHEET_MAX_RATIO).toBe(0.9)
    expect(clampSplitSheetRatio(0.9)).toBe(0.9)
    expect(clampSplitSheetRatio(1.2)).toBe(0.9)
    expect(clampSplitSheetRatio(0.1)).toBe(SPLIT_SHEET_MIN_RATIO)
  })

  it('reaches 90% on standard portrait phones without hitting the top inset', () => {
    const { minHeight, maxHeight, restingHeight, targetHeight } =
      resolveSplitSheetHeights({
        windowHeight: 874,
        topInset: 62,
        ratio: 0.9,
      })

    expect(minHeight).toBeCloseTo(874 * SPLIT_SHEET_MIN_RATIO)
    expect(maxHeight).toBeCloseTo(874 * 0.9)
    expect(restingHeight).toBeCloseTo(874 * 0.9)
    expect(targetHeight).toBeCloseTo(874 * 0.9)
  })

  it('keeps the sheet clear of the top safe area on short windows', () => {
    const { maxHeight, restingHeight } = resolveSplitSheetHeights({
      windowHeight: 400,
      topInset: 60,
      ratio: 0.9,
    })

    expect(maxHeight).toBe(340)
    expect(restingHeight).toBe(340)
  })

  it('expands for the keyboard from smaller sizes without shrinking from 90%', () => {
    const fromDefault = resolveSplitSheetHeights({
      windowHeight: 874,
      topInset: 62,
      ratio: 0.5,
      keyboardUp: true,
    })
    expect(fromDefault.targetHeight).toBeCloseTo(
      874 * SPLIT_SHEET_KEYBOARD_RATIO
    )

    const fromMax = resolveSplitSheetHeights({
      windowHeight: 874,
      topInset: 62,
      ratio: 0.9,
      keyboardUp: true,
    })
    expect(fromMax.targetHeight).toBeCloseTo(874 * 0.9)
  })

  it('honors minRatio for inline forms while still allowing taller user sizes', () => {
    const withDefault = resolveSplitSheetHeights({
      windowHeight: 874,
      topInset: 62,
      ratio: 0.5,
      minRatio: 0.65,
    })
    expect(withDefault.restingHeight).toBeCloseTo(874 * 0.65)

    const withTall = resolveSplitSheetHeights({
      windowHeight: 874,
      topInset: 62,
      ratio: 0.9,
      minRatio: 0.65,
    })
    expect(withTall.restingHeight).toBeCloseTo(874 * 0.9)
  })
})
