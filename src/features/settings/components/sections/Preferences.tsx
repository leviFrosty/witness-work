import {
  Bell as BellIcon,
  Globe as GlobeIcon,
  Cloud as CloudIcon,
  KeyRound as KeyRoundIcon,
  Palette as PaletteIcon,
  Settings as SettingsIcon,
  ShieldCheck as ShieldCheckIcon,
  User as UserIcon,
  Volume2 as Volume2Icon,
} from 'lucide-react-native'
import * as BuddiesKeychain from '../../../../../modules/buddies-keychain'
import { GroupedListRow, GroupedListSection } from '@/components/ui/GroupedList'
import i18n from '@/lib/locales'
import { hasCapability } from '@/lib/platformCapabilities'
import { SettingsSectionProps } from '@/features/settings/screens/settingScreen'
import LanguageSelector from '@/features/settings/components/sections/LanguageSelector'
import useDeviceSyncAvailable from '@/features/settings/hooks/useDeviceSyncAvailable'
import useWebAccountShown from '@/features/settings/hooks/useWebAccountShown'

const PreferencesSection = ({
  handleNavigate,
  selectedDestination,
}: SettingsSectionProps) => {
  const deviceSyncAvailable = useDeviceSyncAvailable()
  const webAccountShown = useWebAccountShown()
  return (
    <>
      <GroupedListSection>
        <LanguageSelector />
        <GroupedListRow
          icon={GlobeIcon}
          label={i18n.t('regionAndFormats')}
          onPress={() => handleNavigate('PreferencesAppearance')}
          selected={selectedDestination === 'PreferencesAppearance'}
        />
      </GroupedListSection>
      <GroupedListSection>
        <GroupedListRow
          icon={UserIcon}
          label={i18n.t('profile')}
          onPress={() => handleNavigate('PreferencesPublisher')}
          selected={selectedDestination === 'PreferencesPublisher'}
        />
        {(BuddiesKeychain.isReplaceAvailable() || webAccountShown) && (
          <GroupedListRow
            icon={KeyRoundIcon}
            label={i18n.t('account_title')}
            onPress={() => handleNavigate('Account')}
            selected={selectedDestination === 'Account'}
            testID='settings-account'
          />
        )}
        {deviceSyncAvailable && (
          <GroupedListRow
            icon={CloudIcon}
            label={i18n.t('syncSettingsTitle')}
            onPress={() => handleNavigate('PreferencesiCloud')}
            selected={selectedDestination === 'PreferencesiCloud'}
          />
        )}
        <GroupedListRow
          icon={ShieldCheckIcon}
          label={i18n.t('privacy')}
          onPress={() => handleNavigate('PreferencesPrivacy')}
          selected={selectedDestination === 'PreferencesPrivacy'}
        />
      </GroupedListSection>
      <GroupedListSection>
        {hasCapability('deviceNotifications') && (
          <GroupedListRow
            icon={BellIcon}
            label={i18n.t('notifications')}
            onPress={() => handleNavigate('PreferencesNotifications')}
            selected={selectedDestination === 'PreferencesNotifications'}
            testID='settings-notifications'
          />
        )}
        <GroupedListRow
          icon={Volume2Icon}
          label={i18n.t('audioAndHaptics')}
          onPress={() => handleNavigate('PreferencesAudioAndHaptics')}
          selected={selectedDestination === 'PreferencesAudioAndHaptics'}
          testID='settings-audio-and-haptics'
        />
        <GroupedListRow
          icon={PaletteIcon}
          label={i18n.t('personalization')}
          onPress={() => handleNavigate('PreferencesPersonalization')}
          selected={selectedDestination === 'PreferencesPersonalization'}
        />
        <GroupedListRow
          icon={SettingsIcon}
          label={i18n.t('preferences')}
          onPress={() => handleNavigate('Preferences')}
          selected={selectedDestination === 'Preferences'}
        />
      </GroupedListSection>
    </>
  )
}
export default PreferencesSection
