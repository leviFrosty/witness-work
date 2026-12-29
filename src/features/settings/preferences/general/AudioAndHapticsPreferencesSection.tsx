import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import {
  ChevronDown as ChevronDownIcon,
  ChevronUp as ChevronUpIcon,
  Vibrate as VibrateIcon,
  Volume2 as Volume2Icon,
} from 'lucide-react-native'
import * as Speech from '../../../../../modules/speech-transcription'
import i18n, { type TranslationKey } from '@/lib/locales'
import { hasCapability } from '@/lib/platformCapabilities'
import {
  clampVolume,
  normalizeHapticFeatures,
  normalizeSoundVolumes,
  volumePercent,
  type HapticFeature,
  type VolumeSoundFeature,
} from '@/lib/audioHaptics'
import {
  playRewardSound,
  prepareRewardSounds,
  prepareSound,
  previewMasterSound,
  previewScribeCue,
  previewSound,
} from '@/lib/audio'
import Haptics from '@/lib/haptics'
import useTheme from '@/contexts/theme'
import Text from '@/components/ui/MyText'
import LucideIcon from '@/components/ui/LucideIcon'
import Section from '@/components/ui/inputs/Section'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import InputRowSlider from '@/components/ui/inputs/InputRowSlider'
import { usePreferences } from '@/stores/preferences'
import usePet from '@/stores/pet'
import { useScribeEnabled } from '@/hooks/useScribeEnabled'
import SettingsSearchTarget from '@/features/settings/components/search/SettingsSearchTarget'
import useSettingsSearchTarget from '@/features/settings/stores/settingsSearchTarget'
import type { SettingsSearchItemId } from '@/features/settings/lib/settingsSearch'

const SOUND_FEATURE_SEARCH_TARGETS: ReadonlySet<string> =
  new Set<SettingsSearchItemId>([
    'soundVolumeRewards',
    'soundVolumeCelebrations',
    'soundVolumeScribe',
    'reminderSounds',
  ])

const HAPTIC_FEATURE_SEARCH_TARGETS: ReadonlySet<string> =
  new Set<SettingsSearchItemId>([
    'hapticControls',
    'hapticCelebrations',
    'hapticRewards',
    'hapticScribe',
  ])

const formatVolume = (value: number) => {
  const percent = volumePercent(value, 1)
  return percent <= 0
    ? i18n.t('audio_volumeOff')
    : i18n.t('audio_volumePercent', { percent })
}

const DisclosureTrailing = ({
  open,
  customized,
}: {
  open: boolean
  customized: boolean
}) => {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {customized && !open && (
        <Text
          style={{
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
          }}
        >
          {i18n.t('custom')}
        </Text>
      )}
      <LucideIcon
        icon={open ? ChevronUpIcon : ChevronDownIcon}
        size={18}
        color={theme.colors.textAlt}
      />
    </View>
  )
}

const AudioAndHapticsPreferencesSection = () => {
  const audioEnabled = usePreferences((s) => s.audioEnabled)
  const rawAudioVolume = usePreferences((s) => s.audioVolume)
  const rawSoundVolumes = usePreferences((s) => s.soundVolumes)
  const reminderSoundsEnabled = usePreferences(
    (s) => s.reminderSoundsEnabled !== false
  )
  const hapticsEnabled = usePreferences((s) => s.hapticsEnabled)
  const rawHapticFeatures = usePreferences((s) => s.hapticFeatures)
  const set = usePreferences((s) => s.set)

  const audioVolume = clampVolume(rawAudioVolume, 1)
  const soundVolumes = normalizeSoundVolumes(rawSoundVolumes)
  const hapticFeatures = normalizeHapticFeatures(rawHapticFeatures)

  const hasPet = usePet((s) => s.pet !== null)
  const scribeEnabled = useScribeEnabled()
  const showScribeSound = scribeEnabled && Speech.isSupported()
  const showReminderSounds = hasCapability('deviceNotifications')
  const showHaptics = hasCapability('haptics')

  const [soundFeaturesOpen, setSoundFeaturesOpen] = useState(false)
  const [hapticFeaturesOpen, setHapticFeaturesOpen] = useState(false)

  const searchTargetId = useSettingsSearchTarget(
    (state) => state.target?.id ?? ''
  )
  if (SOUND_FEATURE_SEARCH_TARGETS.has(searchTargetId) && !soundFeaturesOpen) {
    setSoundFeaturesOpen(true)
  }
  if (
    HAPTIC_FEATURE_SEARCH_TARGETS.has(searchTargetId) &&
    !hapticFeaturesOpen
  ) {
    setHapticFeaturesOpen(true)
  }

  useEffect(() => {
    if (!audioEnabled) return
    prepareSound('successChime')
    if (hasPet) prepareRewardSounds()
  }, [audioEnabled, hasPet])

  const setSoundFeatureVolume = (
    feature: VolumeSoundFeature,
    value: number
  ) => {
    set({
      soundVolumes: {
        ...soundVolumes,
        [feature]: value,
      },
    })
  }

  const setHapticFeatureEnabled = (
    feature: HapticFeature,
    enabled: boolean
  ) => {
    set({
      hapticFeatures: {
        ...hapticFeatures,
        [feature]: enabled,
      },
    })
    if (enabled) void Haptics.preview(feature).catch(() => {})
  }

  const masterSoundMuted = audioVolume <= 0

  const soundFeaturesCustomized =
    (hasPet && soundVolumes.rewards < 1) ||
    soundVolumes.celebrations < 1 ||
    (showScribeSound && soundVolumes.scribe < 1) ||
    (showReminderSounds && !reminderSoundsEnabled)

  const hapticFeaturesCustomized =
    !hapticFeatures.controls ||
    !hapticFeatures.celebrations ||
    (hasPet && !hapticFeatures.rewards) ||
    (scribeEnabled && !hapticFeatures.scribe)

  return (
    <View style={{ gap: 24 }}>
      <Section>
        <SettingsSearchTarget key='playSounds' id='playSounds'>
          <InputRowSwitch
            leftIcon={Volume2Icon}
            label={i18n.t('playSounds')}
            info={i18n.t(
              Platform.select<TranslationKey>({
                android: 'playSounds_descriptionAndroid',
                web: 'playSounds_descriptionWeb',
                default: 'playSounds_description',
              })
            )}
            value={audioEnabled}
            onValueChange={(value) => set({ audioEnabled: value })}
            lastInSection={!audioEnabled}
            testID='audio-enabled-switch'
          />
        </SettingsSearchTarget>
        {audioEnabled && (
          <SettingsSearchTarget key='audioVolume' id='audioVolume'>
            <InputRowSlider
              indented
              label={i18n.t('audio_masterVolume')}
              value={audioVolume}
              valueLabel={formatVolume(audioVolume)}
              onChange={(value) => set({ audioVolume: value })}
              onCommit={() => previewMasterSound()}
              testID='audio-master-volume'
            />
          </SettingsSearchTarget>
        )}
        {audioEnabled && (
          <InputRowButton
            key='soundFeaturesToggle'
            indented
            label={i18n.t('audio_byFeature')}
            expanded={soundFeaturesOpen}
            onPress={() => setSoundFeaturesOpen((open) => !open)}
            lastInSection={!soundFeaturesOpen}
            testID='audio-by-feature-toggle'
          >
            <DisclosureTrailing
              open={soundFeaturesOpen}
              customized={soundFeaturesCustomized}
            />
          </InputRowButton>
        )}
        {audioEnabled && soundFeaturesOpen && hasPet && (
          <SettingsSearchTarget
            key='soundVolumeRewards'
            id='soundVolumeRewards'
          >
            <InputRowSlider
              indented
              dimmed={masterSoundMuted}
              label={i18n.t('audio_featureRewards')}
              value={soundVolumes.rewards}
              valueLabel={formatVolume(soundVolumes.rewards)}
              onChange={(value) => setSoundFeatureVolume('rewards', value)}
              onCommit={() => playRewardSound('hit')}
              testID='audio-volume-rewards'
            />
          </SettingsSearchTarget>
        )}
        {audioEnabled && soundFeaturesOpen && (
          <SettingsSearchTarget
            key='soundVolumeCelebrations'
            id='soundVolumeCelebrations'
          >
            <InputRowSlider
              indented
              dimmed={masterSoundMuted}
              label={i18n.t('audio_featureCelebrations')}
              value={soundVolumes.celebrations}
              valueLabel={formatVolume(soundVolumes.celebrations)}
              onChange={(value) => setSoundFeatureVolume('celebrations', value)}
              onCommit={() => previewSound('successChime')}
              lastInSection={!showScribeSound && !showReminderSounds}
              testID='audio-volume-celebrations'
            />
          </SettingsSearchTarget>
        )}
        {audioEnabled && soundFeaturesOpen && showScribeSound && (
          <SettingsSearchTarget key='soundVolumeScribe' id='soundVolumeScribe'>
            <InputRowSlider
              indented
              dimmed={masterSoundMuted}
              label={i18n.t('audio_featureScribe')}
              value={soundVolumes.scribe}
              valueLabel={formatVolume(soundVolumes.scribe)}
              onChange={(value) => setSoundFeatureVolume('scribe', value)}
              onCommit={() => previewScribeCue()}
              lastInSection={!showReminderSounds}
              testID='audio-volume-scribe'
            />
          </SettingsSearchTarget>
        )}
        {audioEnabled && soundFeaturesOpen && showReminderSounds && (
          <SettingsSearchTarget key='reminderSounds' id='reminderSounds'>
            <InputRowSwitch
              indented
              label={i18n.t('audio_featureReminders')}
              value={reminderSoundsEnabled}
              onValueChange={(value) => set({ reminderSoundsEnabled: value })}
              disabled={masterSoundMuted}
              lastInSection
              testID='audio-reminder-sounds'
            />
          </SettingsSearchTarget>
        )}
      </Section>

      {showHaptics && (
        <Section>
          <SettingsSearchTarget key='haptics' id='haptics'>
            <InputRowSwitch
              leftIcon={VibrateIcon}
              label={i18n.t('haptics')}
              info={i18n.t('haptics_description')}
              value={hapticsEnabled}
              onValueChange={(value) => set({ hapticsEnabled: value })}
              lastInSection={!hapticsEnabled}
              testID='haptics-enabled-switch'
            />
          </SettingsSearchTarget>
          {hapticsEnabled && (
            <InputRowButton
              key='hapticFeaturesToggle'
              indented
              label={i18n.t('audio_byFeature')}
              expanded={hapticFeaturesOpen}
              onPress={() => setHapticFeaturesOpen((open) => !open)}
              lastInSection={!hapticFeaturesOpen}
              testID='haptics-by-feature-toggle'
            >
              <DisclosureTrailing
                open={hapticFeaturesOpen}
                customized={hapticFeaturesCustomized}
              />
            </InputRowButton>
          )}
          {hapticsEnabled && hapticFeaturesOpen && (
            <SettingsSearchTarget key='hapticControls' id='hapticControls'>
              <InputRowSwitch
                indented
                label={i18n.t('haptics_featureControls')}
                value={hapticFeatures.controls}
                onValueChange={(value) =>
                  setHapticFeatureEnabled('controls', value)
                }
                testID='haptics-feature-controls'
              />
            </SettingsSearchTarget>
          )}
          {hapticsEnabled && hapticFeaturesOpen && (
            <SettingsSearchTarget
              key='hapticCelebrations'
              id='hapticCelebrations'
            >
              <InputRowSwitch
                indented
                label={i18n.t('haptics_featureCelebrations')}
                value={hapticFeatures.celebrations}
                onValueChange={(value) =>
                  setHapticFeatureEnabled('celebrations', value)
                }
                lastInSection={!hasPet && !scribeEnabled}
                testID='haptics-feature-celebrations'
              />
            </SettingsSearchTarget>
          )}
          {hapticsEnabled && hapticFeaturesOpen && hasPet && (
            <SettingsSearchTarget key='hapticRewards' id='hapticRewards'>
              <InputRowSwitch
                indented
                label={i18n.t('haptics_featureRewards')}
                value={hapticFeatures.rewards}
                onValueChange={(value) =>
                  setHapticFeatureEnabled('rewards', value)
                }
                lastInSection={!scribeEnabled}
                testID='haptics-feature-rewards'
              />
            </SettingsSearchTarget>
          )}
          {hapticsEnabled && hapticFeaturesOpen && scribeEnabled && (
            <SettingsSearchTarget key='hapticScribe' id='hapticScribe'>
              <InputRowSwitch
                indented
                label={i18n.t('haptics_featureScribe')}
                value={hapticFeatures.scribe}
                onValueChange={(value) =>
                  setHapticFeatureEnabled('scribe', value)
                }
                lastInSection
                testID='haptics-feature-scribe'
              />
            </SettingsSearchTarget>
          )}
        </Section>
      )}
    </View>
  )
}

export default AudioAndHapticsPreferencesSection
