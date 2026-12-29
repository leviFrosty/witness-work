import { memo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Check, Clock } from 'lucide-react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Button from '@/components/ui/Button'
import { ChevronBackwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useReadableAccent from '@/hooks/useReadableAccent'
import useTheme from '@/contexts/theme'
import { formatDisplay } from '@/lib/dates'
import { flowScrollX, isRtlLayout } from '@/lib/direction'
import i18n from '@/lib/locales'
import type { ScheduleDay } from '../lib/findTimeTogether'
import type { SchedulePanel } from './ScheduleToolbar'

type Props = {
  days: ScheduleDay[]
  day: ScheduleDay
  panel: SchedulePanel
  setPanel: (panel: SchedulePanel) => void
  changeDate: (key: string) => void
  close: () => void
  confirm: () => void
}

export function ScheduleGrip({
  label,
  expanded,
  onPress,
  up,
}: {
  label: string
  expanded?: boolean
  onPress: () => void
  up: boolean
}) {
  const { colors } = useTheme()
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetY(up ? -8 : 8)
    .onStart(onPress)
  return (
    <GestureDetector gesture={pan}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        onPress={onPress}
        hitSlop={up ? { top: 10 } : { bottom: 10 }}
        style={{ height: 22, justifyContent: 'center' }}
      >
        <View style={[styles.grip, { backgroundColor: colors.textAlt }]} />
      </Pressable>
    </GestureDetector>
  )
}

export default function ScheduleWeek({
  days,
  day,
  panel,
  setPanel,
  changeDate,
  close,
  confirm,
}: Props) {
  const { colors, fonts } = useTheme()
  const accent = useReadableAccent()
  const expanded = panel === 'date'
  const toggle = () => setPanel(expanded ? 'schedule' : 'date')
  const circle = [
    styles.circle,
    { backgroundColor: colors.card, borderColor: colors.border },
  ]
  return (
    <>
      <View style={[styles.row, styles.header]}>
        <View
          pointerEvents='none'
          style={{ position: 'absolute', top: 6, left: 0, right: 0 }}
        >
          <View
            style={{
              ...styles.grip,
              width: 60,
              backgroundColor: colors.textAlt,
            }}
          />
        </View>
        <Button
          style={circle}
          onPress={close}
          accessibilityRole='button'
          accessibilityLabel={i18n.t('close')}
        >
          <LucideIcon
            icon={ChevronBackwardIcon}
            size={28}
            color={colors.text}
          />
        </Button>
        <Button
          style={circle}
          testID='schedule-time'
          accessibilityRole='button'
          accessibilityLabel={i18n.t('buddies_chooseTime')}
          accessibilityState={{ expanded: panel === 'time' }}
          onPress={() => setPanel(panel === 'time' ? 'schedule' : 'time')}
        >
          <LucideIcon
            icon={Clock}
            size={22}
            color={panel === 'time' ? accent : colors.text}
          />
        </Button>
        <Button
          testID='find-time-date'
          style={styles.month}
          onPress={toggle}
          accessibilityRole='button'
          accessibilityState={{ expanded }}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{ fontFamily: fonts.semiBold, fontSize: 18 }}
          >
            {formatDisplay(day.day, 'MMMM')}
          </Text>
        </Button>
        <Button
          style={circle}
          onPress={confirm}
          accessibilityRole='button'
          accessibilityLabel={i18n.t('newPlan')}
          testID='find-time-new-plan'
        >
          <LucideIcon icon={Check} size={24} color={accent} />
        </Button>
      </View>
      <CalendarStrip
        days={days}
        day={day}
        expanded={expanded}
        changeDate={changeDate}
        setPanel={setPanel}
      />
    </>
  )
}

const CalendarStrip = memo(function CalendarStrip({
  days,
  day,
  expanded,
  changeDate,
  setPanel,
}: Pick<Props, 'days' | 'day' | 'changeDate' | 'setPanel'> & {
  expanded: boolean
}) {
  const { colors, fonts } = useTheme()
  const accent = useReadableAccent()
  const [width, setWidth] = useState(0)
  const scroll = useRef<ScrollView>(null)
  const first = days[0].day.clone().startOf('week')
  const offset = days[0].day.diff(first, 'days')
  const selected = days.indexOf(day) + offset
  const page = Math.floor(selected / 7)
  const pages = Math.ceil((offset + days.length) / 7)
  const toggle = () => setPanel(expanded ? 'schedule' : 'date')
  const week = (index: number) => (
    <View
      key={index}
      style={[styles.row, { width, height: expanded ? 48 : 45 }]}
    >
      {Array.from({ length: 7 }, (_, i) => {
        const n = index * 7 + i
        const date = first.clone().add(n, 'days')
        const entry = days[n - offset]
        const active = n === selected
        const month = date.date() === 1 && !active
        const color = active
          ? colors.textInverse
          : entry && (expanded || date.month() === day.day.month())
            ? colors.text
            : colors.textAlt
        return (
          <Pressable
            key={i}
            disabled={!entry}
            accessible={!!entry}
            accessibilityRole='button'
            accessibilityState={{ selected: active }}
            accessibilityLabel={[
              formatDisplay(date, 'dddd, LL'),
              entry?.match && i18n.t('buddies_plansOverlap'),
            ]
              .filter(Boolean)
              .join(', ')}
            testID={entry ? 'schedule-day-' + entry.key : undefined}
            onPress={() => changeDate(entry.key)}
            style={[
              styles.day,
              date.month() !== day.day.month() && {
                backgroundColor: colors.card,
              },
            ]}
          >
            <View
              style={[styles.number, active && { backgroundColor: accent }]}
            >
              {month && (
                <Text style={[styles.small, { color }]}>
                  {formatDisplay(date, 'MMM')}
                </Text>
              )}
              <Text
                style={{
                  fontFamily: active ? fonts.semiBold : fonts.regular,
                  fontSize: 16,
                  color,
                }}
              >
                {formatDisplay(date, 'D')}
              </Text>
              {month && date.month() === 0 && (
                <Text style={[styles.small, { color }]}>
                  {formatDisplay(date, 'YYYY')}
                </Text>
              )}
            </View>
            {expanded && entry?.match && (
              <View style={[styles.dot, { backgroundColor: accent }]} />
            )}
          </Pressable>
        )
      })}
    </View>
  )
  return (
    <View
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ maxHeight: '60%' }}
    >
      <View style={[styles.row, { height: 26, backgroundColor: colors.card }]}>
        {Array.from({ length: 7 }, (_, i) => (
          <Text
            key={i}
            style={[
              styles.small,
              { flex: 1, textAlign: 'center', color: colors.textAlt },
            ]}
          >
            {Array.from(formatDisplay(first.clone().add(i, 'days'), 'dd'))[0]}
          </Text>
        ))}
      </View>
      {width > 0 && (
        <ScrollView
          key={expanded ? 'month' : 'week'}
          ref={scroll}
          horizontal={!expanded}
          pagingEnabled={!expanded}
          showsHorizontalScrollIndicator={false}
          style={{ flexGrow: 0, flexShrink: 1 }}
          onContentSizeChange={() =>
            scroll.current?.scrollTo(
              expanded
                ? { y: Math.max(0, page - 2) * 48, animated: false }
                : { x: page * width, animated: false }
            )
          }
          onMomentumScrollEnd={(e) => {
            if (expanded) return
            const x = flowScrollX(
              e.nativeEvent.contentOffset.x,
              pages * width,
              width,
              isRtlLayout()
            )
            const target = Math.round(x / width)
            if (target === page) return
            const next = target * 7 + (selected % 7) - offset
            changeDate(days[Math.max(0, Math.min(days.length - 1, next))].key)
          }}
        >
          {Array.from({ length: pages }, (_, i) => week(i))}
        </ScrollView>
      )}
      <ScheduleGrip
        label={i18n.t('buddies_chooseDate')}
        expanded={expanded}
        onPress={toggle}
        up={expanded}
      />
    </View>
  )
})

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  header: { height: 74, paddingTop: 10, paddingHorizontal: 20, gap: 12 },
  circle: {
    width: 44,
    height: 44,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  month: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  day: {
    flex: 1,
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  number: {
    height: 36,
    width: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  small: { fontSize: 11 },
  dot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    position: 'absolute',
    bottom: 1,
  },
  grip: {
    width: 36,
    height: 4,
    borderRadius: 2,
    opacity: 0.65,
    alignSelf: 'center',
  },
})
