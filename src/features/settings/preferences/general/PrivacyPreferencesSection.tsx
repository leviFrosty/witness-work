import { useState } from 'react'
import {
  FileText as FileTextIcon,
  Map as MapIcon,
  Share2 as Share2Icon,
  ShieldCheck as ShieldCheckIcon,
  Trash2 as Trash2Icon,
} from 'lucide-react-native'
import { Alert, Share, View } from 'react-native'
import Section from '@/components/ui/inputs/Section'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import Switch from '@/components/ui/Switch'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import SectionTitle from '@/features/settings/components/shared/SectionTitle'
import i18n from '@/lib/locales'
import { syncKey } from '@/lib/syncCopy'
import { usePreferences } from '@/stores/preferences'
import { eraseAllHouseholderData } from '@/app/data-protection/deleteAllHouseholderData'
import useTheme from '@/contexts/theme'
import SettingsSearchTarget from '@/features/settings/components/search/SettingsSearchTarget'
import { analytics } from '@/lib/analytics'
import { useReplayOptInRequired } from '@/lib/sessionReplay/replayCountry'
import { useTerritoryPrivacy } from '@/hooks/useTerritoryPrivacy'
import confirmDataProtectionOn from '@/lib/confirmDataProtectionOn'
import { readAccountDataProtection } from '@/lib/dataProtectionAccount'
import {
  applyDataProtectionOn,
  beforeDoorRecordsGo,
  confirmDataProtectionOff,
} from '@/app/data-protection/dataProtectionFlows'
import GdprPrivacyDisclosuresSheet from '@/features/settings/preferences/general/GdprPrivacyDisclosuresSheet'
import { useShallow } from 'zustand/react/shallow'

const PrivacyPreferencesSection = () => {
  const theme = useTheme()
  const [disclosuresOpen, setDisclosuresOpen] = useState(false)
  const {
    dataProtectionMode,
    dataProtectionAccount,
    territoryPrivacyMode,
    analyticsEnabled,
    sessionReplayOptIn,
    crashReportsEnabled,
    chooseDataProtectionMode,
    set,
  } = usePreferences(
    useShallow((s) => ({
      dataProtectionMode: s.dataProtectionMode,
      dataProtectionAccount: s.dataProtectionAccount,
      territoryPrivacyMode: s.territoryPrivacyMode,
      analyticsEnabled: s.analyticsEnabled,
      sessionReplayOptIn: s.sessionReplayOptIn,
      crashReportsEnabled: s.crashReportsEnabled,
      chooseDataProtectionMode: s.chooseDataProtectionMode,
      set: s.set,
    }))
  )

  const account = readAccountDataProtection(dataProtectionAccount)
  const otherDevices =
    account && account.on !== dataProtectionMode
      ? i18n.t(
          account.on
            ? 'dataProtectionOtherDevicesOn'
            : 'dataProtectionOtherDevicesOff'
        )
      : undefined

  const territoryPrivacy = useTerritoryPrivacy()

  const askReplayOptIn =
    useReplayOptInRequired() && !dataProtectionMode && analyticsEnabled

  const handleDeleteAllHouseholderData = () => {
    Alert.alert(
      i18n.t('dataProtectionDeleteAllTitle'),
      i18n.t(syncKey('dataProtectionDeleteAllDesc')),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('delete'),
          style: 'destructive',
          onPress: () => {
            const { contacts, visits } = eraseAllHouseholderData()
            Alert.alert(
              i18n.t('dataProtectionDeleteAllDoneTitle'),
              i18n.t('dataProtectionDeleteAllDoneSummary', {
                contacts: i18n.t('dataProtectionDeletedContacts', {
                  count: contacts,
                }),

                visits: i18n.t('dataProtectionDeletedVisits', {
                  count: visits,
                }),
              })
            )
          },
        },
      ]
    )
  }

  const handleShareHouseholderNotice = async () => {
    const message = i18n.t('gdprHouseholderNotice_shareText')
    try {
      await Share.share({
        title: i18n.t('gdprHouseholderNotice_title'),
        message,
      })
    } catch {
      Alert.alert(i18n.t('gdprHouseholderNotice_title'), message)
    }
  }

  const handleDataProtectionToggle = (value: boolean) => {
    const apply = () => chooseDataProtectionMode(value)
    if (value) confirmDataProtectionOn(() => applyDataProtectionOn(apply))
    else confirmDataProtectionOff(apply)
  }

  return (
    <View style={{ gap: 30 }}>
      <View style={{ gap: 5 }}>
        <SectionTitle text={i18n.t('dataProtectionTitle')} alignWithIcons />
        <Section>
          <SettingsSearchTarget id='dataProtection'>
            <InputRowContainer
              leftIcon={ShieldCheckIcon}
              label={i18n.t('dataProtectionSwitchLabel')}
              description={otherDevices}
              info={i18n.t('dataProtectionInfoDesc')}
              controlWidth='auto'
              style={{ justifyContent: 'space-between' }}
            >
              <Switch
                accessibilityLabel={i18n.t('dataProtectionSwitchLabel')}
                value={dataProtectionMode}
                onValueChange={handleDataProtectionToggle}
              />
            </InputRowContainer>
          </SettingsSearchTarget>
          <InputRowSwitch
            leftIcon={MapIcon}
            label={i18n.t('territories.privacySwitch')}
            description={i18n.t(
              territoryPrivacyMode === null && dataProtectionMode
                ? 'territories.privacySwitch_following'
                : 'territories.privacySwitch_description'
            )}
            info={i18n.t('territories.privacySwitch_info')}
            value={territoryPrivacy}
            onValueChange={(value) =>
              value
                ? beforeDoorRecordsGo(() => set({ territoryPrivacyMode: true }))
                : set({ territoryPrivacyMode: false })
            }
            lastInSection={!dataProtectionMode}
          />
          {dataProtectionMode && (
            <>
              <InputRowButton
                leftIcon={FileTextIcon}
                label={i18n.t('gdprDisclosures_row')}
                onPress={() => setDisclosuresOpen(true)}
                testID='gdpr-privacy-disclosures'
              />
              <InputRowButton
                leftIcon={Share2Icon}
                label={i18n.t('gdprHouseholderNotice_row')}
                onPress={() => void handleShareHouseholderNotice()}
                testID='gdpr-householder-notice'
              />
              <SettingsSearchTarget id='deleteHouseholderData'>
                <InputRowButton
                  leftIcon={Trash2Icon}
                  leftIconColor={theme.colors.error}
                  label={i18n.t('dataProtectionDeleteAll')}
                  onPress={handleDeleteAllHouseholderData}
                  lastInSection
                />
              </SettingsSearchTarget>
            </>
          )}
        </Section>
      </View>
      <GdprPrivacyDisclosuresSheet
        open={disclosuresOpen}
        setOpen={setDisclosuresOpen}
      />
      <Section>
        <SettingsSearchTarget id='anonymousAnalytics'>
          <InputRowSwitch
            label={i18n.t('anonymousAnalytics')}
            info={i18n.t('anonymousAnalyticsDesc')}
            value={analyticsEnabled}
            onValueChange={(value) => set({ analyticsEnabled: value })}
          />
        </SettingsSearchTarget>
        {askReplayOptIn && (
          <InputRowSwitch
            label={i18n.t('sessionReplayOptIn')}
            info={i18n.t('sessionReplayOptInDesc')}
            value={sessionReplayOptIn}
            onValueChange={(value) => {
              set({ sessionReplayOptIn: value })
              analytics.capture('session_replay_opt_in_changed', {
                enabled: value,
              })
            }}
          />
        )}
        <SettingsSearchTarget id='crashReports'>
          <InputRowSwitch
            label={i18n.t('crashReports')}
            info={i18n.t('crashReportsDesc')}
            value={crashReportsEnabled}
            onValueChange={(value) => set({ crashReportsEnabled: value })}
            lastInSection
          />
        </SettingsSearchTarget>
      </Section>
    </View>
  )
}

export default PrivacyPreferencesSection
