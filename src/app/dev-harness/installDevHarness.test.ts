import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const show = vi.hoisted(() => {
  vi.stubGlobal('__DEV__', false)
  return vi.fn()
})

vi.mock('react-native', () => ({
  Alert: { alert: show },
  I18nManager: { isRTL: false },
  LogBox: { ignoreAllLogs: vi.fn() },
  Platform: {
    OS: 'ios',
    select: (options: { ios?: unknown }) => options.ios,
  },
  Settings: { get: vi.fn() },
}))
vi.mock('@react-navigation/native', () => ({ CommonActions: {} }))
vi.mock('@/lib/perf', () => ({ perf: {} }))
vi.mock('@/stores/displayRegions', () => ({ useDisplayRegions: {} }))
vi.mock('@/stores/appLock', () => ({
  useAppLockSession: {},
  useAppLockSettings: {},
}))
vi.mock('@/stores/contactsStore', () => ({ default: {} }))
vi.mock('@/stores/geocodeRetry', () => ({ useGeocodeRetry: {} }))
vi.mock('@/features/map/stores/mapFindSkips', () => ({ useMapFindSkips: {} }))
vi.mock('@/features/updates/stores/helpCenter', () => ({
  useHelpCenterStore: {},
}))
vi.mock('@/stores/conversationStore', () => ({ default: {} }))
vi.mock('@/stores/serviceReport', () => ({ default: {} }))
vi.mock('@/stores/mileage', () => ({ default: {} }))
vi.mock('@/stores/serverBuddyLimits', () => ({ useServerBuddyLimits: {} }))
vi.mock('@/stores/sharedCars', () => ({ default: {} }))
vi.mock('@/stores/sharedContactsStore', () => ({
  useSharedContactsStore: {},
}))
vi.mock('@/stores/pet', () => ({ default: {} }))
vi.mock('@/features/pet/stores/petPriceDrop', () => ({ usePetPriceDrop: {} }))
vi.mock('@/stores/routine', () => ({ default: {} }))
vi.mock('@/stores/rewardStack', () => ({ useRewardStack: {} }))
vi.mock('@/stores/categories', () => ({ default: {} }))
vi.mock('@/stores/preferences', () => ({ usePreferences: {} }))
vi.mock('@/lib/labs', () => ({ useLabsStore: {} }))
vi.mock('@/stores/editMode', () => ({ useEditModeStore: {} }))
vi.mock('@/stores/profile', () => ({ useProfile: {} }))
vi.mock('@/stores/profileOverlay', () => ({ useProfileOverlay: {} }))
vi.mock('@/lib/featureFlags', () => ({
  FeatureFlag: {},
  setDevFlagOverride: vi.fn(),
  setDevFlagPayloadOverride: vi.fn(),
}))
vi.mock('@/features/contacts/lib/linking', () => ({ navigationRef: {} }))
vi.mock('@/features/buddies/stores/buddiesStore', () => ({ useBuddies: {} }))
vi.mock('@/features/buddies/stores/buddiesDiagnostics', () => ({
  useBuddiesDiagnostics: {},
}))
vi.mock('@/lib/appUpdate', () => ({ useUpdateRequired: {} }))
vi.mock('@/features/notifications/stores/notificationsTray', () => ({
  useNotificationsTray: {},
}))
vi.mock('@/app/account/signInNoticesStore', () => ({ useSignInNotices: {} }))
vi.mock('@/app/account/keyChange/passkeyNoticeStore', () => ({
  useKeyChangePasskeyNotice: {},
}))
vi.mock('@/features/profile/stores/streakCelebration', () => ({
  useStreakCelebration: {},
}))
vi.mock('@/features/updates/stores/updateReveal', () => ({
  useUpdateRevealStore: {},
}))
vi.mock('@/features/updates/stores/reviewPrompt', () => ({
  useReviewPromptStore: {},
}))
vi.mock('@/features/updates/stores/whatsNewSheet', () => ({
  useWhatsNewSheetStore: {},
}))
vi.mock('@/features/updates/stores/pendingUpdate', () => ({
  usePendingUpdate: {},
}))
vi.mock('@/features/milestones/stores/milestoneReveal', () => ({
  useMilestoneRevealStore: {},
}))
vi.mock('@/stores/calendarSync', () => ({
  useCalendarPublishing: {},
  useCalendarSync: {},
}))
vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: {},
  checkBuddiesRelay: vi.fn(),
}))
vi.mock('@/features/buddies/lib/testing/cryptoVectors', () => ({
  checkCryptoVectors: vi.fn(),
}))
vi.mock('@/lib/sharedSpaces/testing/spaceVectors', () => ({
  checkSpaceVectors: vi.fn(),
}))
vi.mock('@/app/dev-harness/sharedCars', () => ({ sharedCarsHarness: {} }))
vi.mock('@/app/dev-harness/sharedContacts', () => ({
  sharedContactsHarness: {},
}))
vi.mock('@/app/dev-harness/territories', () => ({ territoriesHarness: {} }))
vi.mock('@/constants/apis', () => ({ default: {} }))
vi.mock('@/app/dev-harness/scenarios', () => ({ SCENARIO_NAMES: [] }))
vi.mock('@/app/dev-fixtures/todayRoute', () => ({
  buildTodayRouteFixture: vi.fn(),
}))
vi.mock('@/app/dev-fixtures/routeDemo', () => ({
  buildRouteDemoFixture: vi.fn(),
}))
vi.mock('@/features/route-planning/stores/savedPlaces', () => ({
  useSavedPlaces: {},
}))
vi.mock('@/features/route-planning/stores/savedRoutes', () => ({
  useSavedRoutes: {},
}))
vi.mock('@/features/territories/stores/territories', () => ({
  useTerritories: {},
}))
vi.mock('@/features/territories/stores/territoriesView', () => ({
  useTerritoriesView: {},
}))
vi.mock('@/features/territories/stores/territoryVisits', () => ({
  useTerritoryVisits: {},
}))
vi.mock('@/app/dev-harness/seedScenario', () => ({
  cancelSeedRootReset: vi.fn(),
  seedScenario: vi.fn(),
}))
vi.mock('@/app/dev-harness/pet', () => ({ petHarness: {} }))
vi.mock('@/app/dev-harness/keyChange', () => ({ keyChangeHarness: {} }))
vi.mock('@/app/dev-harness/cloudSync', () => ({ cloudSyncHarness: {} }))
vi.mock('@/app/dev-harness/revenueCat', () => ({ revenueCatHarness: {} }))
vi.mock('@/app/dev-harness/appUpdate', () => ({ appUpdateHarness: {} }))
vi.mock('@/app/dev-harness/session', () => ({ sessionHarness: {} }))
vi.mock('@/app/dev-harness/scribe', () => ({ scribeHarness: {} }))
vi.mock('@/lib/http/online', () => ({
  getOnline: vi.fn(),
  simulateOffline: vi.fn(),
}))
vi.mock('@/stores/mmkv', () => ({
  isStorageLocked: vi.fn(),
  mmkvStorage: {},
  simulateLockedLaunch: vi.fn(),
}))
vi.mock('@/lib/hotUpdater', () => ({ reloadApp: vi.fn() }))
vi.mock('@/lib/richText/noteEditorSession', () => ({
  isNoteEditorLoaded: vi.fn(),
}))
vi.mock('@/app/dev-harness/account', () => ({
  accountHarness: {},
  backupHarness: {},
  handoffHarness: {},
  approvalHarness: {},
  passkeyPromptHarness: {},
}))
vi.mock('@/app/dev-harness/passkeySignIn', () => ({
  passkeySignInHarness: {},
}))
vi.mock('@/app/dev-harness/backupFile', () => ({ backupFileHarness: {} }))
vi.mock('@/app/dev-harness/buddiesKeyChange', () => ({
  buddiesKeyChangeHarness: {},
}))
vi.mock('@/app/dev-harness/buddies', () => ({
  generateMockBuddies: vi.fn(),
  removeMockBuddies: vi.fn(),
}))
vi.mock('@/lib/locales', () => ({ default: { t: vi.fn() }, _i18n: {} }))
vi.mock('@/lib/rtl', () => ({
  isDevForceRtl: vi.fn(),
  setDevForceRtl: vi.fn(),
  syncLayoutDirection: vi.fn(),
}))
vi.mock('@/app/sync/iCloudSync', () => ({ iCloudSync: {} }))
vi.mock('@/app/dev-harness/badges', () => ({
  badgeHarnessState: vi.fn(),
  earnEveryBadge: vi.fn(),
  earnRandomBadges: vi.fn(),
  evaluateBadgesNow: vi.fn(),
  celebrateBadge: vi.fn(),
  offerBadge: vi.fn(),
  recentUserAction: vi.fn(),
  resetBadgeState: vi.fn(),
  showBadgeHistorySummary: vi.fn(),
  simulateBuddyBadge: vi.fn(),
  simulateBuddyReaction: vi.fn(),
}))
vi.mock('@/stores/badgeSession', () => ({ useBadgeSession: {} }))
vi.mock('@/stores/importSession', () => ({ useImportSession: {} }))
vi.mock('@/stores/takeover', () => ({
  takeoverSnapshot: vi.fn(),
  useTakeover: {},
}))
vi.mock('@/stores/splitSheet', () => ({ useSplitSheetPreferences: {} }))
vi.mock('@/stores/toasts', () => ({ toast: {}, useToasts: {} }))
vi.mock('@/lib/devRemount', () => ({ triggerDevRemount: vi.fn() }))
vi.mock('@/lib/userAction', () => ({ noteUserAction: vi.fn() }))
vi.mock('@/app/dev-harness/buddiesPush', () => ({
  devicePushToken: vi.fn(),
  prepareBuddiesPush: vi.fn(),
  prepareDevicePushToken: vi.fn(),
  preparedBuddiesPush: vi.fn(),
}))
vi.mock('@/lib/syncTransport/googleDrive/googleDriveAuth', () => ({
  setFakeGoogleDrive: vi.fn(),
}))

import { Alert, type AlertButton, type AlertOptions } from 'react-native'
import { openAlerts, trackAlerts } from '@/app/dev-harness/installDevHarness'

describe('trackAlerts', () => {
  beforeEach(() => {
    openAlerts.length = 0
    show.mockReset()
    Alert.alert = show
    trackAlerts()
  })

  afterEach(() => {
    openAlerts.length = 0
    Alert.alert = show
  })

  it('passes a synthetic OK button when buttons are omitted and clears openAlerts on press', () => {
    Alert.alert('Error', 'Something went wrong')

    expect(openAlerts).toEqual([
      { title: 'Error', buttons: ['OK'], cancel: undefined },
    ])
    expect(show).toHaveBeenCalledOnce()

    const forwardedButtons = show.mock.calls[0][2] as AlertButton[] | undefined
    expect(forwardedButtons).toHaveLength(1)
    expect(forwardedButtons?.[0].text).toBe('OK')

    forwardedButtons?.[0].onPress?.()
    expect(openAlerts).toEqual([])
  })

  it('passes a synthetic OK button when buttons is empty and clears openAlerts on press', () => {
    Alert.alert('Error', 'Empty buttons', [])

    expect(openAlerts).toEqual([
      { title: 'Error', buttons: ['OK'], cancel: undefined },
    ])

    const forwardedButtons = show.mock.calls[0][2] as AlertButton[]
    expect(forwardedButtons).toHaveLength(1)
    expect(forwardedButtons[0].text).toBe('OK')

    forwardedButtons[0].onPress?.()
    expect(openAlerts).toEqual([])
  })

  it('wraps custom button onPress and options.onDismiss to clear openAlerts', () => {
    const onDelete = vi.fn()
    const onDismiss = vi.fn()

    Alert.alert(
      'Delete?',
      'Sure?',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: onDelete },
      ],
      { cancelable: true, onDismiss }
    )

    expect(openAlerts).toEqual([
      { title: 'Delete?', buttons: ['Cancel', 'Delete'], cancel: 'Cancel' },
    ])

    const forwardedButtons = show.mock.calls[0][2] as AlertButton[]
    ;(forwardedButtons[1].onPress as ((value?: string) => void) | undefined)?.(
      'confirmed'
    )

    expect(onDelete).toHaveBeenCalledWith('confirmed')
    expect(openAlerts).toEqual([])

    Alert.alert('Dismissable', undefined, undefined, { onDismiss })
    expect(openAlerts).toHaveLength(1)

    const forwardedOptions = show.mock.calls[1][3] as AlertOptions
    forwardedOptions.onDismiss?.()

    expect(onDismiss).toHaveBeenCalledOnce()
    expect(openAlerts).toEqual([])
  })
})
