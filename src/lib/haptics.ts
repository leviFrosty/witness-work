import * as ExpoHaptics from 'expo-haptics'
import { isHapticFeatureEnabled, type HapticFeature } from '@/lib/audioHaptics'
import { hasCapability } from '@/lib/platformCapabilities'
import { usePreferences } from '@/stores/preferences'

export const isHapticsEnabled = () => usePreferences.getState().hapticsEnabled

const whenEnabled =
  (feature: HapticFeature, play: () => Promise<void>) => () =>
    hasCapability('haptics') &&
    isHapticFeatureEnabled(usePreferences.getState(), feature)
      ? play()
      : Promise.resolve()

export type HapticsPlayer = {
  light: () => Promise<void>
  medium: () => Promise<void>
  heavy: () => Promise<void>
  soft: () => Promise<void>
  rigid: () => Promise<void>
  selection: () => Promise<void>
  success: () => Promise<void>
  error: () => Promise<void>
  androidLongPress: () => Promise<void>
}

const createPlayer = (feature: HapticFeature): HapticsPlayer => ({
  light: whenEnabled(feature, () =>
    ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Light)
  ),
  medium: whenEnabled(feature, () =>
    ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Medium)
  ),
  heavy: whenEnabled(feature, () =>
    ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Heavy)
  ),
  soft: whenEnabled(feature, () =>
    ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Soft)
  ),
  rigid: whenEnabled(feature, () =>
    ExpoHaptics.impactAsync(ExpoHaptics.ImpactFeedbackStyle.Rigid)
  ),
  selection: whenEnabled(feature, () => ExpoHaptics.selectionAsync()),
  success: whenEnabled(feature, () =>
    ExpoHaptics.notificationAsync(ExpoHaptics.NotificationFeedbackType.Success)
  ),
  error: whenEnabled(feature, () =>
    ExpoHaptics.notificationAsync(ExpoHaptics.NotificationFeedbackType.Error)
  ),
  androidLongPress: whenEnabled(feature, () =>
    ExpoHaptics.performAndroidHapticsAsync(
      ExpoHaptics.AndroidHaptics.Long_Press
    )
  ),
})

const players: Record<HapticFeature, HapticsPlayer> = {
  controls: createPlayer('controls'),
  celebrations: createPlayer('celebrations'),
  rewards: createPlayer('rewards'),
  scribe: createPlayer('scribe'),
}

const Haptics = {
  ...players.controls,
  for: (feature: HapticFeature): HapticsPlayer => players[feature],
  preview: (feature: HapticFeature): Promise<void> => {
    switch (feature) {
      case 'controls':
        return players.controls.medium()
      case 'celebrations':
        return players.celebrations.success()
      case 'rewards':
        return players.rewards.heavy()
      case 'scribe':
        return players.scribe.rigid()
    }
  },
}

export default Haptics
