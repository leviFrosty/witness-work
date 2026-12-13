import { useEffect } from 'react'
import { installKeyChange } from '@/app/account/keyChange'
import { useAccountBackup } from '@/app/account/useAccountBackup'
import BadgesRuntime from '@/app/badges/BadgesRuntime'
import BuddiesRuntime from '@/app/buddies/BuddiesRuntime'
import { useGeocodeRetries } from '@/app/contacts/geocodeRetry'
import DeepLinkListeners from '@/app/deep-links/DeepLinkListeners'
import { useAfterLaunch } from '@/app/launch/useAfterLaunch'
import { useNoteImageCleanup } from '@/app/notes/useNoteImageCleanup'
import SharedCarsRuntime from '@/app/sharedCars/SharedCarsRuntime'
import SharedContactsRuntime from '@/app/sharedContacts/SharedContactsRuntime'
import { registerCloudSync } from '@/app/sync/cloudSync'
import CloudSyncDefault from '@/app/sync/components/CloudSyncDefault'
import { useICloudSync } from '@/app/sync/useICloudSync'
import { useLocalAvatarCleanup } from '@/app/sync/useLocalAvatarCleanup'
import TerritoriesRuntime from '@/app/territories/TerritoriesRuntime'
import TerritoryVisitTally from '@/app/territories/TerritoryVisitTally'
import { useDeletedContactRetention } from '@/app/useDeletedContactRetention'
import { useTemporaryCopyCleanup } from '@/app/useTemporaryCopyCleanup'
import { useTimeEntryCreditNormalization } from '@/app/useTimeEntryCreditNormalization'
import { ScribeRoot } from '@/features/scribe/runtime/ScribeRoot'
import SupporterStoreSync from '@/features/supporter/components/SupporterStoreSync'
import { registerRewardProbe, registerRewardSample } from '@/lib/actionRewards'
import { FeatureFlagsRuntime } from '@/lib/featureFlags'
import { webRuntime } from '@/lib/serverAccount/webRuntime'
import { useSessionReplay } from '@/lib/sessionReplay/useSessionReplay'

let webBootWired = false

function wireWebPostLaunchServices() {
  if (webBootWired) return
  webBootWired = true

  installKeyChange()

  if (webRuntime) {
    if (webRuntime.accountKey.current()) {
      registerCloudSync()
    } else {
      const stop = webRuntime.accountKey.subscribe((key) => {
        if (!key) return
        stop()
        registerCloudSync()
      })
    }
  }
}

function WebLaunchWork() {
  const afterFirstScreen = useAfterLaunch('firstScreen')
  const afterIdle = useAfterLaunch('idle')

  useICloudSync(afterFirstScreen)
  useLocalAvatarCleanup(afterIdle)
  useNoteImageCleanup(afterIdle)
  useTemporaryCopyCleanup(afterIdle)
  useDeletedContactRetention(afterIdle)
  useGeocodeRetries(afterIdle)
  useTimeEntryCreditNormalization(afterIdle)
  useAccountBackup(afterIdle)
  useSessionReplay(afterIdle)

  useEffect(() => {
    wireWebPostLaunchServices()
  }, [])

  useEffect(() => {
    let active = true
    let cleanups: Array<() => void> = []
    void import('@/features/pet/components/PetRewardChip')
      .then(({ petRewardProbe, playPetRewardSample }) => {
        if (!active) return
        cleanups = [
          registerRewardProbe(petRewardProbe),
          registerRewardSample(playPetRewardSample),
        ]
      })
      .catch(() => undefined)
    return () => {
      active = false
      for (const cleanup of cleanups) cleanup()
    }
  }, [])

  return null
}

wireWebPostLaunchServices()

export default function PostLaunchRuntimesInner() {
  return (
    <>
      <WebLaunchWork />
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
