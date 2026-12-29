import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { startUpdateChecks } from '@/features/updates/lib/updates'
import { isLayoutDirectionReloadDue } from '@/app/launch/layoutDirection'
import { isReminderSoundEnabled } from '@/lib/audio'
import { foregroundPresentation } from '@/app/notifications/foregroundPresentation'
import { registerAndroidSyncTransport } from '@/lib/syncTransport'
import { googleDriveTransport } from '@/lib/syncTransport/googleDrive/googleDriveTransport'
import { registerCloudSync } from '@/app/sync/cloudSync'
import { registerPlatformSealing } from '@/app/sync/platformSealing'
import { installKeyChange } from '@/app/account/keyChange'
import { promptUnlockAtLaunch } from '@/app/app-lock/unlock'
import { initializeCommonApp } from '@/app/initializeAppCommon'
import { registerRewardProbe, registerRewardSample } from '@/lib/actionRewards'
import {
  petRewardProbe,
  playPetRewardSample,
} from '@/features/pet/components/PetRewardChip'
import * as BuddiesKeychain from '../../modules/buddies-keychain'
import { advanceSkiaViewIdsForSession } from '@/lib/skiaReload'

export function initializeApp() {
  advanceSkiaViewIdsForSession()
  initializeCommonApp(() => {
    promptUnlockAtLaunch()

    installKeyChange()

    if (Platform.OS === 'android')
      registerAndroidSyncTransport(googleDriveTransport)
    registerPlatformSealing()

    if (BuddiesKeychain.isAvailable()) registerCloudSync()

    registerRewardProbe(petRewardProbe)
    registerRewardSample(playPetRewardSample)

    Notifications.setNotificationHandler({
      handleNotification: async (notification) =>
        foregroundPresentation(notification, {
          audioEnabled: isReminderSoundEnabled(),
        }),
    })

    if (!isLayoutDirectionReloadDue()) startUpdateChecks()
  })
}
