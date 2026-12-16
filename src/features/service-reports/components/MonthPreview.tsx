import { View } from 'react-native'
import { ArrowForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { lightModeColors } from '@/constants/theme'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import { formatDisplay } from '@/lib/dates'
import i18n from '@/lib/locales'
import { formatMinutes } from '@/lib/minutes'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { calendarMonthOf, roleForMonth } from '@/lib/roleHistory'
import {
  adjustedMinutesForSpecificMonth,
  getMonthsReports,
} from '@/lib/serviceReport'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import type { TimeEntry } from '@/types/timeEntry'
import { useShallow } from 'zustand/react/shallow'

const MonthPreview = (props: { entry: TimeEntry }) => {
  const theme = useTheme()
  const isLight = theme.colors.background === lightModeColors.background
  const trackFill = isLight ? 'rgba(118,118,128,0.16)' : theme.colors.card
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const {
    role: currentRole,
    roleHistory,
    overrideCreditLimit,
    customCreditLimitHours,
    timeDisplayFormat,
  } = usePreferences(
    useShallow((s) => ({
      role: s.role,
      roleHistory: s.roleHistory,
      overrideCreditLimit: s.overrideCreditLimit,
      customCreditLimitHours: s.customCreditLimitHours,
      timeDisplayFormat: s.timeDisplayFormat,
    }))
  )
  const target = calendarMonthOf(props.entry.date)
  const { effectiveGoalHours } = useMonthlyGoal(target)
  const role = roleForMonth(roleHistory, currentRole, target)
  const creditOverride = {
    enabled: overrideCreditLimit,
    customLimitHours: customCreditLimitHours,
  }
  const reports = getMonthsReports(serviceReports, target.month, target.year)
  const monthMinutes = (entries: TimeEntry[]) =>
    adjustedMinutesForSpecificMonth(
      entries,
      target.month,
      target.year,
      role,
      creditOverride
    ).value
  const before = monthMinutes(reports)

  const after = monthMinutes([
    ...reports.filter((report) => report.id !== props.entry.id),
    { ...props.entry, date: normalizeDateForStorage(props.entry.date) },
  ])
  const goal = effectiveGoalHours * 60
  const format = (minutes: number) =>
    formatMinutes(minutes, timeDisplayFormat).formatted
  const changes = after !== before
  const share = (minutes: number): `${number}%` =>
    `${goal ? Math.min(100, Math.max(0, (minutes / goal) * 100)) : 0}%`
  const month = formatDisplay(props.entry.date, 'MMMM')

  return (
    <View
      accessible
      accessibilityLabel={
        changes
          ? i18n.t('timeForm_monthChange', {
              month,
              from: format(before),
              to: format(after),
            })
          : `${month}: ${format(before)}`
      }
      accessibilityValue={
        goal ? { text: i18n.t('timeForm_ofGoal', { goal: format(goal) }) } : {}
      }
      style={{ gap: 8 }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: 20,
          gap: 6,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontSize: theme.fontSize('sm'),
            fontFamily: theme.fonts.semiBold,
          }}
        >
          {month}
        </Text>
        <Text
          style={[
            {
              fontSize: theme.fontSize('sm'),
              fontVariant: ['tabular-nums'],
            },
            changes
              ? { color: theme.colors.textAlt }
              : { fontFamily: theme.fonts.semiBold },
          ]}
        >
          {format(before)}
        </Text>
        {changes && (
          <>
            <LucideIcon
              icon={ArrowForwardIcon}
              size={14}
              color={theme.colors.textAlt}
            />
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                fontFamily: theme.fonts.bold,
                fontVariant: ['tabular-nums'],
              }}
            >
              {format(after)}
            </Text>
          </>
        )}
        {!!goal && (
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
              fontVariant: ['tabular-nums'],
            }}
          >
            {i18n.t('timeForm_ofGoal', { goal: format(goal) })}
          </Text>
        )}
      </View>
      {!!goal && (
        <View
          style={{
            height: 8,
            borderRadius: 999,
            backgroundColor: trackFill,
            overflow: 'hidden',
          }}
        >
          {after > before && (
            <View
              style={{
                position: 'absolute',
                start: share(before),
                top: 0,
                bottom: 0,
                width: share(after - before),
                minWidth: 12,

                borderStartWidth: 2,
                borderStartColor: theme.colors.background,

                backgroundColor: `${theme.colors.accent}99`,
                borderTopEndRadius: 999,
                borderBottomEndRadius: 999,
              }}
            />
          )}
          <View
            style={{
              position: 'absolute',
              start: 0,
              top: 0,
              bottom: 0,
              width: share(Math.min(before, after)),
              backgroundColor: theme.colors.accent,
              borderRadius: 999,
            }}
          />
        </View>
      )}
    </View>
  )
}

export default MonthPreview
