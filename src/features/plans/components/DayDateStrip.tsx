import { ChevronDown, ChevronUp } from 'lucide-react-native'
import moment from 'moment'
import { type ReactNode, useState } from 'react'
import { View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated'
import Button from '@/components/ui/Button'
import {
  ChevronBackwardIcon,
  ChevronForwardIcon,
} from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useReadableAccent from '@/hooks/useReadableAccent'
import useStartOfWeek from '@/hooks/useStartOfWeek'
import {
  formatDate,
  formatDisplay,
  formatWeekdayMonthDayCompact,
} from '@/lib/dates'
import i18n from '@/lib/locales'
import { localDayKey } from '@/lib/normalizeDate'

export default function DayDateStrip({
  date,
  today,
  onSelect,
  onToday,
  children,
}: {
  date: Date
  today: string
  onSelect: (date: Date) => void
  onToday: () => void
  children: ReactNode
}) {
  const { colors, fonts, fontSize } = useTheme()
  const accent = useReadableAccent()
  const startOfWeek = useStartOfWeek()
  const [month, setMonth] = useState<moment.Moment | null>(null)
  const expanded = month !== null
  const selected = moment(date).hour(12)
  const anchor = month ?? selected
  const lead = (anchor.day() - startOfWeek + 7) % 7
  const first = anchor.clone().subtract(lead, 'days')
  const rows = month ? Math.ceil((lead + month.daysInMonth()) / 7) : 1
  const toggle = () =>
    setMonth(expanded ? null : selected.clone().startOf('month').hour(12))
  const select = (day: moment.Moment) => {
    setMonth(null)
    onSelect(day.toDate())
  }
  const step = (offset: number) => {
    if (month) setMonth(month.clone().add(offset, 'month'))
    else select(selected.clone().add(offset, 'day'))
  }
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetY(expanded ? -14 : 14)
    .failOffsetX([-18, 18])
    .onStart(toggle)
  const grid = useAnimatedStyle(() => ({
    height: withTiming(rows * MIN_TOUCH_TARGET, { duration: 180 }),
  }))
  const arrow = (next: boolean) => (
    <IconButton
      icon={next ? ChevronForwardIcon : ChevronBackwardIcon}
      accessibilityLabel={
        month
          ? i18n.t(next ? 'nextMonth' : 'previousMonth')
          : i18n.t(next ? 'routeBuilder_nextDay' : 'routeBuilder_previousDay')
      }
      onPress={() => step(next ? 1 : -1)}
      size={20}
      style={{ padding: (MIN_TOUCH_TARGET - 20) / 2, borderRadius: 999 }}
    />
  )
  return (
    <>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 12,
          paddingTop: 4,
          gap: 2,
        }}
      >
        {arrow(false)}
        <Button
          testID='calendar-picker'
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          onPress={toggle}
          style={{
            flex: 1,
            minHeight: MIN_TOUCH_TARGET,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            borderRadius: 999,
          }}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              flexShrink: 1,
              fontFamily: fonts.bold,
              fontSize: fontSize('lg'),
            }}
          >
            {month
              ? formatDisplay(month, 'MMMM YYYY')
              : selected.isSame(today, 'year')
                ? formatWeekdayMonthDayCompact(selected)
                : formatDate(selected, { style: 'medium' })}
          </Text>
          <LucideIcon
            icon={expanded ? ChevronUp : ChevronDown}
            size={16}
            color={colors.textAlt}
          />
        </Button>
        {arrow(true)}
        <Button
          onPress={() => {
            setMonth(null)
            onToday()
          }}
          accessibilityLabel={i18n.t('today')}
          style={{
            paddingHorizontal: 10,
            minHeight: MIN_TOUCH_TARGET,
            justifyContent: 'center',
            maxWidth: '26%',
            borderRadius: 999,
          }}
        >
          <Text
            adjustsFontSizeToFit
            numberOfLines={1}
            style={{
              color: accent,
              fontFamily: fonts.semiBold,
              fontSize: fontSize('md'),
            }}
          >
            {i18n.t('today')}
          </Text>
        </Button>
        {children}
      </View>
      <GestureDetector gesture={pan}>
        <View
          testID='calendar-strip'
          style={{ paddingHorizontal: 10, paddingBottom: 6 }}
        >
          <View style={{ flexDirection: 'row' }}>
            {Array.from({ length: 7 }, (_, i) => (
              <Text
                key={i}
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  flex: 1,
                  textAlign: 'center',
                  fontSize: 11,
                  fontFamily: fonts.semiBold,
                  color: colors.textAlt,
                }}
              >
                {formatDisplay(
                  first.clone().add(i, 'days'),
                  'ddd'
                ).toLocaleUpperCase()}
              </Text>
            ))}
          </View>
          <Animated.View style={[{ overflow: 'hidden' }, grid]}>
            {Array.from({ length: rows }, (_, row) => (
              <View
                key={row}
                style={{ flexDirection: 'row', height: MIN_TOUCH_TARGET }}
              >
                {Array.from({ length: 7 }, (_, column) => {
                  const day = first.clone().add(row * 7 + column, 'days')
                  const key = localDayKey(day.toDate())
                  const active = day.isSame(selected, 'day')
                  const current = key === today
                  return (
                    <Button
                      key={key}
                      testID={'calendar-date-' + key}
                      accessibilityLabel={formatDisplay(day, 'dddd, LL')}
                      accessibilityState={{ selected: active }}
                      aria-pressed={active}
                      hitSlop={0}
                      noTransform
                      onPress={() => select(day)}
                      style={{
                        flex: 1,
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: 999,
                      }}
                    >
                      <View
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 17,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: active ? accent : 'transparent',
                          borderWidth: current && !active ? 1.5 : 0,
                          borderColor: accent,
                        }}
                      >
                        <Text
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          style={{
                            fontFamily:
                              active || current ? fonts.bold : fonts.regular,
                            fontSize: 16,
                            color: active
                              ? colors.textInverse
                              : current
                                ? accent
                                : day.month() === anchor.month()
                                  ? colors.text
                                  : colors.textAlt,
                          }}
                        >
                          {formatDisplay(day, 'D')}
                        </Text>
                      </View>
                    </Button>
                  )
                })}
              </View>
            ))}
          </Animated.View>
        </View>
      </GestureDetector>
    </>
  )
}
