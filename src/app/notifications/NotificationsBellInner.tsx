import { useSyncResolutionNotification } from '@/app/sync/useSyncResolutionNotification'
import { useSyncResetNotification } from '@/app/sync/useSyncResetNotification'
import { useCloudSyncTrayOffer } from '@/app/sync/useCloudSyncTrayOffer'
import {
  recheckPasskeyOffer,
  usePasskeyPromptNotification,
} from '@/app/account/usePasskeyPromptNotification'
import { recheckKeyChangePasskeyNotice } from '@/app/account/keyChange/passkeyNoticeRuntime'
import { useKeyChangePasskeyNotification } from '@/app/account/keyChange/useKeyChangePasskeyNotification'
import { useSignInNoticeNotifications } from '@/app/account/useSignInNoticeNotifications'
import useCalendarSyncNotification from '@/app/calendar/useCalendarSyncNotification'
import useCalendarSyncPausedNotification from '@/app/calendar/useCalendarSyncPausedNotification'
import type { NotificationItem } from '@/types/notifications'
import useAnnouncementNotification from '@/app/notifications/useAnnouncementNotification'
import useDevNotificationItems from '@/app/notifications/devNotifications'
import useReminderNotifications from '@/app/notifications/useReminderNotifications'
import useDataProtectionRetentionNotification from '@/app/data-protection/useDataProtectionRetentionNotification'
import useSharedCarNotifications from '@/app/sharedCars/useSharedCarNotifications'
import useSharedContactNotifications from '@/app/sharedContacts/useSharedContactNotifications'
import useTerritoryNotifications from '@/app/territories/useTerritoryNotifications'
import useBadgeNotifications from '@/features/badges/hooks/useBadgeNotifications'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import useBuddyNotifications, {
  syncBuddyNotifications,
  useBuddyTraySyncStatus,
} from '@/features/buddies/hooks/useBuddyNotifications'
import NotificationsTray from '@/features/notifications/components/NotificationsTray'
import usePetPriceDropNotification from '@/features/pet/hooks/usePetPriceDropNotification'
import usePetUnlockNotifications from '@/features/pet/hooks/usePetUnlockNotifications'
import useTerritoryInsightsNotification from '@/features/territories/hooks/useTerritoryInsightsNotification'
import useNow from '@/hooks/useNow'
import useAuxiliaryMonthNotification from '@/features/service-reports/hooks/useAuxiliaryMonthNotification'
import useHoursLoggingNotification from '@/features/service-reports/hooks/useHoursLoggingNotification'
import usePreviousReportNotification from '@/features/service-reports/hooks/usePreviousReportNotification'
import useRolloverNotification from '@/features/service-reports/hooks/useRolloverNotification'
import useBackupNotification from '@/features/settings/hooks/useBackupNotification'
import useSupporterNotifications from '@/features/supporter/hooks/useSupporterNotifications'
import useWhatsNewNotification from '@/features/updates/hooks/useWhatsNewNotification'
import usePendingUpdateNotification from '@/features/updates/hooks/usePendingUpdateNotification'
import useUpdateRevealNotification from '@/features/updates/hooks/useUpdateRevealNotification'
import useAutoRescheduledFollowUpNotifications from '@/features/visits/hooks/useAutoRescheduledFollowUpNotifications'
import useMissedFollowUpNotifications from '@/features/visits/hooks/useMissedFollowUpNotifications'

export default function NotificationsBell() {
  const { now, refresh } = useNow()
  const buddiesEnabled = useBuddiesEnabled()
  const buddiesSync = useBuddyTraySyncStatus()
  const items: (NotificationItem | null)[] = [
    useAnnouncementNotification(),

    useRolloverNotification(),
    usePreviousReportNotification(now),
    useAuxiliaryMonthNotification(now),
    useHoursLoggingNotification(),
    useBackupNotification(now),
    useSyncResolutionNotification(),
    useSyncResetNotification(),
    useCloudSyncTrayOffer(),
    useKeyChangePasskeyNotification(),
    usePasskeyPromptNotification(now),
    ...useSignInNoticeNotifications(),
    useCalendarSyncPausedNotification(now),
    useDataProtectionRetentionNotification(now),
    ...useReminderNotifications(now),
    ...useAutoRescheduledFollowUpNotifications(now),
    ...useMissedFollowUpNotifications(now),
    ...useBadgeNotifications(now),
    ...usePetUnlockNotifications(),
    usePetPriceDropNotification(),
    ...useBuddyNotifications(),
    ...useSharedCarNotifications(),
    ...useSharedContactNotifications(),
    ...useTerritoryNotifications(),
    useTerritoryInsightsNotification(),
    usePendingUpdateNotification(),
    useWhatsNewNotification(),
    useCalendarSyncNotification(),
    useUpdateRevealNotification(),
    ...useSupporterNotifications(now),
    ...useDevNotificationItems(now),
  ]

  return (
    <NotificationsTray
      items={items.filter((item) => item !== null)}
      now={now}
      onOpen={() => {
        refresh()
        recheckPasskeyOffer()
        recheckKeyChangePasskeyNotice()
        if (buddiesEnabled) void syncBuddyNotifications()
      }}
      syncState={buddiesSync.state}
      onRetrySync={buddiesSync.retry}
    />
  )
}
