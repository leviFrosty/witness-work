import { Platform } from 'react-native'
import * as BuddiesKeychain from '../../../../modules/buddies-keychain'
import { calendarSyncSupported } from '../../../../modules/calendar-bridge'
import * as Speech from '../../../../modules/speech-transcription'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import usePublisher from '@/hooks/usePublisher'
import { useScribeOffered } from '@/hooks/useScribeEnabled'
import { hasCapability } from '@/lib/platformCapabilities'
import { availableLabs } from '@/features/settings/lib/availableLabs'
import { usePreferences } from '@/stores/preferences'
import usePet from '@/stores/pet'
import { useRoomLighting } from '@/features/pet/hooks/useRoomLighting'
import useDeviceSyncAvailable from '@/features/settings/hooks/useDeviceSyncAvailable'
import useWebAccountShown from '@/features/settings/hooks/useWebAccountShown'
import {
  filterAvailableSettingsSearchItems,
  type SettingsSearchAvailability,
} from '@/features/settings/lib/settingsSearch'

export default function useAvailableSettingsSearchItems() {
  const deviceSync = useDeviceSyncAvailable()
  const webAccountShown = useWebAccountShown()
  const scribeOffered = useScribeOffered()
  const scribeOn = usePreferences((s) => s.scribeAiEnabled)
  const logsHours = usePreferences((s) => s.logsHours)
  const mileage = usePreferences((s) => s.mileageTrackingEnabled === true)
  const pet = usePet((s) => s.pet !== null)
  const petLighting = useRoomLighting()
  const rewardAnimations = usePreferences((s) => s.rewardAnimations)
  const routineOn = usePreferences((s) => s.routineEnabled === true)
  const buddies = useBuddiesEnabled()
  const dataProtection = usePreferences((s) => s.dataProtectionMode)
  const {
    entryMode,
    canAdjustCreditLimit,
    creditCapMinutes,
    showsTimeEntry,
    monthlyGoalHours,
  } = usePublisher('standing')
  const isCheckboxMode = entryMode === 'checkbox'

  const availability: SettingsSearchAvailability = {
    ios: Platform.OS === 'ios',
    account: BuddiesKeychain.isReplaceAvailable() || webAccountShown,
    accountBackup:
      Platform.OS !== 'web' && BuddiesKeychain.isReplaceAvailable(),
    deviceSync,
    calendarSync: hasCapability('calendarBridge') && calendarSyncSupported,
    pet,
    petLighting,
    rewardAnimations,
    scribeOffered,
    scribeOn,
    labs: availableLabs().length > 0,
    logHoursChoice: isCheckboxMode,
    logHoursGoal: isCheckboxMode && logsHours,
    annualGoal: !isCheckboxMode || (showsTimeEntry && monthlyGoalHours > 0),
    creditLimit: canAdjustCreditLimit,
    creditCapped: canAdjustCreditLimit && creditCapMinutes !== null,
    timeRollover: showsTimeEntry,
    mileage,
    routineOn,
    buddies,
    dataProtection,
    addressLookup: !dataProtection,
    deviceNotifications: hasCapability('deviceNotifications'),
    haptics: hasCapability('haptics'),
    speech: Speech.isSupported(),
    appLock: hasCapability('appLock'),
  }

  return filterAvailableSettingsSearchItems(availability)
}
