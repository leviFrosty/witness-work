import { forwardRef, useImperativeHandle, useRef, type ReactNode } from 'react'
import Animated, {
  useAnimatedStyle,
  useAnimatedReaction,
  useReducedMotion,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import Swipeable, {
  SwipeDirection,
  type SwipeableMethods,
  type SwipeableProps,
} from 'react-native-gesture-handler/ReanimatedSwipeable'
import { scheduleOnRN } from 'react-native-worklets'
import Haptics from '@/lib/haptics'
import useTheme from '@/contexts/theme'
import { isRtlLayout } from '@/lib/direction'

export type SwipeSide = 'leading' | 'trailing'

type RenderActions = SwipeableProps['renderLeftActions']

export type SwipeableRowProps = Omit<
  SwipeableProps,
  | 'ref'
  | 'renderLeftActions'
  | 'renderRightActions'
  | 'onSwipeableOpen'
  | 'leftThreshold'
  | 'rightThreshold'
  | 'onSwipeableWillOpen'
> & {
  renderLeadingActions?: RenderActions

  renderTrailingActions?: RenderActions
  onSwipeableOpen?: (side: SwipeSide, swipeable: SwipeableMethods) => void
  trailingTone?: 'destructive' | 'neutral'
}

function SwipeActions({
  progress,
  destructive,
  children,
}: {
  progress: SharedValue<number>
  destructive: boolean
  children: ReactNode
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const color = destructive ? theme.colors.error : theme.colors.accent
  useAnimatedReaction(
    () => progress.value > 0.5,
    (armed, previous) => {
      if (armed && previous === false) scheduleOnRN(Haptics.light)
    }
  )
  const style = useAnimatedStyle(() => ({
    backgroundColor: progress.value > 0.5 ? color : 'transparent',
  }))
  const content = useAnimatedStyle(() => ({
    opacity: reduced
      ? Number(progress.value > 0)
      : Math.min(1, progress.value * 2),
    transform: [
      {
        scale: reduced
          ? 1
          : withTiming(progress.value > 0.5 ? 1.07 : 0.94, { duration: 100 }),
      },
    ],
  }))
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility='no-hide-descendants'
      style={{ flexDirection: 'row' }}
    >
      <Animated.View
        pointerEvents='none'
        style={[
          {
            position: 'absolute',
            inset: 0,
            borderRadius: theme.numbers.borderRadiusSm,
          },
          style,
          { opacity: 0.24 },
        ]}
      />
      <Animated.View style={[{ flexDirection: 'row' }, content]}>
        {children}
      </Animated.View>
    </Animated.View>
  )
}

const wrapActions =
  (render: RenderActions, destructive: boolean): RenderActions =>
  (progress, ...rest) => (
    <SwipeActions progress={progress} destructive={destructive}>
      {render?.(progress, ...rest)}
    </SwipeActions>
  )

const SwipeableRow = forwardRef<SwipeableMethods, SwipeableRowProps>(
  (
    {
      renderLeadingActions,
      renderTrailingActions,
      onSwipeableOpen,
      trailingTone = 'destructive',
      ...props
    },
    ref
  ) => {
    const swipeable = useRef<SwipeableMethods>(null)
    useImperativeHandle(ref, () => swipeable.current as SwipeableMethods)
    const rtl = isRtlLayout()
    const leading =
      renderLeadingActions && wrapActions(renderLeadingActions, false)
    const trailing =
      renderTrailingActions &&
      wrapActions(renderTrailingActions, trailingTone === 'destructive')

    const side = (direction: SwipeDirection): SwipeSide =>
      (direction === SwipeDirection.RIGHT) !== rtl ? 'leading' : 'trailing'
    return (
      <Swipeable
        ref={swipeable}
        {...props}
        renderLeftActions={rtl ? trailing : leading}
        renderRightActions={rtl ? leading : trailing}
        onSwipeableOpen={
          onSwipeableOpen &&
          ((direction) => {
            if (swipeable.current)
              onSwipeableOpen(side(direction), swipeable.current)
          })
        }
      />
    )
  }
)
SwipeableRow.displayName = 'SwipeableRow'

export type { SwipeableMethods as Swipeable }
export default SwipeableRow
