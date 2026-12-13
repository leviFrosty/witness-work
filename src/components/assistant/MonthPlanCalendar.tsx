import { Pressable, View } from 'react-native'
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated'
import moment from 'moment'
import Card from '@/components/ui/Card'
import Text from '@/components/ui/MyText'
import PointerHover from '@/components/ui/PointerHover'
import GoalBar from '@/components/GoalBar'
import useTheme from '@/contexts/theme'
import { formatDisplay, formatWeekdayMonthDayCompact } from '@/lib/dates'
import Haptics from '@/lib/haptics'
import i18n, { TranslationKey } from '@/lib/locales'
import { formatMinutes, formatMinutesCompact } from '@/lib/minutes'
import { formatPlainNumber } from '@/lib/numbers'
import { segmentBoldMarkup } from '@/lib/projectedTotalCopy'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import { usePreferences } from '@/stores/preferences'
import type { MonthPlanModel } from '@/hooks/useMonthPlan'
import { monthWeeks, orderedWeekdays } from '@/lib/monthPlanner'
import PlanDaySlider from '@/components/assistant/PlanDaySlider'

const WEEKDAY_KEYS: readonly TranslationKey[] = [
  'availability.weekday.sun',
  'availability.weekday.mon',
  'availability.weekday.tue',
  'availability.weekday.wed',
  'availability.weekday.thu',
  'availability.weekday.fri',
  'availability.weekday.sat',
]

const CELL_HEIGHT = 36

type Props = {
  target: CalendarMonth
  plan: MonthPlanModel
  serviceDays: readonly number[]
  startOfWeek: number
  selectedDay: number | null
  onSelectDay: (day: number | null) => void
  onChangeDay: (day: number, minutes: number) => void
  testIDPrefix?: string
}

const MonthPlanCalendar = ({
  target,
  plan,
  serviceDays,
  startOfWeek,
  selectedDay,
  onSelectDay,
  onChangeDay,
  testIDPrefix,
}: Props) => {
  const theme = useTheme()
  const timeDisplayFormat = usePreferences((s) => s.timeDisplayFormat)
  const format = (minutes: number) =>
    formatMinutes(minutes, timeDisplayFormat).formatted
  const monthName = formatDisplay({ ...target, day: 1 }, 'MMMM')
  const weeks = monthWeeks(target, startOfWeek)
  const hasPlan = plan.plans.length > 0
  const hasExisting = plan.existingByDay.size > 0
  const hasMeetingDays = plan.meetingDays.length > 0
  const dateOf = (day: number) => moment({ ...target, day })
  const selectedMinutes =
    selectedDay === null ? 0 : (plan.proposedByDay.get(selectedDay) ?? 0)

  const status = (() => {
    if (plan.alreadyOnTrack) {
      return i18n.t('planMonth.status.onTrack', { month: monthName })
    }
    if (serviceDays.length === 0 && !hasPlan) {
      return i18n.t('planMonth.status.pickDays')
    }
    if (!hasPlan) {
      return i18n.t('planMonth.status.noDaysLeft', { month: monthName })
    }
    return i18n.t(
      plan.reachesGoal
        ? 'planMonth.status.reachesGoal'
        : 'planMonth.status.shortOfGoal',
      {
        projected: format(plan.projectedMinutes),
        goal: format(plan.goalMinutes),
      }
    )
  })()

  return (
    <Card style={{ gap: 14 }}>
      <GoalBar
        loggedMinutes={plan.loggedMinutes}
        plannedMinutes={plan.plannedMinutes}
        goalMinutes={plan.goalMinutes}
        size='md'
      />

      <View style={{ gap: 4 }}>
        <View
          style={{ flexDirection: 'row' }}
          accessibilityElementsHidden
          importantForAccessibility='no-hide-descendants'
        >
          {orderedWeekdays(startOfWeek).map((weekday) => (
            <Text
              key={weekday}
              numberOfLines={1}
              style={{
                flex: 1,
                textAlign: 'center',
                fontSize: theme.fontSize('xs'),
                fontFamily: theme.fonts.semiBold,
                color: serviceDays.includes(weekday)
                  ? theme.colors.accent
                  : theme.colors.textAlt,
              }}
            >
              {i18n.t(WEEKDAY_KEYS[weekday])}
            </Text>
          ))}
        </View>
        {weeks.map((week, row) => (
          <View key={row} style={{ flexDirection: 'row', gap: 4 }}>
            {week.map((cell, col) => {
              if (!cell) {
                return <View key={col} style={{ flex: 1 }} />
              }
              const proposedMinutes = plan.proposedByDay.get(cell.day)
              const existingMinutes = plan.existingByDay.get(cell.day)
              const isLogged = plan.loggedDays.has(cell.day)
              const isPast = plan.pastDays.has(cell.day)
              const isUnavailableDay = isLogged || isPast
              const isMeetingDay =
                !isUnavailableDay && plan.meetingDays.includes(cell.weekday)
              const isServiceDay =
                !isUnavailableDay && serviceDays.includes(cell.weekday)
              const editable =
                !isUnavailableDay &&
                !plan.alreadyOnTrack &&
                existingMinutes === undefined
              const isSelected = selectedDay === cell.day
              const displayMinutes = proposedMinutes ?? existingMinutes

              return (
                <PointerHover key={col} effect='highlight' enabled={editable}>
                  <Pressable
                    testID={
                      testIDPrefix
                        ? `${testIDPrefix}-day-${cell.day}`
                        : undefined
                    }
                    disabled={!editable}
                    onPress={() => {
                      Haptics.selection()
                      onSelectDay(isSelected ? null : cell.day)
                    }}
                    accessibilityRole='button'
                    accessibilityLabel={formatWeekdayMonthDayCompact(
                      dateOf(cell.day)
                    )}
                    accessibilityValue={
                      displayMinutes
                        ? { text: format(displayMinutes) }
                        : undefined
                    }
                    accessibilityState={{
                      selected: isSelected,
                      disabled: !editable,
                    }}
                    style={{
                      flex: 1,
                      height: CELL_HEIGHT,
                      borderRadius: theme.numbers.borderRadiusSm,
                      backgroundColor: isMeetingDay
                        ? theme.colors.warnTranslucent
                        : isServiceDay
                          ? theme.colors.accentTranslucent
                          : 'transparent',
                      alignItems: 'center',
                      justifyContent: 'center',
                      opacity: isUnavailableDay ? 0.35 : 1,
                    }}
                  >
                    {proposedMinutes ? (
                      <Animated.View
                        key={`${cell.day}-${proposedMinutes}`}
                        entering={ZoomIn.duration(220)}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          borderRadius: theme.numbers.borderRadiusSm,
                          backgroundColor: theme.colors.accent,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Text
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          style={{
                            fontSize: theme.fontSize('xs'),
                            fontFamily: theme.fonts.bold,
                            color: theme.colors.textInverse,
                          }}
                        >
                          {formatMinutesCompact(proposedMinutes)}
                        </Text>
                      </Animated.View>
                    ) : existingMinutes ? (
                      <View
                        style={{
                          position: 'absolute',
                          inset: 0,
                          borderRadius: theme.numbers.borderRadiusSm,
                          backgroundColor: theme.colors.backgroundLighter,
                          borderWidth: 1.5,
                          borderColor: theme.colors.accent,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Text
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          style={{
                            fontSize: theme.fontSize('xs'),
                            fontFamily: theme.fonts.semiBold,
                            color: theme.colors.accent,
                          }}
                        >
                          {formatMinutesCompact(existingMinutes)}
                        </Text>
                      </View>
                    ) : (
                      <Text
                        style={{
                          fontSize: theme.fontSize('xs'),
                          color: isMeetingDay
                            ? theme.colors.warnText
                            : theme.colors.textAlt,
                        }}
                      >
                        {formatPlainNumber(cell.day)}
                      </Text>
                    )}
                    {isSelected ? (
                      <View
                        pointerEvents='none'
                        style={{
                          position: 'absolute',
                          inset: -2,
                          borderRadius: theme.numbers.borderRadiusSm + 2,
                          borderWidth: 2,
                          borderColor: theme.colors.text,
                        }}
                      />
                    ) : null}
                  </Pressable>
                </PointerHover>
              )
            })}
          </View>
        ))}
      </View>

      {hasExisting || hasMeetingDays ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility='no-hide-descendants'
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
          }}
        >
          {hasPlan ? (
            <LegendPill
              label={i18n.t('planMonth.legend.new')}
              swatchStyle={{ backgroundColor: theme.colors.accent }}
            />
          ) : null}
          {hasExisting ? (
            <LegendPill
              label={i18n.t('planMonth.legend.scheduled')}
              swatchStyle={{
                backgroundColor: theme.colors.backgroundLighter,
                borderWidth: 1.5,
                borderColor: theme.colors.accent,
              }}
            />
          ) : null}
          {hasMeetingDays ? (
            <LegendPill
              label={i18n.t('scheduleCards.availability.legendMeeting')}
              swatchStyle={{ backgroundColor: theme.colors.warn }}
            />
          ) : null}
        </View>
      ) : null}

      {selectedDay !== null ? (
        <Animated.View entering={FadeIn.duration(180)} style={{ gap: 2 }}>
          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'baseline',
            }}
          >
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                fontFamily: theme.fonts.semiBold,
              }}
            >
              {formatWeekdayMonthDayCompact(dateOf(selectedDay))}
            </Text>
            <Text
              style={{
                fontSize: theme.fontSize('md'),
                fontFamily: theme.fonts.bold,
                color: selectedMinutes
                  ? theme.colors.accent
                  : theme.colors.textAlt,
              }}
            >
              {selectedMinutes
                ? format(selectedMinutes)
                : i18n.t('planMonth.editor.none')}
            </Text>
          </View>
          <PlanDaySlider
            key={selectedDay}
            minutes={selectedMinutes}
            onChange={(minutes) => onChangeDay(selectedDay, minutes)}
            accessibilityLabel={i18n.t('planMonth.editor.a11y', {
              date: formatWeekdayMonthDayCompact(dateOf(selectedDay)),
            })}
            accessibilityValueText={
              selectedMinutes
                ? format(selectedMinutes)
                : i18n.t('planMonth.editor.none')
            }
          />
        </Animated.View>
      ) : null}

      <Text
        style={{
          fontSize: theme.fontSize('sm'),
          color: theme.colors.text,
          lineHeight: theme.fontSize('sm') * 1.4,
        }}
      >
        {segmentBoldMarkup(status).map((segment, i) => (
          <Text
            key={i}
            style={{
              fontSize: theme.fontSize('sm'),
              fontFamily: segment.bold ? theme.fonts.bold : undefined,
            }}
          >
            {segment.text}
          </Text>
        ))}
        {hasPlan && selectedDay === null ? (
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {` ${i18n.t('planMonth.status.tapToEdit')}`}
          </Text>
        ) : null}
      </Text>
    </Card>
  )
}

const LegendPill = ({
  label,
  swatchStyle,
}: {
  label: string
  swatchStyle: {
    backgroundColor: string
    borderWidth?: number
    borderColor?: string
  }
}) => {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <View
        style={[
          {
            width: 9,
            height: 9,
            borderRadius: 3,
          },
          swatchStyle,
        ]}
      />
      <Text
        style={{
          fontSize: theme.fontSize('xs'),
          color: theme.colors.textAlt,
        }}
      >
        {label}
      </Text>
    </View>
  )
}

export default MonthPlanCalendar
