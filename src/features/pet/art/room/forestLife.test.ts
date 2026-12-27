import { describe, expect, it } from 'vitest'
import { butterflyEase } from '@/features/pet/art/room/forestLife'

describe('butterflyEase', () => {
  it('eases in, sustains 1 during cruise, and eases out', () => {
    expect(butterflyEase(0)).toBeCloseTo(0, 6)
    expect(butterflyEase(1 / 12)).toBeCloseTo(Math.SQRT1_2, 6)
    expect(butterflyEase(1 / 6)).toBeCloseTo(1, 6)
    expect(butterflyEase(0.5)).toBeCloseTo(1, 6)
    expect(butterflyEase(5 / 6)).toBeCloseTo(1, 6)
    expect(butterflyEase(11 / 12)).toBeCloseTo(Math.SQRT1_2, 6)
    expect(butterflyEase(1)).toBeCloseTo(0, 6)
  })
})
