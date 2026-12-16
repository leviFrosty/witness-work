import { Platform, View } from 'react-native'
import i18n, { type TranslationKey } from '@/lib/locales'
import { hasCapability } from '@/lib/platformCapabilities'
import Section from '@/components/ui/inputs/Section'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import { usePreferences } from '@/stores/preferences'
import SettingsSearchTarget from '@/features/settings/components/search/SettingsSearchTarget'
import { useShallow } from 'zustand/react/shallow'

const AudioAndHapticsPreferencesSection = () => {
  const { audioEnabled, hapticsEnabled, set } = usePreferences(
    useShallow((s) => ({
      audioEnabled: s.audioEnabled,
      hapticsEnabled: s.hapticsEnabled,
      set: s.set,
    }))
  )

  return (
    <View style={{ gap: 3 }}>
      <Section>
        <SettingsSearchTarget id='playSounds'>
          <InputRowSwitch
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
            lastInSection={!hasCapability('haptics')}
          />
        </SettingsSearchTarget>
        {hasCapability('haptics') && (
          <SettingsSearchTarget id='haptics'>
            <InputRowSwitch
              label={i18n.t('haptics')}
              info={i18n.t('haptics_description')}
              value={hapticsEnabled}
              onValueChange={(value) => set({ hapticsEnabled: value })}
              lastInSection
            />
          </SettingsSearchTarget>
        )}
      </Section>
    </View>
  )
}

export default AudioAndHapticsPreferencesSection
