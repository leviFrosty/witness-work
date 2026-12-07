import { Alert } from 'react-native'
import {
  Gauge as GaugeIcon,
  NotebookPen as NotebookPenIcon,
  ShieldCheck as ShieldCheckIcon,
  Sparkles as SparklesIcon,
} from 'lucide-react-native'
import { useNavigation } from '@react-navigation/native'
import i18n from '@/lib/locales'
import useTheme from '@/contexts/theme'
import Text from '@/components/ui/MyText'
import {
  GroupedListRow,
  GroupedListSection,
  GroupedListSwitchRow,
} from '@/components/ui/GroupedList'
import { SettingsSectionProps } from '@/features/settings/screens/settingScreen'
import { usePreferences } from '@/stores/preferences'
import { useScribeOffered } from '@/hooks/useScribeEnabled'
import {
  useScribeAvailability,
  useScribeMemoryEnabled,
  useScribeUsage,
} from '@/features/scribe'
import {
  blockedStatusCopy,
  fullestWindow,
} from '@/features/scribe/components/scribeCopy'
import { trackScribeTurnedOnOff } from '@/features/scribe/analytics'
import { askScribeConsent } from '@/features/scribe/components/scribeConsentGate'
import { revokeScribeTerms } from '@/features/scribe/stores/consent'
import { useScribeConversations } from '@/features/scribe/stores/conversations'
import { useScribeLedger } from '@/features/scribe/stores/ledger'
import { useScribeMemory } from '@/features/scribe/stores/memory'
import { clearScribeSuggestionsCache } from '@/features/scribe/stores/suggestions'
import type { RootStackNavigation } from '@/types/rootStack'

const ScribeSection = ({
  handleNavigate,
  selectedDestination,
  onZeroDataRetention,
}: SettingsSectionProps & { onZeroDataRetention: () => void }) => {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const offered = useScribeOffered()
  const turnedOn = usePreferences((s) => s.scribeAiEnabled)
  const setPreferences = usePreferences((s) => s.set)
  const scribe = useScribeAvailability()

  const fullest = fullestWindow(useScribeUsage({ open: false }).usage)
  const memoryEnabled = useScribeMemoryEnabled()
  if (!offered) return null
  return (
    <GroupedListSection
      title={i18n.t('scribe_name')}
      footer={turnedOn ? undefined : i18n.t('scribe_turnedOffFooter')}
    >
      <GroupedListSwitchRow
        icon={SparklesIcon}
        label={i18n.t('scribe_enabledToggle')}
        value={turnedOn}
        onValueChange={async (value) => {
          if (
            value &&
            !(await askScribeConsent(navigation, { surface: 'settings' }))
          )
            return
          if (!value && usePreferences.getState().dataProtectionMode) {
            revokeScribeTerms()
            const hasLocalScribeData =
              Object.keys(useScribeConversations.getState().conversations)
                .length > 0 || useScribeMemory.getState().text.trim().length > 0
            if (hasLocalScribeData) {
              Alert.alert(
                i18n.t('scribe_gdprClearLocalTitle'),
                i18n.t('scribe_gdprClearLocalBody'),
                [
                  { text: i18n.t('scribe_gdprKeepLocal'), style: 'cancel' },
                  {
                    text: i18n.t('scribe_gdprClearLocalAction'),
                    style: 'destructive',
                    onPress: () => {
                      useScribeConversations.setState({
                        conversations: {},
                        hasFinishedTurn: false,
                      })
                      useScribeLedger.setState({ records: {} })
                      useScribeMemory.setState({ text: '', updatedAt: null })
                      clearScribeSuggestionsCache()
                    },
                  },
                ]
              )
            }
          }
          setPreferences({ scribeAiEnabled: value })
          trackScribeTurnedOnOff(value)
        }}
      />
      {}
      {turnedOn && (
        <GroupedListRow
          icon={GaugeIcon}
          label={i18n.t('scribe_usageRow')}
          sublabel={
            scribe.status === 'offline'
              ? i18n.t('scribe_offlineBadge')
              : scribe.status === 'blocked'
                ? i18n.t(blockedStatusCopy(scribe.reason))
                : fullest
                  ? i18n.t('scribe_usagePercent', {
                      percent: fullest.percentUsed,
                    })
                  : undefined
          }
          onPress={() => handleNavigate('ScribeUsage')}
          selected={selectedDestination === 'ScribeUsage'}
        />
      )}
      {turnedOn && (
        <GroupedListRow
          icon={NotebookPenIcon}
          label={i18n.t('scribe_memoryRow')}
          sublabel={memoryEnabled ? undefined : i18n.t('scribe_memoryOff')}
          onPress={() => handleNavigate('ScribeMemory')}
          selected={selectedDestination === 'ScribeMemory'}
        />
      )}
      {turnedOn && (
        <GroupedListRow
          icon={ShieldCheckIcon}
          label={i18n.t('scribe_zdrRow')}
          onPress={onZeroDataRetention}
          accessory='none'
          trailing={
            <Text
              style={{
                fontSize: theme.fontSize('md'),
                color: theme.colors.accent,
              }}
            >
              {i18n.t('scribe_zdrLearnMore')}
            </Text>
          }
        />
      )}
    </GroupedListSection>
  )
}

export default ScribeSection
