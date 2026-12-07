import { useEffect, useLayoutEffect, useRef } from 'react'
import { CommonActions } from '@react-navigation/native'
import { useAfterLaunch } from '@/app/launch/useAfterLaunch'
import type { HomeTabsWarmerProps } from '@/app/navigation/HomeTabsWarmer'
import type { HomeTabName } from '@/app/navigation/homeTabScreens'
import { preloadHomeTab } from '@/app/navigation/preloadHomeTab'
import {
  readVisitedHomeTabs,
  recordVisitedHomeTab,
} from '@/app/navigation/visitedHomeTabs'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { whenIdle } from '@/lib/whenIdle'
import { usePreferences } from '@/stores/preferences'

const WARM_IDLE_TIMEOUT_MS = 1_500

export function canPreMountHomeTab(
  name: HomeTabName,
  {
    hasSidebar,
    contactsView,
    buddiesOnboarded,
  }: {
    hasSidebar: boolean
    contactsView: 'list' | 'map'
    buddiesOnboarded: boolean
  }
): boolean {
  switch (name) {
    case 'Map':
    case 'Tools':
      return false
    case 'Contacts':
      return hasSidebar || contactsView !== 'map'
    case 'Buddies':
      return buddiesOnboarded
    case 'Home':
    case 'Schedule':
    case 'Progress':
    case 'Territories':
    case 'Settings':
      return true
  }
}

const waitForIdle = (signal: { cancelled: boolean }) =>
  new Promise<boolean>((resolve) => {
    if (signal.cancelled) return resolve(false)
    whenIdle(() => resolve(!signal.cancelled), {
      timeout: WARM_IDLE_TIMEOUT_MS,
    })
  })

const waitForFrame = (signal: { cancelled: boolean }) =>
  new Promise<boolean>((resolve) => {
    if (signal.cancelled) return resolve(false)
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(() => resolve(!signal.cancelled), 0)
      return
    }
    requestAnimationFrame(() => resolve(!signal.cancelled))
  })

export default function HomeTabsWarmer({
  state,
  navigation,
  hasSidebar,
}: HomeTabsWarmerProps) {
  const afterIdle = useAfterLaunch('idle')
  const focusedName = state.routes[state.index]?.name
  const warmedKeys = useRef(new Set<string>())
  const stateRef = useRef(state)
  const navigationRef = useRef(navigation)
  useLayoutEffect(() => {
    stateRef.current = state
    navigationRef.current = navigation
  })

  useEffect(() => {
    if (!focusedName || focusedName === 'Tools') return
    let cancelled = false
    void preloadHomeTab(focusedName).then((loaded) => {
      if (!cancelled && loaded) recordVisitedHomeTab(focusedName)
    })
    return () => {
      cancelled = true
    }
  }, [focusedName])

  const routeSignature = state.routes.map((route) => route.key).join('|')

  useEffect(() => {
    if (!afterIdle) return
    const visited = readVisitedHomeTabs()
    if (visited.length === 0) return

    const currentState = stateRef.current
    const currentFocusedKey = currentState.routes[currentState.index]?.key
    const candidates = visited
      .map((name) => currentState.routes.find((route) => route.name === name))
      .filter((route): route is (typeof currentState.routes)[number] => {
        if (!route) return false
        if (route.key === currentFocusedKey) return false
        if (warmedKeys.current.has(route.key)) return false
        if (currentState.preloadedRouteKeys.includes(route.key)) return false
        return true
      })

    if (candidates.length === 0) return

    const signal = { cancelled: false }

    const loads = candidates.map((route) => ({
      route,
      loaded: preloadHomeTab(route.name),
    }))

    void (async () => {
      for (const { route, loaded } of loads) {
        const ok = await loaded
        if (signal.cancelled || !ok) continue
        warmedKeys.current.add(route.key)

        const safeToMount = canPreMountHomeTab(route.name, {
          hasSidebar,
          contactsView: usePreferences.getState().contactsView,
          buddiesOnboarded: useBuddies.getState().onboardingComplete,
        })
        if (!safeToMount) continue

        if (!(await waitForIdle(signal))) return

        const latest = stateRef.current
        const latestFocusedKey = latest.routes[latest.index]?.key
        const stillPresent = latest.routes.some(
          (entry) => entry.key === route.key
        )
        if (
          !stillPresent ||
          latestFocusedKey === route.key ||
          latest.preloadedRouteKeys.includes(route.key)
        )
          continue

        navigationRef.current.dispatch(CommonActions.preload(route.name))
        if (!(await waitForFrame(signal))) return
      }
    })()

    return () => {
      signal.cancelled = true
    }
  }, [afterIdle, hasSidebar, routeSignature])

  return null
}
