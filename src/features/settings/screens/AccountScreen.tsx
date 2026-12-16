import { useEffect } from 'react'
import { Platform, View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import {
  Cloud as CloudIcon,
  CloudUpload as CloudUploadIcon,
  ShieldCheck as ShieldCheckIcon,
  Smartphone as SmartphoneIcon,
} from 'lucide-react-native'
import { accountKeyAvailable } from '@/app/account/accountKey'
import { checkSignInNotices } from '@/app/account/signInNoticesRuntime'
import { currentSyncOption } from '@/app/sync/syncOption'
import Wrapper from '@/components/ui/layout/Wrapper'
import Text from '@/components/ui/MyText'
import Section from '@/components/ui/inputs/Section'
import AccountNavRow from '@/features/settings/components/account/AccountNavRow'
import useTheme from '@/contexts/theme'
import SettingsScrollView from '@/features/settings/components/shared/SettingsScrollView'
import SettingsInputLayout from '@/features/settings/components/shared/SettingsInputLayout'
import SectionFooter from '@/features/settings/components/account/SectionFooter'
import AccountHeader from '@/features/settings/components/account/AccountHeader'
import SignInSection from '@/features/settings/components/account/SignInSection'
import WebSignOutSection from '@/features/settings/components/account/WebSignOutSection'
import AccountDataRightsSection from '@/features/settings/components/account/AccountDataRightsSection'
import KeyChangeSection from '@/features/settings/components/account/keyChange/KeyChangeSection'
import useAccountOverview from '@/features/settings/hooks/useAccountOverview'
import useDeviceSyncAvailable from '@/features/settings/hooks/useDeviceSyncAvailable'
import { useKeyChangedElsewhere } from '@/lib/accountKey/keyChangedElsewhere'
import { showAlert } from '@/lib/alert'
import i18n from '@/lib/locales'
import { useBackupState } from '@/lib/serverAccount/backupStore'
import { platformSyncKey } from '@/lib/syncCopy'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'

const isWeb = Platform.OS === 'web'

const AccountScreen = () => {
  const navigation = useNavigation<RootStackNavigation>()
  const { overview, refresh, setUp, settingUp } = useAccountOverview()
  const syncAvailable = useDeviceSyncAvailable()
  const signedOut = useKeyChangedElsewhere((state) => state.signedOut !== null)
  const canSetUp = !isWeb && !signedOut && accountKeyAvailable()

  useEffect(() => {
    void checkSignInNotices({ force: true })
  }, [])

  const handleSetUp = async () => {
    const ok = await setUp()
    if (!ok) {
      showAlert(
        i18n.t('account_keyFailedTitle'),
        i18n.t('account_keyFailedBody')
      )
    }
  }

  return (
    <SettingsInputLayout>
      <Wrapper insets='bottom'>
        <SettingsScrollView
          contentContainerStyle={{ gap: 30, paddingTop: 30, paddingBottom: 30 }}
        >
          <KeyChangeSection />
          <AccountHeader
            overview={overview}
            onRetry={() => void refresh({ retry: true })}
            onSetUp={canSetUp ? () => void handleSetUp() : undefined}
            settingUp={settingUp}
          />
          <View style={{ gap: 5 }}>
            <Section>
              <AccountNavRow
                icon={SmartphoneIcon}
                label={i18n.t('accountSecurity_devices')}
                onPress={() => navigation.navigate('Account Devices')}
                testID='account-devices'
              />
              <AccountNavRow
                icon={ShieldCheckIcon}
                label={i18n.t('accountSecurity_section')}
                onPress={() => navigation.navigate('Account Security')}
                testID='account-security'
                lastInSection={isWeb && !syncAvailable}
              />
              {syncAvailable && (
                <AccountNavRow
                  icon={CloudIcon}
                  label={i18n.t('syncSettingsTitle')}
                  value={<SyncValue />}
                  onPress={() => navigation.navigate('PreferencesiCloud')}
                  testID='account-sync'
                  lastInSection={isWeb}
                />
              )}
              {!isWeb && (
                <AccountNavRow
                  icon={CloudUploadIcon}
                  label={i18n.t('backup_section')}
                  value={<BackupValue />}
                  onPress={() => navigation.navigate('Account Backup')}
                  testID='account-backup'
                  lastInSection
                />
              )}
            </Section>
            {syncAvailable && !isWeb && (
              <SectionFooter text={i18n.t('account_syncAndBackupFooter')} />
            )}
          </View>
          {!isWeb && <SignInSection onAccountChanged={() => void refresh()} />}
          {isWeb && <WebSignOutSection />}
          <AccountDataRightsSection />
        </SettingsScrollView>
      </Wrapper>
    </SettingsInputLayout>
  )
}

function SyncValue() {
  const theme = useTheme()
  usePreferences((state) => state.iCloudSyncEnabled)
  usePreferences((state) => state.syncProvider)
  const option = currentSyncOption()
  return (
    <Text testID='account-sync-value' style={{ color: theme.colors.textAlt }}>
      {i18n.t(
        option === 'off'
          ? 'syncOption_off'
          : option === 'cloud'
            ? 'cloudSync'
            : platformSyncKey('syncOption_platformLabel')
      )}
    </Text>
  )
}

function BackupValue() {
  const theme = useTheme()
  const enabled = useBackupState((state) => state.enabled)
  const uploading = useBackupState((state) => state.uploading)
  const failed = useBackupState(
    (state) => state.schedule.lastResult === 'failed'
  )
  const signedOut = useKeyChangedElsewhere((state) => state.signedOut !== null)
  const problem = enabled && !uploading && (failed || signedOut)
  return (
    <Text
      testID='account-backup-value'
      style={{ color: problem ? theme.colors.error : theme.colors.textAlt }}
    >
      {i18n.t(
        problem
          ? 'account_backupProblem'
          : enabled
            ? 'account_backupOn'
            : 'account_backupOff'
      )}
    </Text>
  )
}

export default AccountScreen
