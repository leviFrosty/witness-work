import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ActivityIndicator = vi.hoisted(
  () =>
    function ActivityIndicator() {
      return React.createElement('activity-indicator')
    }
)

vi.mock('react-native', () => ({
  ActivityIndicator,
  View: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('view', null, children),
}))

vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ canGoBack: () => false, goBack: vi.fn() }),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { background: '#000', textAlt: '#888', accent: '#0f0' },
  }),
}))

vi.mock('@/components/ui/Button', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}))

vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}))

import {
  isLazyScreenLoaded,
  lazyScreen,
  preloadLazyScreen,
} from '@/lib/lazyScreen'

function ReadyScreen({ label }: { label: string }) {
  return <div data-ready={label}>{label}</div>
}

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

describe('lazyScreen', () => {
  it('renders synchronously with no spinner when preloaded before mount', async () => {
    const load = vi.fn(async () => ReadyScreen)
    const Screen = lazyScreen(load)

    expect(isLazyScreenLoaded(Screen)).toBe(false)
    expect(await preloadLazyScreen(Screen)).toBe(true)
    expect(isLazyScreenLoaded(Screen)).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)

    act(() => {
      renderer = create(<Screen label='Schedule' />)
    })

    expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(0)
    expect(
      renderer!.root.findByProps({ 'data-ready': 'Schedule' })
    ).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('deduplicates an in-flight preload when mounted before it settles', async () => {
    let resolveLoad!: (component: typeof ReadyScreen) => void
    const load = vi.fn(
      () =>
        new Promise<typeof ReadyScreen>((resolve) => {
          resolveLoad = resolve
        })
    )
    const Screen = lazyScreen(load)

    const preloadPromise = Screen.preload()
    expect(load).toHaveBeenCalledTimes(1)

    act(() => {
      renderer = create(<Screen label='Contacts' />)
    })

    expect(load).toHaveBeenCalledTimes(1)
    expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(1)

    await act(async () => {
      resolveLoad(ReadyScreen)
      await preloadPromise
    })

    expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(0)
    expect(
      renderer!.root.findByProps({ 'data-ready': 'Contacts' })
    ).toBeTruthy()

    act(() => renderer!.unmount())
    act(() => {
      renderer = create(<Screen label='Contacts again' />)
    })
    expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(0)
    expect(
      renderer!.root.findByProps({ 'data-ready': 'Contacts again' })
    ).toBeTruthy()
  })

  it('returns false on failed preload and allows a later load to succeed', async () => {
    const load = vi
      .fn<() => Promise<typeof ReadyScreen>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(ReadyScreen)
    const Screen = lazyScreen(load)

    expect(await Screen.preload()).toBe(false)
    expect(Screen.isLoaded()).toBe(false)

    expect(await Screen.preload()).toBe(true)
    expect(Screen.isLoaded()).toBe(true)

    act(() => {
      renderer = create(<Screen label='Progress' />)
    })
    expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(0)
    expect(
      renderer!.root.findByProps({ 'data-ready': 'Progress' })
    ).toBeTruthy()
  })

  it('treats non-lazy components as already loaded', async () => {
    expect(isLazyScreenLoaded(ReadyScreen)).toBe(true)
    expect(await preloadLazyScreen(ReadyScreen)).toBe(true)
  })
})
