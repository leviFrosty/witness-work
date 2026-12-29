import { useEffect, useState } from 'react'
import { useIsFocused } from '@react-navigation/native'
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs'
import TabBar from '@/components/ui/TabBar'
import AccountMenu from '@/components/AccountMenu'
import type { RootStackNavigation } from '@/types/rootStack'
import type { HomeTabStackNavigation } from '@/types/homeStack'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import ScribeQuickActionRow from '@/features/scribe/components/ScribeQuickActionRow'

import { preloadHomeTab } from '@/app/navigation/preloadHomeTab'
import { errorTracking } from '@/lib/errorTracking'
import * as SystemMenu from '../../../modules/system-menu'

const SIDEBAR_ONLY_TABS = new Set(['Map', 'Territories'])

const withoutSidebarOnlyTabs = (
  props: BottomTabBarProps
): BottomTabBarProps => {
  const { state } = props
  if (!state.routes.some((route) => SIDEBAR_ONLY_TABS.has(route.name)))
    return props
  const focusedKey = state.routes[state.index]?.key
  const routes = state.routes.filter(
    (route) => !SIDEBAR_ONLY_TABS.has(route.name)
  )
  return {
    ...props,
    state: {
      ...state,
      routes,
      index: routes.findIndex((route) => route.key === focusedKey),
    },
  }
}

export default function NavigationTabBar(barProps: BottomTabBarProps) {
  const [commandPressed, setCommandPressed] = useState(false)
  const isFocused = useIsFocused()
  const { hasSidebar, sidebarVisible } = useAdaptiveLayout()
  const props = hasSidebar ? barProps : withoutSidebarOnlyTabs(barProps)
  const navigationVisible = !hasSidebar || sidebarVisible
  const shortcuts = props.state.routes.map((route, index) => ({
    route,
    input: String(index + 1),
  }))

  useEffect(() => {
    if (!SystemMenu.supportsNavigationShortcuts) return
    const keySubscription = SystemMenu.subscribeToCommandKey(({ pressed }) => {
      setCommandPressed(pressed)
    })
    return () => keySubscription?.remove()
  }, [])

  useEffect(() => {
    if (!SystemMenu.supportsNavigationShortcuts) return
    const shortcutSubscription = SystemMenu.subscribeToNavigationShortcut(
      ({ input }) => {
        if (!isFocused) return
        const route = props.state.routes.find(
          (_, index) => input === String(index + 1)
        )
        if (!route) return
        const selected = props.state.routes[props.state.index]
        const pressTab = () => {
          const event = props.navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          })

          if (selected.key !== route.key && !event.defaultPrevented) {
            props.navigation.navigate(route.name, route.params)
          }
        }

        try {
          pressTab()
        } catch (error) {
          errorTracking.captureException(error)
        }
      }
    )
    return () => shortcutSubscription?.remove()
  }, [isFocused, props.navigation, props.state])

  useEffect(() => {
    if (!SystemMenu.supportsNavigationShortcuts) return
    void SystemMenu.configureNavigationShortcuts(
      isFocused ? props.state.routes.map((_, index) => String(index + 1)) : []
    ).catch((error: unknown) => {
      errorTracking.captureException(error)
    })
    return () => {
      void SystemMenu.configureNavigationShortcuts([]).catch((error: unknown) =>
        errorTracking.captureException(error)
      )
    }
  }, [isFocused, props.state.routes])

  return (
    <TabBar
      {...props}
      onPreloadTab={(name) => {
        void preloadHomeTab(name)
      }}
      renderQuickActionLeading={(close) => (
        <ScribeQuickActionRow onAction={close} />
      )}
      renderSidebarAccount={(compact) => (
        <AccountMenu
          variant='sidebar'
          compact={compact}
          navigation={
            props.navigation as unknown as RootStackNavigation &
              HomeTabStackNavigation
          }
        />
      )}
      shortcutHints={
        isFocused && navigationVisible && commandPressed
          ? Object.fromEntries(
              shortcuts.map(({ route, input }) => [route.key, input])
            )
          : undefined
      }
    />
  )
}
