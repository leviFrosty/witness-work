import { useRef } from 'react'
import { Pressable, ScrollView, Switch, View } from 'react-native'
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  Send,
  SlidersHorizontal,
  X,
} from 'lucide-react-native'
import { ArrowForwardIcon } from '@/components/ui/DirectionalIcon'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import DateTimePicker from '@/components/ui/DateTimePicker'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import Text from '@/components/ui/MyText'
import useReadableAccent from '@/hooks/useReadableAccent'
import useTheme from '@/contexts/theme'
import {
  formatDisplay,
  formatStartTime,
  formatWeekdayMonthDayCompact,
} from '@/lib/dates'
import i18n from '@/lib/locales'
import { atMinutesOfDay } from '@/lib/normalizeDate'
import {
  DAY_MINUTES,
  type ScheduleDay,
  type PlanTime,
} from '../lib/findTimeTogether'

export type SchedulePanel = 'date' | 'people' | 'time' | 'schedule'
const row = { flexDirection: 'row', alignItems: 'center' } as const
const action = {
  ...row,
  minHeight: MIN_TOUCH_TARGET,
  paddingHorizontal: 14,
  gap: 8,
}
const weekHeight = MIN_TOUCH_TARGET

export function ScheduleDates({
  days,
  selected,
  pick,
}: {
  days: ScheduleDay[]
  selected: ScheduleDay
  pick: (key: string) => void
}) {
  const first = days[0].day.clone().startOf('week')
  const offset = days[0].day.diff(first, 'days')
  const calendar = useRef<ScrollView>(null)
  const start = Math.max(
    0,
    Math.floor((days.indexOf(selected) + offset) / 7) - 2
  )
  const { colors } = useTheme()
  const accent = useReadableAccent()
  const color = selected.match ? accent : colors.textAlt
  return (
    <View
      style={{
        width: '100%',
        maxWidth: 480,
        alignSelf: 'center',
        flexShrink: 1,
        paddingHorizontal: inputLayout.horizontalPadding,
        paddingBottom: inputLayout.horizontalPadding,
      }}
    >
      <View style={{ ...row, height: 28 }}>
        {Array.from({ length: 7 }, (_, i) => (
          <Text
            key={i}
            style={{
              flex: 1,
              fontSize: 11,
              textAlign: 'center',
              color: colors.textAlt,
            }}
          >
            {Array.from(formatDisplay(first.clone().add(i, 'days'), 'dd'))[0]}
          </Text>
        ))}
      </View>
      <ScrollView
        ref={calendar}
        style={{ height: weekHeight * 5, flexShrink: 1 }}
        onLayout={() =>
          calendar.current?.scrollTo({ y: start * weekHeight, animated: false })
        }
        contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap' }}
      >
        {Array.from({ length: offset }, (_, i) => (
          <View key={i} style={{ width: '14.28%', height: weekHeight }} />
        ))}
        {days.map(({ key, day, match, hasBuddyPlan }, i) => {
          const active = selected.key === key
          return (
            <Pressable
              key={key}
              testID={'schedule-day-' + key}
              accessibilityRole='button'
              accessibilityState={{ selected: active }}
              accessibilityLabel={[
                formatDisplay(day, 'dddd, LL'),
                match && i18n.t('buddies_plansOverlap'),
              ]
                .filter(Boolean)
                .join(', ')}
              onPress={() => pick(key)}
              style={{
                width: '14.28%',
                height: weekHeight,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <View
                style={{
                  width: 36,
                  maxWidth: '100%',
                  height: 36,
                  borderRadius: 999,
                  justifyContent: 'center',
                  alignItems: 'center',
                  backgroundColor: active
                    ? color
                    : match
                      ? colors.accentBubble
                      : hasBuddyPlan
                        ? colors.border
                        : undefined,
                }}
              >
                {(!i || day.date() === 1) && (
                  <Text
                    style={{
                      fontSize: 10,
                      color: active ? colors.textInverse : colors.text,
                    }}
                  >
                    {formatDisplay(day, 'MMM')}
                  </Text>
                )}
                <Text
                  style={{
                    fontSize: 12,
                    color: active ? colors.textInverse : colors.text,
                  }}
                >
                  {formatDisplay(day, 'D')}
                </Text>
              </View>
            </Pressable>
          )
        })}
      </ScrollView>
      <View
        style={{
          backgroundColor: color,
          marginTop: 8,
          borderRadius: 999,
          minHeight: 36,
          justifyContent: 'center',
          paddingHorizontal: inputLayout.horizontalPadding,
          paddingVertical: 6,
        }}
      >
        <Text
          style={{
            color: colors.textInverse,
            textAlign: 'center',
            fontSize: 12,
          }}
        >
          {i18n.t(
            selected.match
              ? 'buddies_scheduleAvailableDay'
              : 'buddies_scheduleDates'
          )}
        </Text>
      </View>
    </View>
  )
}
type ToolbarProps = {
  ios: boolean
  day: ScheduleDay
  time: PlanTime
  wide: boolean
  panel: SchedulePanel
  setPanel: (panel: SchedulePanel) => void
  changeTime: (time: PlanTime) => void
  onAnytime: () => void
  showMine: () => void
  close: () => void
  confirm: () => void
  anytime: boolean
  setAnytime: (value: boolean) => void
}
export function ScheduleToolbar({
  ios,
  day,
  time,
  wide,
  panel,
  setPanel,
  changeTime,
  onAnytime,
  showMine,
  close,
  confirm,
  anytime,
  setAnytime,
}: ToolbarProps) {
  const { fonts, colors } = useTheme()
  const calendar = panel === 'date'
  const toggleDate = () => setPanel(calendar ? 'schedule' : 'date')
  const toggleTime = () =>
    setPanel(panel === 'time' || calendar ? 'schedule' : 'time')
  const start = formatStartTime(time.s)
  const end = formatStartTime(time.s + time.m)
  const range = i18n.t('planDetails_timeRange', { start, end })
  const tab = {
    minHeight: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 2,
    flex: 1,
  } as const
  const color = colors.text
  const accent = useReadableAccent()
  const bar = { borderBottomWidth: 1, borderColor: colors.border }
  return (
    <>
      {ios ? null : wide ? (
        <>
          <View
            style={{
              ...row,
              backgroundColor: colors.backgroundLighter,
              paddingHorizontal: 8,
            }}
          >
            <Pressable
              style={action}
              accessibilityRole='button'
              onPress={confirm}
            >
              <Text style={{ fontSize: 14 }}>{i18n.t('plan')}</Text>
            </Pressable>
            <Pressable
              style={{ ...action, borderBottomWidth: 3, borderColor: accent }}
              accessibilityRole='button'
              onPress={() => setPanel('schedule')}
            >
              <Text style={{ fontSize: 14, fontFamily: fonts.semiBold }}>
                {i18n.t('buddies_scheduleAssistant')}
              </Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            <Pressable
              style={action}
              accessibilityRole='button'
              accessibilityLabel={i18n.t('close')}
              onPress={close}
            >
              <LucideIcon icon={X} size={18} color={color} />
            </Pressable>
          </View>
          <Button
            style={{
              ...action,
              alignSelf: 'flex-start',
              marginHorizontal: inputLayout.horizontalPadding,
              marginTop: 12,
              borderRadius: 999,
              backgroundColor: colors.backgroundLighter,
            }}
            onPress={() => setPanel(panel === 'time' ? 'schedule' : 'time')}
            accessibilityRole='button'
            accessibilityState={{ expanded: panel === 'time' }}
          >
            <LucideIcon icon={SlidersHorizontal} size={14} color={color} />
            <Text style={{ fontSize: 14 }}>{i18n.t('options')}</Text>
            <LucideIcon icon={ChevronDown} size={14} color={color} />
          </Button>
          <View
            style={{
              ...row,
              ...bar,
              flexWrap: 'wrap',
              paddingVertical: 12,
              paddingHorizontal: inputLayout.horizontalPadding,
              gap: 12,
            }}
          >
            <View
              style={{
                ...row,
                backgroundColor: accent,
                borderRadius: 999,
                overflow: 'hidden',
              }}
            >
              <Pressable
                accessibilityRole='button'
                testID={calendar ? 'schedule-done' : 'find-time-new-plan'}
                style={action}
                onPress={confirm}
              >
                <LucideIcon icon={Send} color={colors.textInverse} size={16} />
                <Text style={{ fontSize: 14, color: colors.textInverse }}>
                  {i18n.t(calendar ? 'done' : 'newPlan')}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole='button'
                accessibilityLabel={i18n.t('buddies_usePlan')}
                onPress={showMine}
                style={{
                  ...action,
                  borderStartColor: colors.textInverse + '55',
                  borderStartWidth: 1,
                }}
              >
                <LucideIcon
                  icon={ChevronDown}
                  size={16}
                  color={colors.textInverse}
                />
              </Pressable>
            </View>
            <Pressable
              accessibilityRole='button'
              testID='find-time-date'
              onPress={toggleDate}
              style={{ ...action, gap: 16 }}
            >
              <LucideIcon icon={Clock} size={16} color={color} />
              <Text style={{ fontSize: 14 }}>
                {formatDisplay(day.day, 'l')}
              </Text>
              <LucideIcon icon={Calendar} size={16} color={color} />
            </Pressable>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={range}
              testID='schedule-time'
              disabled={anytime}
              onPress={toggleTime}
              style={{ ...action, opacity: anytime ? 0.4 : 1 }}
            >
              <Text style={{ fontSize: 14 }}>{start}</Text>
              <LucideIcon icon={ChevronDown} size={16} color={color} />
              <LucideIcon icon={ArrowForwardIcon} size={14} color={color} />
              <Text style={{ fontSize: 14 }}>{end}</Text>
              <LucideIcon icon={ChevronDown} size={16} color={color} />
            </Pressable>
            <Text style={{ fontSize: 14 }}>{i18n.t('planAnytime')}</Text>
            <Switch
              accessibilityLabel={i18n.t('planAnytime')}
              trackColor={{ true: accent, false: colors.border }}
              value={anytime}
              onValueChange={(v) => {
                setAnytime(v)
                setPanel('schedule')
              }}
            />
          </View>
        </>
      ) : (
        <View
          style={{
            ...row,
            ...bar,
            boxShadow: '0 1px 3px #0002',
            zIndex: 1,
            backgroundColor: colors.card,
          }}
        >
          <Pressable
            accessibilityRole='button'
            testID='find-time-date'
            onPress={toggleDate}
            style={{
              ...tab,
              borderColor: calendar ? accent : 'transparent',
            }}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={{
                fontFamily: fonts.medium,
                fontSize: 12,
                color: calendar ? accent : colors.textAlt,
              }}
            >
              {formatWeekdayMonthDayCompact(day.day)}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole='button'
            testID='schedule-time'
            accessibilityLabel={range}
            onPress={toggleTime}
            style={{
              ...tab,
              borderColor: calendar ? 'transparent' : accent,
            }}
          >
            <Text
              style={{
                fontFamily: fonts.medium,
                fontSize: 12,
                color: calendar ? colors.textAlt : accent,
              }}
            >
              {start}
            </Text>
          </Pressable>
          <View
            style={{ flex: 1, alignItems: 'flex-end', paddingHorizontal: 6 }}
          >
            {!calendar && (
              <Pressable
                accessibilityRole='button'
                accessibilityLabel={i18n.t('buddies_scheduleEnd')}
                onPress={toggleTime}
                style={{
                  width: MIN_TOUCH_TARGET,
                  minHeight: MIN_TOUCH_TARGET,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <LucideIcon icon={ChevronUp} color={colors.textAlt} size={12} />
                <Text style={{ fontSize: 11, color: colors.textAlt }}>
                  {Math.floor(time.m / 60)
                    .toString()
                    .padStart(2, '0') +
                    ':' +
                    (time.m % 60).toString().padStart(2, '0')}
                </Text>
                <LucideIcon
                  icon={ChevronDown}
                  color={colors.textAlt}
                  size={12}
                />
              </Pressable>
            )}
          </View>
        </View>
      )}
      {panel === 'time' && (
        <View
          style={{
            ...bar,
            padding: 10,
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 12,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {(['start', 'end'] as const).map((part) => (
            <View key={part} style={{ gap: 5 }}>
              <Text style={{ fontSize: 13, color: colors.textAlt }}>
                {i18n.t(
                  part === 'start'
                    ? 'planForm_startTime'
                    : 'buddies_scheduleEnd'
                )}
              </Text>
              <DateTimePicker
                iOSMode='time'
                value={atMinutesOfDay(
                  day.day,
                  part === 'start' ? time.s : time.s + time.m
                ).toDate()}
                onChange={(_, picked) => {
                  if (!picked) return
                  const minute = picked.getHours() * 60 + picked.getMinutes()
                  if (part === 'start')
                    changeTime({
                      s: minute,
                      m: Math.min(time.m, DAY_MINUTES - minute),
                    })
                  else if ((minute || DAY_MINUTES) > time.s)
                    changeTime({
                      s: time.s,
                      m: (minute || DAY_MINUTES) - time.s,
                    })
                }}
              />
            </View>
          ))}
          {!wide && (
            <Button
              onPress={onAnytime}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Text style={{ color: accent }}>{i18n.t('planAnytime')}</Text>
            </Button>
          )}
        </View>
      )}
    </>
  )
}
