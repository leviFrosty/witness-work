import React, { type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: {
    select: <T,>(specifics: { ios?: T; default?: T }) =>
      specifics.ios ?? specifics.default,
  },
  View: ({
    children,
    ...props
  }: {
    children?: ReactNode
    [key: string]: unknown
  }) => React.createElement('View', props, children),
}))
vi.mock('@/components/ui/Button', () => ({
  default: ({
    children,
    ...props
  }: {
    children?: ReactNode
    [key: string]: unknown
  }) => React.createElement('Button', props, children),
}))
vi.mock('@/features/pet/components/GamePixels', () => ({
  GameFrame: ({
    children,
    ...props
  }: {
    children?: ReactNode
    [key: string]: unknown
  }) => React.createElement('GameFrame', props, children),
  gamePixelScale: () => 2,
}))
vi.mock('@/features/pet/lib/names', () => ({
  coatName: (species: string, id: string) => `${species}:${id}`,
}))

import { SPECIES } from '@/features/pet/art'
import type { GamePalette } from '@/features/pet/art/gameUi'
import PetCoatSwatches from '@/features/pet/components/PetCoatSwatches'

const PALETTE = { cardEdge: 0x112233 } as unknown as GamePalette

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('PetCoatSwatches', () => {
  it('uses checked in accessibilityState for radio swatches', () => {
    const [first, second] = SPECIES.cat.coatIds
    act(() => {
      renderer = create(
        React.createElement(PetCoatSwatches, {
          species: 'cat',
          coat: first,
          onSelect: vi.fn(),
          palette: PALETTE,
        })
      )
    })
    const buttons = renderer!.root.findAllByType('Button' as never)
    expect(buttons.length).toBe(SPECIES.cat.coatIds.length)
    expect(buttons[0].props.accessibilityRole).toBe('radio')
    expect(buttons[0].props.accessibilityState).toEqual({ checked: true })
    expect(buttons[1].props.accessibilityState).toEqual({ checked: false })
    expect(second).toBeDefined()
  })
})
