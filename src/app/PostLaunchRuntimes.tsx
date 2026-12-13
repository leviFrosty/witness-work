import { useAfterLaunch } from '@/app/launch/useAfterLaunch'
import { useAccountBackup } from '@/app/account/useAccountBackup'
import BadgesRuntime from '@/app/badges/BadgesRuntime'
import BuddiesRuntime from '@/app/buddies/BuddiesRuntime'
import { useCalendarSync } from '@/app/calendar/useCalendarSync'
import { useGeocodeRetries } from '@/app/contacts/geocodeRetry'
import DeepLinkListeners from '@/app/deep-links/DeepLinkListeners'
import { useNoteImageCleanup } from '@/app/notes/useNoteImageCleanup'
import { useReconciledReminders } from '@/app/notifications/useReconciledReminders'
import SharedCarsRuntime from '@/app/sharedCars/SharedCarsRuntime'
import SharedContactsRuntime from '@/app/sharedContacts/SharedContactsRuntime'
import CloudSyncDefault from '@/app/sync/components/CloudSyncDefault'
import { useICloudSync } from '@/app/sync/useICloudSync'
import { useLocalAvatarCleanup } from '@/app/sync/useLocalAvatarCleanup'
import TerritoriesRuntime from '@/app/territories/TerritoriesRuntime'
import TerritoryVisitTally from '@/app/territories/TerritoryVisitTally'
import { useDeletedContactRetention } from '@/app/useDeletedContactRetention'
import { useTemporaryCopyCleanup } from '@/app/useTemporaryCopyCleanup'
import { useTimeEntryCreditNormalization } from '@/app/useTimeEntryCreditNormalization'
import { useWatchSync } from '@/app/watch/useWatchSync'
import { useWidgetSync } from '@/app/widgets/useWidgetSync'
import { ScribeRoot } from '@/features/scribe/runtime/ScribeRoot'
import SupporterStoreSync from '@/features/supporter/components/SupporterStoreSync'
import { FeatureFlagsRuntime } from '@/lib/featureFlags'
import { useSessionReplay } from '@/lib/sessionReplay/useSessionReplay'

function LaunchWork() {
  const afterFirstScreen = useAfterLaunch('firstScreen')
  const afterReminderDelay = useAfterLaunch(2_000)

  useICloudSync(afterFirstScreen)

  useWidgetSync(useAfterLaunch('idle'))
  useWatchSync(useAfterLaunch('idle'))
  useCalendarSync(useAfterLaunch('idle'))
  useReconciledReminders(afterReminderDelay)
  useLocalAvatarCleanup(useAfterLaunch('idle'))
  useNoteImageCleanup(useAfterLaunch('idle'))
  useTemporaryCopyCleanup(useAfterLaunch('idle'))
  useDeletedContactRetention(useAfterLaunch('idle'))
  useGeocodeRetries(useAfterLaunch('idle'))
  useTimeEntryCreditNormalization(useAfterLaunch('idle'))
  useAccountBackup(useAfterLaunch('idle'))
  useSessionReplay(useAfterLaunch('idle'))
  return null
}

export default function PostLaunchRuntimes() {
  return (
    <>
      <LaunchWork />
      <FeatureFlagsRuntime />
      <ScribeRoot />
      <SupporterStoreSync />
      <CloudSyncDefault />
      <DeepLinkListeners />
      <BuddiesRuntime />
      <SharedCarsRuntime />
      <SharedContactsRuntime />
      <TerritoriesRuntime />
      <TerritoryVisitTally />
      <BadgesRuntime />
    </>
  )
}
