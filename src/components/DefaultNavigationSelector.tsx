import i18n from '@/lib/locales'
import InputRowSelect from '@/components/ui/inputs/InputRowSelect'
import { SelectData } from '@/components/ui/Select'
import { Platform } from 'react-native'
import {
  browserOnApple,
  resolveNavigationMapProvider,
  supportsAppleMaps,
} from '@/lib/navigationMapProvider'
import {
  DefaultNavigationMapProvider,
  usePreferences,
} from '@/stores/preferences'
import { useShallow } from 'zustand/react/shallow'

export const getNavigationSelectionOptions = (
  platform: string = Platform.OS,
  onApple: () => boolean = browserOnApple
): SelectData<DefaultNavigationMapProvider> =>
  (
    [
      {
        label: i18n.t('appleMaps'),
        value: 'apple',
      },
      {
        label: i18n.t('googleMaps'),
        value: 'google',
      },
      {
        label: i18n.t('waze'),
        value: 'waze',
      },
    ] as SelectData<DefaultNavigationMapProvider>
  ).filter(
    (option) => supportsAppleMaps(platform, onApple) || option.value !== 'apple'
  )

const DefaultNavigationSelector = () => {
  const { defaultNavigationMapProvider, set } = usePreferences(
    useShallow((s) => ({
      defaultNavigationMapProvider: s.defaultNavigationMapProvider,
      set: s.set,
    }))
  )
  const options = getNavigationSelectionOptions()

  return (
    <InputRowSelect
      selectProps={{
        data: options,
        onChange: ({ value }) => set({ defaultNavigationMapProvider: value }),
        value: resolveNavigationMapProvider(
          defaultNavigationMapProvider,
          Platform.OS
        ),
      }}
      label={i18n.t('defaultNavigationApp')}
      lastInSection
    />
  )
}
export default DefaultNavigationSelector
