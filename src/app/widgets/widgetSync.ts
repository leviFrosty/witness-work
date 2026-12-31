import { recurringInvitations } from '@/features/buddies/lib/recurringInvites'
import type { Visit } from '@/types/visit'
import { perf } from '@/lib/perf'
import { AppState, Platform } from 'react-native'
import { whenIdle } from '@/lib/whenIdle'
import * as BackgroundTask from 'expo-background-task'
import * as TaskManager from 'expo-task-manager'
import debounce from 'lodash/debounce'
import { getLocales } from 'expo-localization'
import * as WidgetBridge from '../../../modules/widget-bridge'
import { useServiceReport } from '@/stores/serviceReport'
import { usePreferences } from '@/stores/preferences'
import { useContacts } from '@/stores/contactsStore'
import { useConversations } from '@/stores/conversationStore'
import { useSupporter } from '@/features/supporter/stores/supporter'
import {
  DEFAULT_LOCALE,
  formatLocaleForMoment,
  handleLangFallback,
} from '@/lib/locales'
import { applyFormatRegion, resolveStartOfWeek } from '@/lib/dates'
import { nativeLocale } from '@/lib/nativeLocale'
import { buildWidgetSnapshot } from '@/app/widgets/snapshot'
import { flushWatchSnapshot } from '@/app/watch/watchSync'
import { logger } from '@/lib/logger'
import {
  addCalendarMonths,
  calendarMonthOf,
  roleForMonth,
} from '@/lib/roleHistory'
import { iCloudSync } from '@/app/sync/iCloudSync'
import { isStorageLocked, mmkvStorage } from '@/stores/mmkv'
import { addForegroundListener } from '@/lib/appLifecycle'
import { contentHash } from '@/lib/contentHash'
import { captureExceptionThrottled } from '@/lib/throttledErrorReport'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { currentBuddyDayMarkers } from '@/features/buddies/lib/currentBuddyDayMarkers'
import type { BuddyDayMarker } from '@/features/buddies/lib/calendarMarkers'
import { requireOptionalNativeModule } from 'expo'
import { useLabsStore } from '@/lib/labs'
import { useRoomGraphics } from '@/features/pet/stores/roomGraphics'
import { readRegionalForecast } from '@/features/pet/lib/regionalWeather'
import { useRegionalWeatherAvailable } from '@/stores/regionalWeather'
import type { SnapshotRoom } from '@/app/widgets/petWidgetLight'
import { usePet } from '@/stores/pet'
import { useAppLockSettings } from '@/stores/appLock'
import type * as PixelImageModule from '@/features/pet/render/pixelImage'
import { planPetWidgetSnapshot } from '@/app/widgets/petWidgetInput'
import { renderPetWidget } from '@/app/widgets/petWidget'
import { createPetWidgetWriter } from '@/app/widgets/petWidgetWriter'

export const WIDGET_REFRESH_TASK = 'com.leviwilkerson.jwtime.widget.refresh'

let installed = false

const BUDDIES_ENABLED_KEY = 'widgetBuddiesEnabled'

const SNAPSHOT_HASH_KEY = 'widgetSnapshotHash'

const WIDGET_PREFERENCES = [
  'customAccentColor',
  'locale',
  'formatRegion',
  'startOfWeek',
  'timeFormat',
  'dateOrder',
  'role',
  'roleHistory',
  'logsHours',
  'publisherHours',
  'monthlyGoalOverrides',
  'overrideCreditLimit',
  'customCreditLimitHours',
  'timeDisplayFormat',
  'defaultNavigationMapProvider',
  'stalenessBreakpoints',
  'widgetContactSort',
  'widgetContactAction',
  'widgetAppointmentWindow',
  'developerTools',
  'dataProtectionMode',
] as const satisfies (keyof ReturnType<typeof usePreferences.getState>)[]

export function setWidgetBuddiesEnabled(enabled: boolean): void {
  if (mmkvStorage.getBoolean(BUDDIES_ENABLED_KEY) === enabled) return
  mmkvStorage.set(BUDDIES_ENABLED_KEY, enabled)
  debouncedPush()
}

function buddyMarkers(visits: Visit[]): Record<string, BuddyDayMarker> {
  if (!mmkvStorage.getBoolean(BUDDIES_ENABLED_KEY)) return {}
  try {
    const { dayPlans, recurringPlans } = useServiceReport.getState()
    return currentBuddyDayMarkers({
      ...useBuddies.getState(),
      visits,
      dayPlans: [
        ...dayPlans,
        ...recurringInvitations(recurringPlans, Date.now()),
      ],
    })
  } catch (e) {
    logger.warn('[widgetSync] buddy markers unavailable', e)
    return {}
  }
}

const petWriter = createPetWidgetWriter({
  storage: mmkvStorage,
  bridge: WidgetBridge,
  isBackground: () => AppState.currentState === 'background',
  render: (plan) => {
    const {
      bufferToPngBase64,
    }: typeof PixelImageModule = require('@/features/pet/render/pixelImage')
    const light =
      plan.entries[0]?.graphics && AppState.currentState !== 'background'
        ? requireOptionalNativeModule<{ snapshot?: SnapshotRoom }>('PixelLight')
        : null
    return renderPetWidget(
      plan,
      bufferToPngBase64,
      undefined,
      light?.snapshot?.bind(light)
    )
  },
  onError: (message, error) => {
    logger.error(`[widgetSync] ${message}`, error)
    captureExceptionThrottled('widgetSync:pet', error)
  },
})

let pushQueue: Promise<void> = Promise.resolve()

function pushSnapshot(reason: string): Promise<void> {
  pushQueue = pushQueue.then(() => pushSnapshotNow(reason))
  return pushQueue
}

async function pushSnapshotNow(reason: string): Promise<void> {
  perf.count('widget:push')
  if (!WidgetBridge.isAvailable()) return

  try {
    const sr = useServiceReport.getState()
    const prefs = usePreferences.getState()
    const contactsState = useContacts.getState()
    const conversationsState = useConversations.getState()
    const { isSupporter } = useSupporter.getState()

    const defaultPhoneRegionCode = getLocales()[0]?.regionCode ?? ''

    const accentColor = isSupporter ? (prefs.customAccentColor ?? null) : null

    const { locale: language } = handleLangFallback(
      prefs.locale ?? getLocales()[0].languageTag.toLowerCase()
    )
    applyFormatRegion({
      language: formatLocaleForMoment(language),
      region: prefs.formatRegion,
      startOfWeekOverride: prefs.startOfWeek,
      timeFormatOverride: prefs.timeFormat,
      dateOrderOverride: prefs.dateOrder,
    })

    const pet = await petWriter.prepare(() =>
      planPetWidgetSnapshot(new Date(), {
        deviceRegion: defaultPhoneRegionCode || null,
      })
    )

    const hideHouseholderData =
      prefs.dataProtectionMode === true || useAppLockSettings.getState().enabled

    const snapshot = buildWidgetSnapshot({
      serviceReports: sr.serviceReports,

      publisher: roleForMonth(prefs.roleHistory, prefs.role, calendarMonthOf()),
      nextMonthPublisher: roleForMonth(
        prefs.roleHistory,
        prefs.role,
        addCalendarMonths(calendarMonthOf(), 1)
      ),
      logsHours: prefs.logsHours,
      publisherHours: prefs.publisherHours,
      monthlyGoalOverrides: prefs.monthlyGoalOverrides,
      overrideCreditLimit: prefs.overrideCreditLimit,
      customCreditLimitHours: prefs.customCreditLimitHours,
      timeDisplayFormat: prefs.timeDisplayFormat,
      dayPlans: sr.dayPlans,
      recurringPlans: sr.recurringPlans,
      contacts: hideHouseholderData ? [] : contactsState.contacts,
      conversations: hideHouseholderData
        ? []
        : conversationsState.conversations,
      defaultNavigationMapProvider: prefs.defaultNavigationMapProvider,
      defaultPhoneRegionCode,
      stalenessBreakpoints: prefs.stalenessBreakpoints,
      widgetContactSort: prefs.widgetContactSort,
      widgetContactAction: prefs.widgetContactAction,
      widgetAppointmentWindow: prefs.widgetAppointmentWindow,
      startOfWeek: resolveStartOfWeek({
        override: prefs.startOfWeek,
        region: prefs.formatRegion,
      }),
      buddyMarkers: buddyMarkers(
        hideHouseholderData ? [] : conversationsState.conversations
      ),
      locale: prefs.locale ?? DEFAULT_LOCALE,
      nativeLocale: nativeLocale(language),
      accentColor,
      pet: pet.snapshot,
    })

    const { updatedAt: _updatedAt, ...content } = snapshot
    const hash = contentHash(JSON.stringify(content))
    if (hash === mmkvStorage.getString(SNAPSHOT_HASH_KEY)) {
      petWriter.unchanged(pet)
      perf.count('widget:skip')
      return
    }
    await WidgetBridge.writeSnapshot(JSON.stringify(snapshot))
    try {
      mmkvStorage.set(SNAPSHOT_HASH_KEY, hash)
    } catch (e) {
      captureExceptionThrottled('widgetSync:hash', e)
    }
    perf.count('widget:reload')
    await WidgetBridge.reloadAllTimelines()
    await petWriter.written(pet)
  } catch (e) {
    logger.error(`[widgetSync] failed to push snapshot (${reason})`, e)
    captureExceptionThrottled('widgetSync', e, { widgetSync: reason })
  }
}

let cancelIdlePush: (() => void) | undefined
let pendingIdlePush = false

const cancelScheduledPush = () => {
  debouncedPush.cancel()
  cancelIdlePush?.()
  cancelIdlePush = undefined
  pendingIdlePush = false
}

const debouncedPush = debounce(
  () => {
    cancelIdlePush?.()
    pendingIdlePush = true
    cancelIdlePush = whenIdle(
      () => {
        cancelIdlePush = undefined
        pendingIdlePush = false
        void pushSnapshot('store-change')
      },
      { timeout: 2000 }
    )
  },
  500,
  {
    leading: false,
    trailing: true,
  }
)

export function flushWidgetSnapshot(reason = 'manual'): Promise<void> {
  cancelScheduledPush()
  return pushSnapshot(reason)
}

if (Platform.OS === 'ios' && !TaskManager.isTaskDefined(WIDGET_REFRESH_TASK)) {
  TaskManager.defineTask(WIDGET_REFRESH_TASK, async () => {
    if (isStorageLocked()) return BackgroundTask.BackgroundTaskResult.Success

    try {
      await iCloudSync.pullAndMerge('background-fetch')
      await iCloudSync.push('background-fetch', { ifChanged: true })
    } catch (e) {
      logger.error('[widgetSync] iCloud sync in background task failed', e)
    } finally {
      cancelScheduledPush()
      await pushSnapshot('background-fetch')

      flushWatchSnapshot('background-fetch')
    }
    return BackgroundTask.BackgroundTaskResult.Success
  })
}

export function installWidgetSync(): () => void {
  if (Platform.OS !== 'ios') return () => {}
  if (installed) return () => {}
  installed = true

  const unsubServiceReport = useServiceReport.subscribe((state, previous) => {
    if (
      state.serviceReports !== previous.serviceReports ||
      state.dayPlans !== previous.dayPlans ||
      state.recurringPlans !== previous.recurringPlans
    )
      debouncedPush()
  })
  const unsubPreferences = usePreferences.subscribe((state, previous) => {
    if (WIDGET_PREFERENCES.some((key) => state[key] !== previous[key]))
      debouncedPush()
  })
  const unsubContacts = useContacts.subscribe((state, previous) => {
    if (state.contacts !== previous.contacts) debouncedPush()
  })
  const unsubConversations = useConversations.subscribe((state, previous) => {
    if (state.conversations !== previous.conversations) debouncedPush()
  })

  const unsubSupporter = useSupporter.subscribe((state, previous) => {
    if (state.isSupporter !== previous.isSupporter) debouncedPush()
  })

  const unsubPet = usePet.subscribe((state, previous) => {
    if (state.pet !== previous.pet || state.room !== previous.room)
      debouncedPush()
  })
  const refreshRoom = () => {
    if (usePet.getState().pet) debouncedPush()
  }
  const unsubGraphics = useRoomGraphics.subscribe(refreshRoom)
  const unsubWeather = readRegionalForecast.subscribe(refreshRoom)
  const unsubAvailability = useRegionalWeatherAvailable.subscribe(refreshRoom)
  const unsubLabs = useLabsStore.subscribe((state, previous) => {
    if (state.choices.pixelLight !== previous.choices.pixelLight) refreshRoom()
  })
  const unsubAppLock = useAppLockSettings.subscribe((state, previous) => {
    if (state.enabled !== previous.enabled) debouncedPush()
  })
  const unsubBuddies = useBuddies.subscribe((state, previous) => {
    if (
      state.buddies !== previous.buddies ||
      state.sharing.showOnCalendar !== previous.sharing.showOnCalendar ||
      state.cards !== previous.cards ||
      state.shareReplies !== previous.shareReplies ||
      state.unsentShares !== previous.unsentShares ||
      state.incomingShares !== previous.incomingShares ||
      state.registeredInboxId !== previous.registeredInboxId
    )
      debouncedPush()
  })

  const foregroundSub = addForegroundListener(() => pushSnapshot('foreground'))
  const appStateSub = AppState.addEventListener('change', (state) => {
    if (state !== 'active') {
      debouncedPush.flush()
      if (pendingIdlePush) {
        cancelScheduledPush()
        void pushSnapshot('background')
      }
    }
  })

  pushSnapshot('cold-start')

  BackgroundTask.registerTaskAsync(WIDGET_REFRESH_TASK, {
    minimumInterval: 60,
  }).catch((e) => {
    logger.error('[widgetSync] failed to register background task', e)
  })

  return () => {
    unsubServiceReport()
    unsubPreferences()
    unsubContacts()
    unsubConversations()
    unsubSupporter()
    unsubBuddies()
    unsubPet()
    unsubGraphics()
    unsubWeather()
    unsubAvailability()
    unsubLabs()
    unsubAppLock()
    cancelScheduledPush()
    foregroundSub.remove()
    appStateSub.remove()
    BackgroundTask.unregisterTaskAsync(WIDGET_REFRESH_TASK).catch(() => {})
    installed = false
  }
}
