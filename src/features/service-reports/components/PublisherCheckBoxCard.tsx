import { analytics } from '@/lib/analytics'
import { noteUserAction } from '@/lib/userAction'
import { measureReward } from '@/lib/actionRewards'
import {
  CircleCheck as CircleCheckIcon,
  Square as SquareIcon,
} from 'lucide-react-native'
import * as Crypto from 'expo-crypto'
import moment from 'moment'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useAnimation from '@/hooks/useAnimation'
import useLocalDay from '@/hooks/useLocalDay'
import usePublisher from '@/hooks/usePublisher'
import useTheme from '@/contexts/theme'
import Haptics from '@/lib/haptics'
import i18n from '@/lib/locales'
import { useFormattedMinutes } from '@/lib/minutes'
import {
  adjustedMinutesForSpecificMonth,
  getMonthsReports,
  isCountableEntry,
} from '@/lib/serviceReport'
import {
  CONFETTI_DELAY_MS,
  prepareConfetti,
} from '@/providers/AnimationViewProvider'
import { prepareRewardSounds, prepareSound } from '@/lib/audio'
import { usePreferences } from '@/stores/preferences'
import { useServiceReport } from '@/stores/serviceReport'
import { TimeEntry } from '@/types/timeEntry'
import LottieView from 'lottie-react-native'
import { useNavigation } from '@react-navigation/native'
import ContextMenu from '@/components/ui/ContextMenu'
import type { RootStackNavigation } from '@/types/rootStack'
import { useShallow } from 'zustand/react/shallow'

export default function PublisherCheckBoxCard() {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const [undoReport, setUndoReport] = useState<TimeEntry>()
  const { serviceReports, addServiceReport, deleteServiceReport } =
    useServiceReport()
  const { playConfetti } = useAnimation()
  const { type: publisher, showsTimeEntry } = usePublisher()
  const { overrideCreditLimit, customCreditLimitHours } = usePreferences(
    useShallow((s) => ({
      overrideCreditLimit: s.overrideCreditLimit,
      customCreditLimitHours: s.customCreditLimitHours,
    }))
  )

  const today = moment(useLocalDay(), 'YYYY-MM-DD')
  const month = today.month()
  const year = today.year()
  const monthReports = getMonthsReports(serviceReports, month, year)
  const hasParticipated = monthReports.some(isCountableEntry)
  const activeUndoReport =
    undoReport && monthReports.some((r) => r.id === undoReport.id)
      ? undoReport
      : undefined

  useEffect(() => {
    if (hasParticipated) return
    prepareSound('successChime')
    prepareRewardSounds()
    prepareConfetti()
  }, [hasParticipated])

  const loggedMinutes = showsTimeEntry
    ? adjustedMinutesForSpecificMonth(monthReports, month, year, publisher, {
        enabled: overrideCreditLimit,
        customLimitHours: customCreditLimitHours,
      }).value
    : 0
  const loggedTime = useFormattedMinutes(loggedMinutes)

  const handleSubmitDidService = () => {
    const report: TimeEntry = {
      date: new Date(),
      hours: 0,
      minutes: 0,
      id: Crypto.randomUUID(),
    }
    noteUserAction('checkbox')
    const earned = measureReward('checkbox')
    addServiceReport(report)
    earned()
    analytics.capture('time_entry_created', {
      source: 'participation_checkbox',
      entry_mode: 'checkbox',
    })
    setUndoReport(report)
    Haptics.for('celebrations').heavy()
    setTimeout(
      () => Haptics.for('celebrations').success(),
      CONFETTI_DELAY_MS + 100
    )
    playConfetti()
  }

  const undo = (report: TimeEntry) => {
    deleteServiceReport(report)
    setUndoReport(undefined)
    analytics.capture('time_entry_deleted', {
      source: 'participation_checkbox',
      entry_mode: 'checkbox',
    })
  }

  if (hasParticipated) {
    return (
      <View
        style={{
          flex: 1,
          minHeight: 128,
          gap: 8,
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
        }}
      >
        {}
        <ContextMenu
          actions={[
            activeUndoReport && {
              id: 'undo',
              title: i18n.t('undo'),
              systemImage: 'arrow.uturn.backward',
              onPress: () => undo(activeUndoReport),
            },
            {
              id: 'view_report',
              title: i18n.t('viewReport'),
              systemImage: 'doc.text',
              onPress: () =>
                navigation.navigate('ServiceReportView', { month, year }),
            },
          ]}
        >
          <View style={{ gap: 8, alignItems: 'center' }}>
            {activeUndoReport ? (
              <LottieView
                autoPlay
                loop={false}
                speed={0.875}
                style={{ width: 130, height: 96, marginVertical: -16 }}
                source={require('@/assets/lottie/checkMark.json')}
              />
            ) : (
              <LucideIcon
                icon={CircleCheckIcon}
                size={54}
                color={theme.colors.accent}
              />
            )}
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
                textAlign: 'center',
              }}
            >
              {i18n.t('sharedTheGoodNews')}
            </Text>
            {showsTimeEntry && loggedMinutes > 0 ? (
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontFamily: theme.fonts.semiBold,
                  fontSize: theme.fontSize('sm'),
                  textAlign: 'center',
                }}
              >
                {i18n.t('hoursLoggedThisMonth', { time: loggedTime.formatted })}
              </Text>
            ) : null}
          </View>
        </ContextMenu>
        {activeUndoReport ? (
          <Button onPress={() => undo(activeUndoReport)}>
            <Text
              style={{
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('xs'),
                textDecorationLine: 'underline',
              }}
            >
              {i18n.t('undo')}
            </Text>
          </Button>
        ) : null}
      </View>
    )
  }

  return (
    <Button
      accessibilityLabel={i18n.t('sharedTheGoodNews')}
      accessibilityRole='checkbox'
      accessibilityState={{ checked: false }}
      onPress={handleSubmitDidService}
      style={{
        flex: 1,
        minHeight: 128,
        flexDirection: 'column',
        gap: 12,
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 4,
        width: '100%',
      }}
    >
      {}
      <View
        pointerEvents='none'
        style={{
          width: 58,
          height: 58,
          borderRadius: 29,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: theme.colors.accentTranslucent,
        }}
      >
        <LucideIcon icon={SquareIcon} size={30} color={theme.colors.accent} />
      </View>
      <Text
        style={{
          color: theme.colors.text,
          fontFamily: theme.fonts.semiBold,
          fontSize: theme.fontSize('md'),
          textAlign: 'center',
        }}
      >
        {i18n.t('sharedTheGoodNews')}
      </Text>
    </Button>
  )
}
