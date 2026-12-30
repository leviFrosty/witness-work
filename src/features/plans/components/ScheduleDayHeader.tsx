import { ChevronDown, ChevronUp } from 'lucide-react-native'
import moment from 'moment'
import { type ReactNode, useEffect, useState } from 'react'
import { type StyleProp, type ViewStyle, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated'
import RootHeader from '@/components/RootHeader'
import Button from '@/components/ui/Button'
import {
  BulletListIcon,
  ChevronBackwardIcon,
  ChevronForwardIcon,
} from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerTooltip from '@/components/ui/PointerTooltip'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useLocalDay from '@/hooks/useLocalDay'
import useReadableAccent from '@/hooks/useReadableAccent'
import useStartOfWeek from '@/hooks/useStartOfWeek'
import { formatDisplay } from '@/lib/dates'
import { forwardSign } from '@/lib/direction'
import i18n from '@/lib/locales'
import { localDayKey } from '@/lib/normalizeDate'

export default function ScheduleDayHeader({
  date,
  onDetails,
  contentStyle,
  onSelect,
  onToday,
  children,
}: {
  date: Date
  onDetails?: () => void
  contentStyle: StyleProp<ViewStyle>
  onSelect: (date: Date) => void
  onToday: () => void
  children: ReactNode
}) {
  const { colors, fonts, fontSize } = useTheme()
  const today = useLocalDay()
  const accent = useReadableAccent()
  const startOfWeek = useStartOfWeek()
  const [month, setMonth] = useState<moment.Moment | null>(null)
  useEffect(() => setMonth(null), [date])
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
    if (day.isSame(today, 'day')) onToday()
    else onSelect(day.toDate())
  }
  const move = (offset: number) => {
    if (month) setMonth(month.clone().add(offset, 'month'))
    else onSelect(selected.clone().add(offset, 'week').toDate())
  }
  const expand = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetY(expanded ? -14 : 14)
    .failOffsetX([-18, 18])
    .onStart(toggle)
  const swipe = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-18, 18])
    .failOffsetY([-12, 12])
    .onEnd(({ translationX }) => {
      if (Math.abs(translationX) >= 44)
        move(translationX < 0 ? forwardSign() : -forwardSign())
    })
  const grid = useAnimatedStyle(() => ({
    height: withTiming(rows * MIN_TOUCH_TARGET, { duration: 180 }),
  }))
  const showToday =
    !expanded &&
    !moment(today).isBetween(first, first.clone().add(6, 'days'), 'day', '[]')
  const title = formatDisplay(
    anchor,
    expanded || !anchor.isSame(today, 'year') ? 'MMMM YYYY' : 'MMMM'
  )
  const monthButton = (next: boolean) => {
    const label = i18n.t(next ? 'nextMonth' : 'previousMonth')
    return (
      <PointerTooltip label={label}>
        <IconButton
          icon={next ? ChevronForwardIcon : ChevronBackwardIcon}
          accessibilityLabel={label}
          onPress={() => move(next ? 1 : -1)}
          size={21}
          style={{
            padding: (MIN_TOUCH_TARGET - 21) / 2,
            borderRadius: 999,
          }}
        />
      </PointerTooltip>
    )
  }
  return (
    <RootHeader
      contentStyle={contentStyle}
      title={
        <Button
          testID='calendar-picker'
          accessibilityLabel={title}
          accessibilityState={{ expanded }}
          aria-expanded={expanded}
          onPress={toggle}
          hitSlop={0}
          style={{
            alignSelf: 'flex-start',
            maxWidth: '100%',
            minHeight: MIN_TOUCH_TARGET,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            borderRadius: 12,
          }}
        >
          <Text
            accessibilityRole='header'
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
            style={{
              flexShrink: 1,
              fontFamily: fonts.bold,
              fontSize: fontSize('2xl'),
            }}
          >
            {title}
          </Text>
          <LucideIcon
            icon={expanded ? ChevronUp : ChevronDown}
            size={18}
            color={colors.textAlt}
          />
        </Button>
      }
      actions={
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: expanded ? 0 : 8,
          }}
        >
          {expanded ? (
            <>
              {monthButton(false)}
              {monthButton(true)}
            </>
          ) : (
            <>
              {showToday && (
                <Button
                  accessibilityLabel={i18n.t('today')}
                  onPress={onToday}
                  style={{
                    minHeight: MIN_TOUCH_TARGET,
                    minWidth: MIN_TOUCH_TARGET,
                    maxWidth: 100,
                    alignItems: 'center',
                    justifyContent: 'center',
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
              )}
              {onDetails && (
                <PointerTooltip label={i18n.t('schedule_dayDetails')}>
                  <IconButton
                    icon={BulletListIcon}
                    accessibilityLabel={i18n.t('schedule_dayDetails')}
                    testID='calendar-day-details'
                    onPress={onDetails}
                    size={22}
                    color={accent}
                    style={{
                      padding: (MIN_TOUCH_TARGET - 22) / 2,
                      borderRadius: 999,
                      backgroundColor: colors.accentTranslucent,
                    }}
                  />
                </PointerTooltip>
              )}
            </>
          )}
        </View>
      }
    >
      {children}
      <GestureDetector gesture={Gesture.Race(expand, swipe)}>
        <View
          testID='calendar-strip'
          style={[
            {
              width: '100%',
              alignSelf: 'center',
              paddingTop: 6,
              paddingBottom: 6,
            },
            contentStyle,
            { paddingHorizontal: onDetails ? 12 : 0 },
          ]}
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
                      accessibilityLabel={[
                        current && i18n.t('today'),
                        formatDisplay(day, 'dddd, LL'),
                      ]
                        .filter(Boolean)
                        .join(', ')}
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
    </RootHeader>
  )
}
