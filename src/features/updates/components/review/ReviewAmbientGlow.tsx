import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated'
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg'

interface Props {
  width: number
  height: number
  isDark: boolean
  reduceMotion: boolean
}

const ReviewAmbientGlow = ({ width, height, isDark, reduceMotion }: Props) => {
  const breathe = useSharedValue(0)

  useEffect(() => {
    if (reduceMotion) {
      breathe.value = 0
      return
    }
    breathe.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 3600, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 3600, easing: Easing.inOut(Easing.sin) })
      ),
      -1,
      false
    )
  }, [breathe, reduceMotion])

  const shimmerStyle = useAnimatedStyle(() => ({
    opacity: 0.88 + breathe.value * 0.12,
    transform: [{ scale: 1 + breathe.value * 0.035 }],
  }))

  if (width <= 0 || height <= 0) return null

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents='none'>
      <Animated.View style={[StyleSheet.absoluteFill, shimmerStyle]}>
        <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
          <Defs>
            <RadialGradient
              id='reviewGlowPrimary'
              cx='50%'
              cy='88%'
              rx='86%'
              ry='48%'
              fx='50%'
              fy='90%'
            >
              <Stop
                offset='0%'
                stopColor={isDark ? '#F5A623' : '#F59E0B'}
                stopOpacity={isDark ? 0.62 : 0.26}
              />
              <Stop
                offset='38%'
                stopColor={isDark ? '#C26714' : '#FBBF24'}
                stopOpacity={isDark ? 0.4 : 0.15}
              />
              <Stop
                offset='72%'
                stopColor={isDark ? '#5C2C08' : '#FDE68A'}
                stopOpacity={isDark ? 0.16 : 0.05}
              />
              <Stop
                offset='100%'
                stopColor={isDark ? '#060708' : '#FAFAF8'}
                stopOpacity={0}
              />
            </RadialGradient>
            <RadialGradient
              id='reviewGlowAccent'
              cx='24%'
              cy='82%'
              rx='56%'
              ry='34%'
              fx='24%'
              fy='82%'
            >
              <Stop
                offset='0%'
                stopColor={isDark ? '#FFD07A' : '#F59E0B'}
                stopOpacity={isDark ? 0.3 : 0.13}
              />
              <Stop
                offset='100%'
                stopColor={isDark ? '#060708' : '#FAFAF8'}
                stopOpacity={0}
              />
            </RadialGradient>
          </Defs>
          <Rect
            x={0}
            y={0}
            width={width}
            height={height}
            fill='url(#reviewGlowPrimary)'
          />
          <Rect
            x={0}
            y={0}
            width={width}
            height={height}
            fill='url(#reviewGlowAccent)'
          />
        </Svg>
      </Animated.View>
    </View>
  )
}

export default ReviewAmbientGlow
