import { useEffect } from 'react'
import { View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { forwardSign } from '@/lib/direction'

export default function GreetingText({ children }: { children: string }) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const direction = forwardSign()
  const progress = useSharedValue(reduced ? 1 : 0)

  useEffect(() => {
    if (reduced) return
    progress.value = withTiming(1, {
      duration: 740,
      easing: Easing.bezier(0.25, 0.1, 0.35, 1),
    })
  }, [progress, reduced])

  const clip = useAnimatedStyle(() => ({
    opacity: Math.min(1, progress.value * 2),
    transform: [
      { translateX: `${direction * (progress.value - 1) * 100}%` as const },
      { translateY: 2 * (1 - progress.value) },
    ],
  }))
  const content = useAnimatedStyle(() => ({
    transform: [
      { translateX: `${direction * (1 - progress.value) * 100}%` as const },
    ],
  }))

  return (
    <View style={{ flex: 1, alignItems: 'flex-start' }}>
      <Animated.View style={[{ overflow: 'hidden', maxWidth: '100%' }, clip]}>
        <Animated.View style={content}>
          <Text
            style={{
              fontFamily: theme.fonts.medium,
              fontSize: theme.fontSize('md'),
              color: theme.colors.textAlt,
            }}
          >
            {children}
          </Text>
        </Animated.View>
      </Animated.View>
    </View>
  )
}
