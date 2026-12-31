import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Stopwatch from '../../../modules/stopwatch-bridge'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import useMileage from '@/stores/mileage'
import useSharedCars from '@/stores/sharedCars'
import { useSharedCarsSession } from '@/stores/sharedCarsSession'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import { forgetDeviceInviteSecrets } from '@/lib/sharedSpaces/deviceInviteSecrets'
import { forgetDeviceSpaceKeys } from '@/lib/sharedSpaces/deviceKeyring'
import usePet from '@/stores/pet'
import useRoutine from '@/stores/routine'
import { PREFERENCE_DEFAULTS, usePreferences } from '@/stores/preferences'
import { useProfile, PROFILE_DEFAULTS } from '@/stores/profile'
import { clearMmkvStorage } from '@/stores/mmkv'
import { cancelPendingPersistedWrites } from '@/stores/persist'
import { useBadgeSession } from '@/stores/badgeSession'
import { useImportSession } from '@/stores/importSession'
import { useCalendarPublishing, useCalendarSync } from '@/stores/calendarSync'
import useCategories from '@/stores/categories'
import {
  runLdcCategoryMigration,
  runTagsToCategoriesMigration,
} from '@/stores/migrations/categories'
import { addPremadeFuels } from '@/app/sync/premadeFuels'
import { useAppLockSettings } from '@/stores/appLock'
import { useGeocodeRetry } from '@/stores/geocodeRetry'
import { useSidebarPreferences } from '@/stores/sidebar'
import { useLabsStore } from '@/lib/labs'
import { useRoomGraphics } from '@/features/pet/stores/roomGraphics'
import { useSplitSheetPreferences } from '@/stores/splitSheet'
import { useTimeCache } from '@/stores/timeCache'
import { useDevNotifications } from '@/app/notifications/devNotifications'
import { rebasePublishedPhotos } from '@/app/sync/photoBaseline'
import { forgetStoredSlots } from '@/lib/syncTransport/server/slotStore'
import { forgetStoredChanges } from '@/lib/syncTransport/server/changeStore'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { useMapFindSkips } from '@/features/map/stores/mapFindSkips'
import { clearLegacyLedger } from '@/features/scribe/legacy/notesImportLedger'
import { abortAllTurns, useScribeRuns } from '@/features/scribe/runtime/runs'
import { useScribeConversations } from '@/features/scribe/stores/conversations'
import { useScribeLedger } from '@/features/scribe/stores/ledger'
import { useScribeMemory } from '@/features/scribe/stores/memory'
import { useScribeConsent } from '@/features/scribe/stores/consent'
import { useScribeSuggestionsStore } from '@/features/scribe/stores/suggestions'
import { useScribeUsageStore } from '@/features/scribe/stores/usage'
import { useNotificationsTray } from '@/features/notifications/stores/notificationsTray'
import { useSignInNotices } from '@/app/account/signInNoticesStore'
import { useKeyChangePasskeyNotice } from '@/app/account/keyChange/passkeyNoticeStore'
import { usePetPriceDrop } from '@/features/pet/stores/petPriceDrop'
import { usePetSeen } from '@/features/pet/stores/petSeen'
import { useRoutineDayLog } from '@/features/routine/stores/routineDayLog'
import { usePetUnlockNews } from '@/features/pet/stores/petUnlockNews'
import { forgetFoundSecrets } from '@/features/pet/lib/secrets'
import { useStreakCelebration } from '@/features/profile/stores/streakCelebration'
import { useSavedPlaces } from '@/features/route-planning/stores/savedPlaces'
import { useSavedRoutes } from '@/features/route-planning/stores/savedRoutes'
import { useTerritories } from '@/features/territories/stores/territories'
import { useTerritoriesView } from '@/features/territories/stores/territoriesView'
import { useTerritoryVisits } from '@/features/territories/stores/territoryVisits'
import { clearVisitedHomeTabs } from '@/app/navigation/visitedHomeTabs'
import { forgetReloadRestore } from '@/lib/reloadRestore'

type ResettableStore = {
  getInitialState: () => unknown
  setState: (state: never, replace: true) => void
}

export const RESET_STORES: readonly ResettableStore[] = [
  useContacts,
  useConversations,
  useServiceReport,
  useMileage,
  usePet,
  useRoutine,
  useBuddies,

  useSharedCars,
  useSharedCarsSession,
  useSharedContactsStore,
  useCategories,
  useSavedPlaces,
  useSavedRoutes,
  useMapFindSkips,
  useTerritories,
  useTerritoriesView,
  useTerritoryVisits,
  useGeocodeRetry,
  useNotificationsTray,

  useSignInNotices,
  useKeyChangePasskeyNotice,
  usePetUnlockNews,
  usePetSeen,
  usePetPriceDrop,
  useRoutineDayLog,
  useDevNotifications,
  useStreakCelebration,
  useSplitSheetPreferences,
  useSidebarPreferences,
  useLabsStore,
  useRoomGraphics,
  useAppLockSettings,
  useTimeCache,

  useCalendarSync,
  useCalendarPublishing,

  useScribeConversations,
  useScribeLedger,
  useScribeMemory,
  useScribeConsent,
  useScribeSuggestionsStore,
  useScribeUsageStore,
  useScribeRuns,
  useImportSession,
]

export function resetLocalData() {
  cancelPendingPersistedWrites()
  clearMmkvStorage()
  void AsyncStorage.clear()
  const setPreferences = usePreferences.getState().set

  setPreferences({ iCloudSyncEnabled: false, iCloudSyncSetByUser: true })
  abortAllTurns()
  for (const store of RESET_STORES)
    store.setState(store.getInitialState() as never, true)

  setPreferences({ ...PREFERENCE_DEFAULTS, iCloudSyncSetByUser: true })

  runTagsToCategoriesMigration()
  runLdcCategoryMigration()
  addPremadeFuels()
  useBadgeSession.getState().reset()
  useProfile.getState().set({ ...PROFILE_DEFAULTS })
  clearLegacyLedger()
  forgetFoundSecrets()
  forgetStoredSlots()
  forgetStoredChanges()

  forgetDeviceSpaceKeys()

  forgetDeviceInviteSecrets()
  void Stopwatch.reset()
  forgetReloadRestore()
  clearVisitedHomeTabs()

  rebasePublishedPhotos()
}
