import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android' | 'web',
  rnVisible: false,
  kcVisible: false,
  enabled: false,
  setEnabled: vi.fn((next: boolean) => {
    mocks.enabled = next
  }),
  height: { value: 0 },
  progress: { value: 0 },
  rnHideListeners: new Set<() => void>(),
  kcHideListeners: new Set<() => void>(),
}))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mocks.os
    },
  },
  Keyboard: {
    isVisible: () => mocks.rnVisible,
    addListener: (event: string, listener: () => void) => {
      if (event === 'keyboardDidHide') mocks.rnHideListeners.add(listener)
      return {
        remove: () => mocks.rnHideListeners.delete(listener),
      }
    },
  },
}))

vi.mock('react-native-keyboard-controller', () => ({
  KeyboardController: {
    isVisible: () => mocks.kcVisible,
  },
  KeyboardEvents: {
    addListener: (event: string, listener: () => void) => {
      if (event === 'keyboardDidHide') mocks.kcHideListeners.add(listener)
      return {
        remove: () => mocks.kcHideListeners.delete(listener),
      }
    },
  },
  useKeyboardContext: () => ({
    enabled: mocks.enabled,
    setEnabled: mocks.setEnabled,
    reanimated: {
      height: mocks.height,
      progress: mocks.progress,
    },
  }),
}))

import useKeyboardControllerEnabled, {
  resetKeyboardControllerLeasesForTest,
} from '@/hooks/useKeyboardControllerEnabled'

function Consumer({ active = true }: { active?: boolean }) {
  useKeyboardControllerEnabled(active)
  return null
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  resetKeyboardControllerLeasesForTest()
  mocks.os = 'ios'
  mocks.rnVisible = false
  mocks.kcVisible = false
  mocks.enabled = false
  mocks.setEnabled.mockClear()
  mocks.height.value = 0
  mocks.progress.value = 0
  mocks.rnHideListeners.clear()
  mocks.kcHideListeners.clear()
})

afterEach(() => {
  resetKeyboardControllerLeasesForTest()
  vi.useRealTimers()
})

it('enables on mount and disables immediately on unmount when keyboard is hidden', () => {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(<Consumer />)
  })
  expect(mocks.enabled).toBe(true)

  act(() => tree.unmount())
  expect(mocks.enabled).toBe(false)
  expect(mocks.kcHideListeners.size).toBe(0)
  expect(mocks.rnHideListeners.size).toBe(0)
})

it('stays enabled until keyboardDidHide when unmounting with the keyboard open', () => {
  let editor!: ReactTestRenderer
  act(() => {
    editor = create(<Consumer />)
  })
  expect(mocks.enabled).toBe(true)

  mocks.rnVisible = true
  mocks.kcVisible = true
  mocks.height.value = -336
  mocks.progress.value = 1

  act(() => editor.unmount())
  expect(mocks.enabled).toBe(true)
  expect(mocks.kcHideListeners.size).toBe(1)

  mocks.rnVisible = false
  mocks.kcVisible = false
  mocks.height.value = 0
  mocks.progress.value = 0
  for (const listener of [...mocks.kcHideListeners]) listener()

  expect(mocks.enabled).toBe(false)
  expect(mocks.height.value).toBe(0)
  expect(mocks.progress.value).toBe(0)
  expect(mocks.kcHideListeners.size).toBe(0)
  expect(mocks.rnHideListeners.size).toBe(0)
})

it('resets stale height and progress when falling back to React Native keyboardDidHide', () => {
  let editor!: ReactTestRenderer
  act(() => {
    editor = create(<Consumer />)
  })

  mocks.rnVisible = true
  mocks.kcVisible = true
  mocks.height.value = -336
  mocks.progress.value = 1

  act(() => editor.unmount())
  expect(mocks.enabled).toBe(true)

  mocks.rnVisible = false
  for (const listener of [...mocks.rnHideListeners]) listener()
  expect(mocks.enabled).toBe(true)

  vi.advanceTimersByTime(100)
  expect(mocks.enabled).toBe(false)
  expect(mocks.height.value).toBe(0)
  expect(mocks.progress.value).toBe(0)
  expect(mocks.kcHideListeners.size).toBe(0)
  expect(mocks.rnHideListeners.size).toBe(0)
})

it('keeps the controller enabled when another consumer mounts before hide finishes', () => {
  let editor!: ReactTestRenderer
  act(() => {
    editor = create(<Consumer />)
  })
  mocks.kcVisible = true
  mocks.height.value = -336
  mocks.progress.value = 1

  act(() => editor.unmount())
  expect(mocks.enabled).toBe(true)

  let street!: ReactTestRenderer
  act(() => {
    street = create(<Consumer />)
  })
  expect(mocks.kcHideListeners.size).toBe(0)

  mocks.kcVisible = false
  mocks.height.value = 0
  mocks.progress.value = 0
  for (const listener of [...mocks.kcHideListeners]) listener()
  expect(mocks.enabled).toBe(true)

  act(() => street.unmount())
  expect(mocks.enabled).toBe(false)
})

it('ref-counts overlapping consumers', () => {
  let first!: ReactTestRenderer
  let second!: ReactTestRenderer
  act(() => {
    first = create(<Consumer />)
    second = create(<Consumer />)
  })
  expect(mocks.enabled).toBe(true)

  act(() => first.unmount())
  expect(mocks.enabled).toBe(true)

  act(() => second.unmount())
  expect(mocks.enabled).toBe(false)
})

it('resets stale values on mount when keyboard is already closed', () => {
  mocks.height.value = -336
  mocks.progress.value = 1

  let street!: ReactTestRenderer
  act(() => {
    street = create(<Consumer />)
  })
  expect(mocks.enabled).toBe(true)
  expect(mocks.height.value).toBe(0)
  expect(mocks.progress.value).toBe(0)

  act(() => street.unmount())
  expect(mocks.enabled).toBe(false)
})

it('is a no-op on web', () => {
  mocks.os = 'web'
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(<Consumer />)
  })
  expect(mocks.setEnabled).not.toHaveBeenCalled()
  act(() => tree.unmount())
  expect(mocks.setEnabled).not.toHaveBeenCalled()
})
