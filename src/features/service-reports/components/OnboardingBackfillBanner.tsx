import { X as XIcon } from 'lucide-react-native'
import { useNavigation } from '@react-navigation/native'
import { View } from 'react-native'
import moment from 'moment'

import Text from '@/components/ui/MyText'
import IconButton from '@/components/ui/IconButton'
import ContextMenu from '@/components/ui/ContextMenu'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { effectiveHasAnnualGoal } from '@/lib/publisherCapabilities'
import { RootStackNavigation } from '@/types/rootStack'
import { hasReportsInCatchUpWindow } from '@/features/service-reports/components/OnboardingBackfillForm'
import { useShallow } from 'zustand/react/shallow'

const OnboardingBackfillBanner = () => {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const {
    serviceYearCatchUpStatus,
    installedOn,
    role,
    userSpecifiedHasAnnualGoal,
    set,
  } = usePreferences(
    useShallow((s) => ({
      serviceYearCatchUpStatus: s.serviceYearCatchUpStatus,
      installedOn: s.installedOn,
      role: s.role,
      userSpecifiedHasAnnualGoal: s.userSpecifiedHasAnnualGoal,
      set: s.set,
    }))
  )

  const serviceReports = useServiceReport((s) => s.serviceReports)

  const eligible =
    effectiveHasAnnualGoal(role, userSpecifiedHasAnnualGoal) &&
    moment(installedOn).month() !== 8 &&
    !hasReportsInCatchUpWindow(serviceReports, installedOn)

  if (!eligible || serviceYearCatchUpStatus !== 'skipped') return null

  const startBackfill = () => navigation.navigate('OnboardingBackfill')
  const dismiss = () => set({ serviceYearCatchUpStatus: 'dismissed' })

  return (
    <View
      style={{
        marginHorizontal: 15,
        marginTop: 8,
        backgroundColor: theme.colors.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 20,
        borderCurve: 'continuous',
        paddingHorizontal: 16,
        paddingVertical: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <ContextMenu
        onPress={startBackfill}
        accessibilityLabel={i18n.t('onboardingBackfillBannerTitle')}
        hoverRadius={theme.numbers.borderRadiusSm}
        style={{ flex: 1 }}
        actions={[
          {
            id: 'start_backfill',
            title: i18n.t('backdateServiceYearEllipsis'),
            systemImage: 'calendar.badge.plus',
            onPress: startBackfill,
          },
          {
            id: 'dont_show_again',
            title: i18n.t('dontShowAgain'),
            systemImage: 'eye.slash',
            onPress: dismiss,
          },
        ]}
      >
        <View style={{ gap: 2 }}>
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.text,
              fontSize: 14,
            }}
          >
            {i18n.t('onboardingBackfillBannerTitle')}
          </Text>
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: 12,
              lineHeight: 16,
            }}
          >
            {i18n.t('onboardingBackfillBannerSubtitle')}
          </Text>
        </View>
      </ContextMenu>
      <IconButton
        icon={XIcon}
        size={16}
        color={theme.colors.textAlt}
        onPress={dismiss}
        accessibilityLabel={i18n.t('onboardingBackfillBannerDismissA11y')}
        style={{
          padding: 8,
        }}
      />
    </View>
  )
}

export default OnboardingBackfillBanner
