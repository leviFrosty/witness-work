import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated'
import Svg, { G, Path } from 'react-native-svg'

interface Props {
  color: string
  starColor: string
  reduceMotion: boolean
  compact?: boolean
}

const STAR_PATH =
  'M12 1.6l2.92 5.92 6.53.95-4.73 4.61 1.12 6.5L12 16.5l-5.84 3.08 1.12-6.5L2.55 8.47l6.53-.95L12 1.6z'

const LAUREL_LEAVES: readonly {
  x: number
  y: number
  rotate: number
  scale: number
}[] = [
  { x: 31, y: 12, rotate: 46, scale: 0.88 },
  { x: 24, y: 18, rotate: -14, scale: 0.96 },
  { x: 28, y: 24, rotate: 60, scale: 0.9 },
  { x: 18, y: 29, rotate: -28, scale: 1.02 },
  { x: 24, y: 35, rotate: 46, scale: 0.94 },
  { x: 14, y: 41, rotate: -42, scale: 1.05 },
  { x: 22, y: 46, rotate: 32, scale: 0.96 },
  { x: 14, y: 54, rotate: -56, scale: 1.04 },
  { x: 22, y: 58, rotate: 18, scale: 0.95 },
  { x: 18, y: 66, rotate: -72, scale: 0.98 },
  { x: 26, y: 68, rotate: 2, scale: 0.92 },
  { x: 26, y: 76, rotate: -92, scale: 0.9 },
  { x: 33, y: 76, rotate: -18, scale: 0.86 },
]

const LEAF_PATH = 'M0 0 C-4.1 -3.6 -4.3 -10.2 0 -14.4 C4.3 -10.2 4.1 -3.6 0 0 Z'

const LaurelBranch = ({
  color,
  width,
  height,
  mirror,
}: {
  color: string
  width: number
  height: number
  mirror?: boolean
}) => (
  <Svg width={width} height={height} viewBox='0 0 44 88'>
    <G transform={mirror ? 'translate(44 0) scale(-1 1)' : undefined}>
      <Path
        d='M35 80 C18 68 15 38 30 14'
        stroke={color}
        strokeWidth={1.7}
        strokeLinecap='round'
        fill='none'
        opacity={0.72}
      />
      {LAUREL_LEAVES.map((leaf, index) => (
        <G
          key={index}
          transform={`translate(${leaf.x} ${leaf.y}) rotate(${leaf.rotate}) scale(${leaf.scale})`}
        >
          <Path d={LEAF_PATH} fill={color} />
        </G>
      ))}
    </G>
  </Svg>
)

const AnimatedStar = ({
  index,
  size,
  color,
  reduceMotion,
}: {
  index: number
  size: number
  color: string
  reduceMotion: boolean
}) => {
  const progress = useSharedValue(reduceMotion ? 1 : 0)

  useEffect(() => {
    if (reduceMotion) {
      progress.value = 1
      return
    }
    progress.value = withDelay(
      120 + index * 55,
      withSpring(1, { damping: 14, stiffness: 190, mass: 0.7 })
    )
  }, [index, progress, reduceMotion])

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, progress.value * 1.4),
    transform: [{ scale: 0.55 + progress.value * 0.45 }],
  }))

  return (
    <Animated.View style={animatedStyle}>
      <Svg width={size} height={size} viewBox='0 0 24 24'>
        <Path d={STAR_PATH} fill={color} />
      </Svg>
    </Animated.View>
  )
}

const LaurelStars = ({ color, starColor, reduceMotion, compact }: Props) => {
  const wreath = useSharedValue(reduceMotion ? 1 : 0)

  useEffect(() => {
    if (reduceMotion) {
      wreath.value = 1
      return
    }
    wreath.value = withDelay(
      60,
      withTiming(1, { duration: 520, easing: Easing.out(Easing.cubic) })
    )
  }, [reduceMotion, wreath])

  const leftStyle = useAnimatedStyle(() => ({
    opacity: wreath.value,
    transform: [
      { translateX: (1 - wreath.value) * 8 },
      { rotate: `${(1 - wreath.value) * 8}deg` },
      { scale: 0.9 + wreath.value * 0.1 },
    ],
  }))

  const rightStyle = useAnimatedStyle(() => ({
    opacity: wreath.value,
    transform: [
      { translateX: (1 - wreath.value) * -8 },
      { rotate: `${(1 - wreath.value) * -8}deg` },
      { scale: 0.9 + wreath.value * 0.1 },
    ],
  }))

  const branchW = compact ? 36 : 44
  const branchH = compact ? 72 : 88
  const starSize = compact ? 23 : 29

  return (
    <View style={styles.row} accessible={false}>
      <Animated.View style={leftStyle}>
        <LaurelBranch color={color} width={branchW} height={branchH} />
      </Animated.View>
      <View style={[styles.stars, { gap: compact ? 4 : 6 }]}>
        {[0, 1, 2, 3, 4].map((index) => (
          <AnimatedStar
            key={index}
            index={index}
            size={starSize}
            color={starColor}
            reduceMotion={reduceMotion}
          />
        ))}
      </View>
      <Animated.View style={rightStyle}>
        <LaurelBranch color={color} width={branchW} height={branchH} mirror />
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  stars: {
    flexDirection: 'row',
    alignItems: 'center',
  },
})

export default LaurelStars
