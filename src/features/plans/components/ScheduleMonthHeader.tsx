import { perf } from '@/lib/perf'
import moment from 'moment'
import { View } from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import {
  monthOrdinal,
  type ScheduleMonthRow,
} from '@/features/plans/lib/scheduleRows'
import { formatDisplay } from '@/lib/dates'

export const MONTH_HEADER_HEIGHT = 48

const NAME_FONT_SCALE_CAP = 1.35
const DIMMED_OPACITY = 0.5
const DIM_DURATION = 220

export default function ScheduleMonthHeader({
  row,
  focusedOrdinal,
}: {
  row: ScheduleMonthRow
  focusedOrdinal?: SharedValue<number>
}) {
  perf.count('render:ScheduleMonthHeader')
  const theme = useTheme()
  const start = `${(row.column / 7) * 100}%` as const
  const date = moment({ year: row.month.year, month: row.month.month, day: 1 })
  const targetOrdinal = monthOrdinal(row.month)

  const opacity = useSharedValue(-1)
  useAnimatedReaction(
    () => (focusedOrdinal ? focusedOrdinal.value === targetOrdinal : true),
    (focused, previous) => {
      if (!focusedOrdinal || previous === null || focused === previous) return
      if (opacity.value < 0) opacity.value = previous ? 1 : DIMMED_OPACITY
      opacity.value = withTiming(focused ? 1 : DIMMED_OPACITY, {
        duration: DIM_DURATION,
      })
    }
  )
  const animatedOpacity = useAnimatedStyle(() => {
    if (!focusedOrdinal) return { opacity: 1 }
    return {
      opacity:
        opacity.value >= 0
          ? opacity.value
          : focusedOrdinal.value === targetOrdinal
            ? 1
            : DIMMED_OPACITY,
    }
  })

  return (
    <Animated.View
      style={[
        { height: MONTH_HEADER_HEIGHT, justifyContent: 'flex-end' },
        animatedOpacity,
      ]}
    >
      <View style={{ flexDirection: 'row', paddingBottom: 4 }}>
        <View style={{ width: start, flexShrink: 1 }} />
        <Text
          accessibilityRole='header'
          numberOfLines={1}
          maxFontSizeMultiplier={NAME_FONT_SCALE_CAP}
          style={{
            flexShrink: 0,
            paddingHorizontal: 8,
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize('lg'),
            color: theme.colors.text,
          }}
        >
          {formatDisplay(date, row.month.month === 0 ? 'MMM YYYY' : 'MMM')}
        </Text>
      </View>
    </Animated.View>
  )
}
