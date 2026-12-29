import useProgressMinutes from '@/hooks/useProgressMinutes'
import { StyleSheet, View } from 'react-native'
import ContextMenu from '@/components/ui/ContextMenu'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import ScheduleSwatch from '@/components/ui/ScheduleSwatch'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import useScheduleStatusPresentation from '@/hooks/useScheduleStatusPresentation'
import i18n from '@/lib/locales'
import {
  formatMinutesSpoken,
  useFormattedMinutes,
  useFormattedMinutesConcise,
} from '@/lib/minutes'
import type { PeriodTense } from '@/lib/projectedTotalCopy'
import type { ScheduleStatus } from '@/lib/scheduleStatus'
import GoalSplitBar from '@/features/plans/components/GoalSplitBar'

type Props = {
  period: string
  title: string
  goalMinutes: number
  loggedMinutes: number

  plannedMinutes: number
  remainingPlannedMinutes?: number
  tense: PeriodTense

  schedule: ScheduleStatus
  onPress?: () => void

  editGoal?: { title: string; onPress: () => void }
}

export default function GoalMeterCard({
  period,
  title,
  goalMinutes,
  loggedMinutes,
  plannedMinutes,
  remainingPlannedMinutes,
  tense,
  schedule,
  onPress,
  editGoal,
}: Props) {
  const theme = useTheme()

  const largeText = useAccessibilityTextSize()
  const wrap = largeText ? 'wrap' : 'nowrap'
  const oneLine = largeText ? undefined : 1
  const hasGoal = goalMinutes > 0
  const displayedLogged = useProgressMinutes(loggedMinutes, period)
  const loggedLabel = i18n.t('scheduleCalendar.logged', {
    value: useFormattedMinutesConcise(displayedLogged),
  })
  const { color: paceColor, icon: paceIcon } =
    useScheduleStatusPresentation(schedule)
  const paceDifference = useFormattedMinutes(
    Math.abs(schedule.differenceMinutes)
  )
  const pace =
    schedule.state === 'behind'
      ? i18n.t('scheduleCalendar.behindPlan', {
          value: paceDifference.formatted,
        })
      : schedule.state === 'ahead'
        ? i18n.t('scheduleCalendar.aheadOfPlan', {
            value: paceDifference.formatted,
          })
        : schedule.state === 'onTrack'
          ? i18n.t('scheduleCalendar.onPlan')
          : undefined

  const totalMinutes = tense === 'past' ? loggedMinutes : plannedMinutes
  const total = useFormattedMinutesConcise(
    useProgressMinutes(totalMinutes, period)
  )
  const formattedGoal = useFormattedMinutesConcise(goalMinutes)
  const amount = hasGoal
    ? i18n.t(
        tense === 'past'
          ? 'scheduleCalendar.ofGoalLogged'
          : 'scheduleCalendar.ofGoalPlanned',
        { value: total, goal: formattedGoal }
      )
    : i18n.t(
        tense === 'past'
          ? 'scheduleCalendar.logged'
          : 'scheduleCalendar.planned',
        { value: total }
      )

  const barPlannedMinutes =
    tense === 'past'
      ? 0
      : (remainingPlannedMinutes ?? Math.max(0, plannedMinutes - loggedMinutes))
  const displayedPlan = useProgressMinutes(barPlannedMinutes, period)
  const isEmptyUpcoming =
    tense !== 'past' &&
    loggedMinutes === 0 &&
    plannedMinutes === 0 &&
    barPlannedMinutes === 0

  const spokenTotal = formatMinutesSpoken(totalMinutes)
  const spokenAmount = hasGoal
    ? i18n.t(
        tense === 'past'
          ? 'durationSpoken.ofGoalLogged'
          : 'durationSpoken.ofGoalPlanned',
        { value: spokenTotal, goal: formatMinutesSpoken(goalMinutes) }
      )
    : i18n.t(
        tense === 'past'
          ? 'scheduleCalendar.logged'
          : 'scheduleCalendar.planned',
        { value: spokenTotal }
      )
  const spokenDifference = formatMinutesSpoken(
    Math.abs(schedule.differenceMinutes)
  )
  const spokenPace =
    schedule.state === 'behind'
      ? i18n.t('scheduleCalendar.behindPlan', { value: spokenDifference })
      : schedule.state === 'ahead'
        ? i18n.t('scheduleCalendar.aheadOfPlan', { value: spokenDifference })
        : pace
  const accessibilityLabel = [
    title,
    spokenAmount,
    isEmptyUpcoming
      ? i18n.t('scheduleCalendar.nothingPlannedYet')
      : i18n.t('scheduleCalendar.logged', {
          value: formatMinutesSpoken(loggedMinutes),
        }),
    spokenPace,
  ]
    .filter(Boolean)
    .join('. ')

  const card = (
    <View
      style={{
        gap: 8,
        paddingHorizontal: 18,
        paddingVertical: 16,
        borderRadius: inputLayout.sectionRadius,
        borderCurve: 'continuous',
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.card,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: wrap,
          gap: 8,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 3,
            flexShrink: 1,
          }}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
            style={{
              flexShrink: 1,
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('lg'),
            }}
          >
            {title}
          </Text>
          {onPress && (
            <LucideIcon
              icon={ChevronForwardIcon}
              size={14}
              color={theme.colors.textAlt}
            />
          )}
        </View>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 5,
            flexShrink: 1,
          }}
        >
          <ScheduleSwatch striped={tense !== 'past'} />
          <Text
            numberOfLines={oneLine}
            style={{
              flexShrink: 1,
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
              fontVariant: ['tabular-nums'],
            }}
          >
            {amount}
          </Text>
        </View>
      </View>
      <GoalSplitBar
        goalMinutes={goalMinutes}
        loggedMinutes={displayedLogged}
        plannedMinutes={displayedPlan}
        height={6}
      />
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: wrap,
          minHeight: 16,
          gap: 10,
        }}
      >
        {isEmptyUpcoming ? (
          <Text
            numberOfLines={oneLine}
            style={{
              flexShrink: 1,
              fontSize: theme.fontSize('xs'),
              lineHeight: 16,
              fontFamily: theme.fonts.medium,
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('scheduleCalendar.nothingPlannedYet')}
          </Text>
        ) : (
          <>
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                flexShrink: 1,
              }}
            >
              <ScheduleSwatch />
              <Text
                numberOfLines={oneLine}
                style={{
                  flexShrink: 1,
                  fontSize: theme.fontSize('xs'),
                  lineHeight: 16,
                  fontFamily: theme.fonts.semiBold,
                  color:
                    loggedMinutes > 0
                      ? theme.colors.text
                      : theme.colors.textAlt,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {loggedLabel}
              </Text>
            </View>
            {pace && (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 4,
                  flexShrink: 1,
                }}
              >
                <LucideIcon icon={paceIcon} color={paceColor} size={13} />
                <Text
                  numberOfLines={oneLine}
                  style={{
                    flexShrink: 1,
                    fontSize: theme.fontSize('xs'),
                    lineHeight: 16,
                    fontFamily: theme.fonts.semiBold,
                    color: paceColor,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {pace}
                </Text>
              </View>
            )}
          </>
        )}
      </View>
    </View>
  )

  if (!onPress && !editGoal) {
    return (
      <View accessible accessibilityLabel={accessibilityLabel}>
        {card}
      </View>
    )
  }

  return (
    <ContextMenu
      actions={[
        editGoal && {
          id: 'edit_goal',
          title: editGoal.title,
          systemImage: 'target',
          onPress: editGoal.onPress,
        },
      ]}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      hoverRadius={inputLayout.sectionRadius}
      style={{ flex: 1 }}
    >
      {card}
    </ContextMenu>
  )
}
