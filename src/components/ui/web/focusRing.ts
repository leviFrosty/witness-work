import { contrastRatio, mix } from '@/lib/color'

export const FOCUS_RING_MIN_CONTRAST = 3

const START = 0.45
const STEP = 0.05

type Surfaces = {
  text: string
  background: string
  backgroundLighter: string
  card: string
}

export function focusRingColor(colors: Surfaces): string {
  const surfaces = [colors.background, colors.backgroundLighter, colors.card]
  for (let amount = START; amount < 1; amount += STEP) {
    const ring = mix(colors.background, colors.text, amount)
    if (
      surfaces.every(
        (surface) => contrastRatio(ring, surface) >= FOCUS_RING_MIN_CONTRAST
      )
    )
      return ring
  }
  return colors.text
}
