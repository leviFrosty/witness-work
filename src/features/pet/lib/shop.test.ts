import { describe, expect, it } from 'vitest'
import {
  HAT_UNLOCK_ORDER,
  SECRET_ROOM_ITEMS,
  STARTER_ROOM_ITEMS,
  STUDY_UNLOCK_ORDER,
  UNLOCK_ORDER,
} from '@/types/pet'
import { ITEM_PRICES, priceOf } from '@/features/pet/lib/prices'
import { shopItemState, tabGap } from '@/features/pet/lib/shop'

describe('Shop prices', () => {
  it('prices every regular item and hat, and no starter or secret', () => {
    for (const item of [
      ...UNLOCK_ORDER,
      ...STUDY_UNLOCK_ORDER,
      ...HAT_UNLOCK_ORDER,
    ])
      expect(priceOf(item)).not.toBeNull()
    for (const item of [...STARTER_ROOM_ITEMS, ...SECRET_ROOM_ITEMS])
      expect(priceOf(item)).toBeNull()
    expect(Object.keys(ITEM_PRICES).sort()).toEqual(
      [...UNLOCK_ORDER, ...STUDY_UNLOCK_ORDER, ...HAT_UNLOCK_ORDER].sort()
    )
  })

  it('tells current, owned, for sale, short and secret apart', () => {
    const wallet = 35
    const state = (item: string, owned = false, current = false) =>
      shopItemState({ item, owned, current, wallet })
    expect(state('hat:bow', true, true)).toBe('current')
    expect(state('hat:bow', true)).toBe('owned')
    expect(state('hat:bow')).toBe('forSale')
    expect(state('hat:beanie')).toBe('short')
    expect(state('hat:tophat')).toBe('short')
    expect(state('hat:duck')).toBe('secret')

    expect(state('hat:duck', true)).toBe('owned')
  })
})

describe('Shop categories', () => {
  it('keep the least gap when every tab fits', () => {
    expect(tabGap(1000, 60, 4)).toBe(4)
    expect(tabGap(0, 60, 4)).toBe(4)
  })

  it('cut the last tab in view about in half when they don’t all fit', () => {
    for (const room of [200, 260, 333, 361]) {
      const tab = 60
      const gap = tabGap(room, tab, 4)
      expect(gap).toBeGreaterThanOrEqual(4)
      const whole = Math.floor((room - tab / 2) / (tab + 4))
      expect(room - whole * (tab + gap)).toBeCloseTo(tab / 2)
    }
  })
})
