import {
  type BottomTabBarProps,
  createBottomTabNavigator,
} from '@react-navigation/bottom-tabs'
import NavigationTabBar from '@/app/navigation/NavigationTabBar'
import HomeNavigator from '@/app/navigation/HomeNavigator'
import HomeTabsWarmer from '@/app/navigation/HomeTabsWarmer'
import { homeTabScreens } from '@/app/navigation/homeTabScreens'
import InertWhenBlurred from '@/app/navigation/InertWhenBlurred'
import { usePreferences } from '@/stores/preferences'
import usePublisher from '@/hooks/usePublisher'
import Constants from 'expo-constants'
import { View } from 'react-native'
import ProfileDetailOverlay from '@/features/profile/components/ProfileDetailOverlay'
import BuddiesEntryRow from '@/features/buddies/components/BuddiesEntryRow'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { analytics } from '@/lib/analytics'
import TakeoverEnvironment from '@/app/takeover/TakeoverEnvironment'
import DeferredTakeoverHosts from '@/app/takeover/DeferredTakeoverHosts'
import { useTakeover } from '@/stores/takeover'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { HomeTabStackParamList } from '@/types/homeStack'
import { releaseNotes } from '@/features/updates/constants/releaseNotes'
import { logger } from '@/lib/logger'
import { useRollover } from '@/features/service-reports/hooks/useRollover'
import useICloudPullSettled from '@/hooks/useICloudPullSettled'
import useAutoRescheduleFollowUps from '@/app/visits/useAutoRescheduleFollowUps'
import { UPDATE_REVEAL_VERSION } from '@/features/updates/constants/updateReveal'
import { isLaunchRevealArmed } from '@/features/updates/lib/devLaunchReveal'
import {
  RevealAction,
  evaluateRevealOnLaunch,
  getReleaseAnnounceBetween,
} from '@/features/updates/lib/evaluateRevealOnLaunch'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import HorizontalSafeArea from '@/components/ui/layout/HorizontalSafeArea'
import { SidebarGutterToggle } from '@/components/ui/SidebarToggle'
import { isRtlLayout } from '@/lib/direction'
import {
  getEffectiveTabOrder,
  isTabAvailable,
  type TabOrderKey,
} from '@/lib/tabOrderPreferences'

type LaunchDecision = {
  action: RevealAction
  currentVersion?: string

  notesSince?: string
}

const decideLaunch = (): LaunchDecision => {
  const currentVersion = Constants.expoConfig?.version
  const { lastAppVersion, updateReveal, unreadReleaseNotes } =
    usePreferences.getState()
  if (!currentVersion || !lastAppVersion) return { action: 'none' }

  if (isLaunchRevealArmed() && !updateReveal) {
    return { action: 'update-reveal', currentVersion }
  }
  logger.log('[HomeTabStack] currentVersion', currentVersion)
  logger.log('[HomeTabStack] lastVersion', lastAppVersion)
  const action = evaluateRevealOnLaunch({
    currentVersion,
    lastAppVersion,
    revealVersion: UPDATE_REVEAL_VERSION,
    revealEngaged: updateReveal?.version === UPDATE_REVEAL_VERSION,
    releaseAnnounce: getReleaseAnnounceBetween(
      releaseNotes,
      lastAppVersion,
      currentVersion
    ),
  })
  logger.log('[HomeTabStack] launch reveal action', action)

  return {
    action,
    currentVersion,
    notesSince: unreadReleaseNotes?.since ?? lastAppVersion,
  }
}

const Tab = createBottomTabNavigator<HomeTabStackParamList>()

const renderTabBar = (props: BottomTabBarProps) => (
  <NavigationTabBar {...props} />
)

const renderEmptyHeader = () => null

const renderTabScreen = (name: TabOrderKey) => {
  if (name === 'Home') {
    return <Tab.Screen key={name} name={name} component={HomeNavigator} />
  }
  return (
    <Tab.Screen
      key={name}
      name={name}
      getComponent={homeTabScreens[name].getComponent}
    />
  )
}

const HomeTabStack = () => {
  const { hasSidebar, navigationRail } = useAdaptiveLayout()
  const buddiesEnabled = useBuddiesEnabled()
  const buddyRequests = useBuddies((state) => state.incomingClaims.length)
  const developerTools = usePreferences((s) => s.developerTools)
  const storedTabOrder = usePreferences((s) => s.tabOrder)
  const set = usePreferences((s) => s.set)

  const revealShown = useTakeover(
    (s) =>
      s.arbiter.active?.kind === 'update-reveal' ||
      s.arbiter.active?.kind === 'review-prompt'
  )
  const { showsYearTabs } = usePublisher()
  const tabOrder = getEffectiveTabOrder(storedTabOrder).filter((name) =>
    isTabAvailable(name, { showsYearTabs })
  )

  const [launch] = useState(decideLaunch)

  useEffect(() => {
    const { action, currentVersion, notesSince } = launch
    if (action === 'none' || !currentVersion) return
    switch (action) {
      case 'update-reveal':
      case 'stamp-only':
        set({ lastAppVersion: currentVersion })
        return
      case 'whats-new':
        set({ lastAppVersion: currentVersion, unreadReleaseNotes: null })
        return
      case 'whats-new-card':
        set({
          lastAppVersion: currentVersion,
          unreadReleaseNotes: {
            since: notesSince ?? currentVersion,
            at: Date.now(),
            cardDismissed: false,
          },
        })
        return
    }
  }, [launch, set])

  const rollover = useRollover()
  const autoRolloverEnabled = usePreferences((s) => s.autoRolloverEnabled)

  const iCloudSettled = useICloudPullSettled()
  useAutoRescheduleFollowUps(iCloudSettled)

  const rolloverHandledRef = useRef(false)
  useEffect(() => {
    if (rolloverHandledRef.current || !iCloudSettled) return
    if (rollover.pending.length === 0 || !autoRolloverEnabled) return
    rolloverHandledRef.current = true
    rollover.apply()
  }, [autoRolloverEnabled, iCloudSettled, rollover])

  const tabBarPosition = hasSidebar
    ? ('left' as const)
    : navigationRail
      ? isRtlLayout() === (navigationRail === 'left')
        ? ('right' as const)
        : ('left' as const)
      : ('bottom' as const)

  const screenOptions = useMemo(
    () => ({
      header: renderEmptyHeader,
      tabBarPosition,
      freezeOnBlur: true,
    }),
    [tabBarPosition]
  )

  const screenLayout = useCallback(
    ({ children }: { children: ReactNode }) => (
      <HorizontalSafeArea covered={navigationRail}>
        <InertWhenBlurred>{children}</InertWhenBlurred>
      </HorizontalSafeArea>
    ),
    [navigationRail]
  )

  return (
    <View style={{ flexGrow: 1 }}>
      <TakeoverEnvironment />
      <Tab.Navigator
        initialRouteName='Home'
        tabBar={renderTabBar}
        screenOptions={screenOptions}
        layout={({ state, navigation, children }) => (
          <View
            style={{ flex: 1 }}
            accessibilityElementsHidden={revealShown}
            importantForAccessibility={
              revealShown ? 'no-hide-descendants' : 'auto'
            }
          >
            <HomeTabsWarmer
              state={state}
              navigation={navigation}
              hasSidebar={hasSidebar}
            />
            <SidebarGutterToggle />
            <View style={{ flex: 1, zIndex: 0 }}>{children}</View>
          </View>
        )}
        screenLayout={screenLayout}
      >
        {tabOrder.flatMap((name) =>
          name === 'Contacts'
            ? [
                renderTabScreen(name),
                <Tab.Screen
                  key='Map'
                  name='Map'
                  getComponent={homeTabScreens.Map.getComponent}
                />,
                ...(hasSidebar
                  ? [
                      <Tab.Screen
                        key='Territories'
                        name='Territories'
                        getComponent={homeTabScreens.Territories.getComponent}
                      />,
                    ]
                  : []),
              ]
            : [renderTabScreen(name)]
        )}
        {hasSidebar && buddiesEnabled && (
          <Tab.Screen
            name='Buddies'
            options={{
              tabBarBadge: buddyRequests > 0 ? buddyRequests : undefined,
            }}
            listeners={{
              tabPress: () =>
                analytics.capture('buddies_opened', {
                  source: 'sidebar',
                  has_requests: buddyRequests > 0,
                }),
            }}
            getComponent={homeTabScreens.Buddies.getComponent}
          />
        )}
        {developerTools && (
          <Tab.Screen
            name='Tools'
            getComponent={homeTabScreens.Tools.getComponent}
          />
        )}
        {hasSidebar && (
          <Tab.Screen
            name='Settings'
            getComponent={homeTabScreens.Settings.getComponent}
          />
        )}
      </Tab.Navigator>
      <ProfileDetailOverlay
        renderBuddies={(onBeforeNavigate) => (
          <BuddiesEntryRow
            source='profile'
            onBeforeNavigate={onBeforeNavigate}
            stacked
          />
        )}
      />
      <DeferredTakeoverHosts
        launchReveal={launch.action === 'update-reveal'}
        whatsNewSince={
          launch.action === 'whats-new' ? launch.notesSince : undefined
        }
      />
    </View>
  )
}

export default HomeTabStack
