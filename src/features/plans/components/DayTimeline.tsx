import { type RefObject, useLayoutEffect, useRef } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  useReducedMotion,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useReadableAccent from '@/hooks/useReadableAccent'
import { formatStartTime } from '@/lib/dates'
import { alignText, forwardSign } from '@/lib/direction'
import { DAY_MINUTES } from '../lib/planTime'
import { layoutDay, type CalendarEntry } from '../lib/calendarEntries'
import ScheduleEntry from './ScheduleEntry'

const HOUR = 60
const SCALE = HOUR / 60
const GUTTER = 64
const hours = Array.from({ length: 24 }, (_, i) => i)

export const timelineOffset = (minutes: number) =>
  Math.max(0, minutes - 30) * SCALE

export default function DayTimeline({
  day,
  onCreatePlan,
  onStep,
  scroll,
  entries,
  current,
  bottomInset,
}: {
  day: string
  onCreatePlan: (minute: number) => void
  onStep: (days: number) => void
  scroll: RefObject<ScrollView | null>
  entries: CalendarEntry[]
  current?: number
  bottomInset: number
}) {
  const { colors } = useTheme()
  const accent = useReadableAccent()
  const { anytime, blocks } = layoutDay(entries, (MIN_TOUCH_TARGET + 4) / SCALE)
  const first =
    blocks.find((b) => current === undefined || b.s + b.m > current) ??
    blocks[0]
  const start = timelineOffset(first?.s ?? current ?? 9 * 60)
  const positioned = useRef<string | null>(null)
  const preserve = useRef(false)
  const position = () => {
    if (positioned.current === day) return
    if (!preserve.current)
      scroll.current?.scrollTo({ y: start, animated: false })
    positioned.current = day
    preserve.current = false
  }
  useLayoutEffect(() => {
    if (positioned.current) position()
  })
  const step = (days: number) => {
    preserve.current = true
    onStep(days)
  }
  const motion = useSharedValue(0)
  const reduceMotion = useReducedMotion()
  const direction = forwardSign()
  const createPlan = Gesture.LongPress()
    .runOnJS(true)
    .onStart(({ y }) => onCreatePlan(y / SCALE))
  const swipe = Gesture.Pan()
    .activeOffsetX([-18, 18])
    .failOffsetY([-12, 12])
    .maxPointers(1)
    .onUpdate(({ translationX }) => {
      if (!reduceMotion)
        motion.set(Math.max(-52, Math.min(52, translationX * 0.35)))
    })
    .onEnd(({ translationX, velocityX }) => {
      if (
        Math.abs(translationX) >= 52 ||
        (Math.abs(translationX) >= 24 && Math.abs(velocityX) >= 550)
      )
        scheduleOnRN(step, translationX < 0 ? direction : -direction)
    })
    .onFinalize(() => {
      motion.set(withTiming(0, { duration: 150 }))
    })
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: motion.get() }],
  }))
  return (
    <>
      {anytime.length > 0 && (
        <ScrollView
          horizontal
          style={{ flexGrow: 0, flexShrink: 0 }}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingBottom: 10,
            gap: 8,
          }}
          showsHorizontalScrollIndicator={false}
        >
          {anytime.map((entry) => (
            <ScheduleEntry key={entry.key} entry={entry} />
          ))}
        </ScrollView>
      )}
      <GestureDetector gesture={swipe} touchAction='pan-y'>
        <Animated.View style={[{ flex: 1 }, style]}>
          <ScrollView
            ref={scroll}
            testID='calendar-hours'
            scrollsToTop={false}
            style={{
              flex: 1,
              backgroundColor: colors.card,
              borderTopStartRadius: 20,
              borderTopEndRadius: 20,
            }}
            onContentSizeChange={position}
            contentContainerStyle={{
              paddingTop: 20,
              paddingBottom: bottomInset + MIN_TOUCH_TARGET,
            }}
          >
            <View style={{ height: DAY_MINUTES * SCALE }}>
              {hours.map((hour) => (
                <View
                  key={hour}
                  style={{
                    position: 'absolute',
                    top: hour * HOUR,
                    start: 0,
                    end: 0,
                    height: HOUR,
                  }}
                >
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={{
                      position: 'absolute',
                      width: GUTTER,
                      top: -8,
                      paddingHorizontal: 7,
                      textAlign: alignText('end'),
                      fontSize: 12,
                      color: colors.textAlt,
                      opacity:
                        current !== undefined &&
                        Math.abs(hour * 60 - current) < 18
                          ? 0
                          : 1,
                    }}
                  >
                    {formatStartTime(hour * 60).replace(':00', '')}
                  </Text>
                  <View
                    style={{
                      marginStart: GUTTER,
                      height: HOUR / 2,
                      borderTopWidth: 1,
                      borderColor: colors.border,
                    }}
                  />
                  <View
                    style={{
                      marginStart: GUTTER,
                      borderTopWidth: 1,
                      borderColor: colors.border,
                      borderStyle: 'dashed',
                    }}
                  />
                </View>
              ))}
              <View
                style={{
                  marginStart: GUTTER,
                  marginEnd: 6,
                  flex: 1,
                  borderStartWidth: 1,
                  borderColor: colors.border,
                }}
              >
                <GestureDetector gesture={createPlan} touchAction='pan-y'>
                  <View style={StyleSheet.absoluteFill} />
                </GestureDetector>
                {blocks.map(({ entry, s, m, column, columns }) => (
                  <View
                    key={entry.key}
                    style={{
                      position: 'absolute',
                      top: s * SCALE,
                      height: m * SCALE,
                      start: `${(column * 100) / columns}%`,
                      width: `${100 / columns}%`,
                      paddingHorizontal: 2,
                    }}
                  >
                    <ScheduleEntry entry={entry} height={m * SCALE} />
                  </View>
                ))}
              </View>
              {current !== undefined && (
                <View
                  pointerEvents='none'
                  style={{
                    position: 'absolute',
                    top: current * SCALE,
                    start: 0,
                    end: 0,
                    flexDirection: 'row',
                    alignItems: 'center',
                    height: 16,
                    marginTop: -8,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={{
                      width: GUTTER,
                      paddingHorizontal: 6,
                      textAlign: alignText('end'),
                      color: accent,
                      fontSize: 12,
                    }}
                  >
                    {formatStartTime(current)}
                  </Text>
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: accent,
                    }}
                  />
                  <View
                    style={{ flex: 1, height: 1, backgroundColor: accent }}
                  />
                </View>
              )}
            </View>
          </ScrollView>
        </Animated.View>
      </GestureDetector>
    </>
  )
}
