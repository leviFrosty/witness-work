import { describe, expect, it, vi } from 'vitest'
import { contrastRatio } from '@/lib/color'
import {
  FOCUS_RING_MIN_CONTRAST,
  focusRingColor,
} from '@/components/ui/web/focusRing'

vi.mock('expo-device', () => ({ deviceType: 1, DeviceType: { TABLET: 2 } }))

const { default: getThemeFromColorScheme } = await import('@/constants/theme')

describe('focusRingColor', () => {
  for (const scheme of ['light', 'dark'] as const) {
    const { colors } = getThemeFromColorScheme(scheme)
    const ring = focusRingColor(colors)

    it(`reaches 3:1 on every ${scheme} surface`, () => {
      for (const surface of [
        colors.background,
        colors.backgroundLighter,
        colors.card,
      ])
        expect(contrastRatio(ring, surface)).toBeGreaterThanOrEqual(
          FOCUS_RING_MIN_CONTRAST
        )
    })

    it(`stays a soft gray rather than the ${scheme} text color`, () => {
      expect(ring).not.toBe(colors.text.toUpperCase())
      expect(contrastRatio(ring, colors.background)).toBeLessThan(
        contrastRatio(colors.text, colors.background)
      )
    })
  }

  it('falls back to the text color when no blend reaches 3:1', () => {
    const colors = {
      text: '#777777',
      background: '#666666',
      backgroundLighter: '#666666',
      card: '#666666',
    }
    expect(focusRingColor(colors)).toBe('#777777')
  })
})
