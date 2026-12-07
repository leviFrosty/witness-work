import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TabNavigationState } from '@react-navigation/native'
import type { HomeTabStackParamList } from '@/types/homeStack'

const mocks = vi.hoisted(() => ({
  afterIdle: false,
  preloadHomeTab: vi.fn<(name: string) => Promise<boolean>>(),
  idleCallbacks: [] as (() => void)[],
  contactsView: 'list' as 'list' | 'map',
  buddiesOnboarded: false,
}))

vi.mock('@react-navigation/native', () => ({
  CommonActions: {
    preload: (name: string, params?: unknown) => ({
      type: 'PRELOAD',
      payload: { name, params },
    }),
  },
}))

vi.mock(
  '@/app/navigation/visitedHomeTabs',
  async () => import('@/app/navigation/visitedHomeTabs.web')
)

vi.mock('@/app/launch/useAfterLaunch', () => ({
  useAfterLaunch: () => mocks.afterIdle,
}))

vi.mock('@/app/navigation/preloadHomeTab', () => ({
  preloadHomeTab: (name: string) => mocks.preloadHomeTab(name),
}))

vi.mock('@/lib/whenIdle', () => ({
  whenIdle: (callback: () => void) => {
    mocks.idleCallbacks.push(callback)
    return () => {}
  },
}))

vi.mock('@/stores/preferences', () => ({
  usePreferences: {
    getState: () => ({ contactsView: mocks.contactsView }),
  },
}))

vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: {
    getState: () => ({ onboardingComplete: mocks.buddiesOnboarded }),
  },
}))

import HomeTabsWarmer, {
  canPreMountHomeTab,
} from '@/app/navigation/HomeTabsWarmer.web'
import {
  clearVisitedHomeTabs,
  readVisitedHomeTabs,
  recordVisitedHomeTab,
} from '@/app/navigation/visitedHomeTabs.web'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key)
    },
    setItem: (key, value) => {
      map.set(key, value)
    },
  }
}

function makeState(
  names: (keyof HomeTabStackParamList)[],
  index = 0,
  preloadedRouteKeys: string[] = []
): TabNavigationState<HomeTabStackParamList> {
  return {
    type: 'tab',
    stale: false,
    key: 'tab-1',
    index,
    routeNames: names,
    routes: names.map((name) => ({ key: `${name}-key`, name })),
    history: [{ type: 'route', key: `${names[index]}-key` }],
    preloadedRouteKeys,
  }
}

let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  mocks.afterIdle = false
  mocks.preloadHomeTab = vi.fn(async () => true)
  mocks.idleCallbacks = []
  mocks.contactsView = 'list'
  mocks.buddiesOnboarded = false
  vi.stubGlobal('localStorage', createMemoryStorage())
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0)
    return 1
  })
  clearVisitedHomeTabs()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
})

describe('visitedHomeTabs', () => {
  it('stores visited tabs in MRU order and ignores Tools and unknown names', () => {
    expect(readVisitedHomeTabs()).toEqual([])
    recordVisitedHomeTab('Schedule')
    recordVisitedHomeTab('Contacts')
    recordVisitedHomeTab('Tools')
    recordVisitedHomeTab('UnknownTab')
    recordVisitedHomeTab('Schedule')

    expect(readVisitedHomeTabs()).toEqual(['Schedule', 'Contacts'])

    clearVisitedHomeTabs()
    expect(readVisitedHomeTabs()).toEqual([])
  })

  it('handles corrupt localStorage gracefully', () => {
    localStorage.setItem('ww-visited-home-tabs-v1', '{bad json')
    expect(readVisitedHomeTabs()).toEqual([])
  })
})

describe('canPreMountHomeTab', () => {
  it('blocks Map, Tools, phone map Contacts, and non-onboarded Buddies', () => {
    expect(
      canPreMountHomeTab('Schedule', {
        hasSidebar: false,
        contactsView: 'list',
        buddiesOnboarded: false,
      })
    ).toBe(true)
    expect(
      canPreMountHomeTab('Map', {
        hasSidebar: true,
        contactsView: 'list',
        buddiesOnboarded: true,
      })
    ).toBe(false)
    expect(
      canPreMountHomeTab('Tools', {
        hasSidebar: true,
        contactsView: 'list',
        buddiesOnboarded: true,
      })
    ).toBe(false)
    expect(
      canPreMountHomeTab('Contacts', {
        hasSidebar: false,
        contactsView: 'map',
        buddiesOnboarded: false,
      })
    ).toBe(false)
    expect(
      canPreMountHomeTab('Contacts', {
        hasSidebar: true,
        contactsView: 'map',
        buddiesOnboarded: false,
      })
    ).toBe(true)
    expect(
      canPreMountHomeTab('Buddies', {
        hasSidebar: true,
        contactsView: 'list',
        buddiesOnboarded: false,
      })
    ).toBe(false)
    expect(
      canPreMountHomeTab('Buddies', {
        hasSidebar: true,
        contactsView: 'list',
        buddiesOnboarded: true,
      })
    ).toBe(true)
  })
})

describe('HomeTabsWarmer', () => {
  it('warms previously visited tabs in MRU order after launch idle and skips Map pre-mount', async () => {
    recordVisitedHomeTab('Progress')
    recordVisitedHomeTab('Map')
    recordVisitedHomeTab('Schedule')

    const dispatch = vi.fn()
    const state = makeState(['Home', 'Schedule', 'Contacts', 'Map', 'Progress'])

    await act(async () => {
      renderer = create(
        <HomeTabsWarmer state={state} navigation={{ dispatch }} hasSidebar />
      )
    })

    expect(mocks.preloadHomeTab).toHaveBeenCalledWith('Home')
    expect(mocks.preloadHomeTab).not.toHaveBeenCalledWith('Schedule')
    expect(dispatch).not.toHaveBeenCalled()

    mocks.afterIdle = true
    await act(async () => {
      renderer!.update(
        <HomeTabsWarmer state={state} navigation={{ dispatch }} hasSidebar />
      )
    })

    expect(mocks.preloadHomeTab).toHaveBeenCalledWith('Schedule')
    expect(mocks.preloadHomeTab).toHaveBeenCalledWith('Map')
    expect(mocks.preloadHomeTab).toHaveBeenCalledWith('Progress')
    expect(mocks.preloadHomeTab).not.toHaveBeenCalledWith('Contacts')

    expect(dispatch).not.toHaveBeenCalled()
    await act(async () => {
      mocks.idleCallbacks.shift()?.()
    })
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch).toHaveBeenLastCalledWith({
      type: 'PRELOAD',
      payload: { name: 'Schedule', params: undefined },
    })

    await act(async () => {
      mocks.idleCallbacks.shift()?.()
    })
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(dispatch).toHaveBeenLastCalledWith({
      type: 'PRELOAD',
      payload: { name: 'Progress', params: undefined },
    })
  })

  it('does not record a focused tab as visited when its chunk fails to load', async () => {
    mocks.preloadHomeTab = vi.fn(async () => false)
    const dispatch = vi.fn()
    const state = makeState(['Home', 'Schedule'], 1)

    await act(async () => {
      renderer = create(
        <HomeTabsWarmer
          state={state}
          navigation={{ dispatch }}
          hasSidebar={false}
        />
      )
    })

    expect(readVisitedHomeTabs()).toEqual([])
  })
})
