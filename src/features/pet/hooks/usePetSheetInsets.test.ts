import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android' | 'web',
  insets: { top: 0, bottom: 0, left: 0, right: 0 },
}))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mockState.os
    },
    select: <T>(specifics: { ios?: T; android?: T; web?: T; default?: T }) =>
      specifics[mockState.os] !== undefined
        ? specifics[mockState.os]
        : specifics.default,
  },
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockState.insets,
}))

import usePetSheetInsets from '@/features/pet/hooks/usePetSheetInsets'

const Harness = () => React.createElement('Insets', usePetSheetInsets())

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function readInsets(
  os: 'ios' | 'android' | 'web',
  insets: { top: number; bottom: number }
) {
  mockState.os = os
  mockState.insets = { ...insets, left: 0, right: 0 }
  act(() => {
    renderer = create(React.createElement(Harness))
  })
  return renderer!.root.findByType('Insets' as never).props as ReturnType<
    typeof usePetSheetInsets
  >
}

describe('usePetSheetInsets', () => {
  it('uses formSheet offsets on iOS', () => {
    expect(readInsets('ios', { top: 59, bottom: 34 })).toEqual({
      top: 24,
      bottom: 8,
    })
  })

  it('uses safe-area offsets on Android', () => {
    expect(readInsets('android', { top: 28, bottom: 24 })).toEqual({
      top: 40,
      bottom: 24,
    })
    expect(readInsets('android', { top: 24, bottom: 0 })).toEqual({
      top: 36,
      bottom: 20,
    })
  })

  it('respects non-zero safe-area insets on mobile web / PWA and keeps panel floor on desktop web', () => {
    expect(readInsets('web', { top: 47, bottom: 34 })).toEqual({
      top: 59,
      bottom: 34,
    })
    expect(readInsets('web', { top: 0, bottom: 0 })).toEqual({
      top: 24,
      bottom: 20,
    })
  })
})
