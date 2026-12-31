import React, {
  isValidElement,
  PropsWithChildren,
  ReactElement,
  ReactNode,
  useEffect,
  useMemo,
  useState,
} from 'react'
import {
  ActivityIndicator,
  GestureResponderEvent,
  LayoutChangeEvent,
  Platform,
  Pressable,
  PressableProps,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Haptics from '@/lib/haptics'
import {
  GlassColorScheme,
  GlassView,
  isLiquidGlassAvailable,
} from 'expo-glass-effect'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import useTheme from '@/contexts/theme'
import useGlassColorScheme from '@/hooks/useGlassColorScheme'
import PointerHover, {
  HoverTint,
  type PointerEffect,
  type SimultaneousGesture,
} from '@/components/ui/PointerHover'
import { supportsPointerEffects, supportsWebHover } from '@/lib/pointerHover'
import useSubmitAction from '@/hooks/useSubmitAction'
import { relativeLuminance } from '@/lib/color'

export interface ButtonProps extends PressableProps {
  onPress?: (event: GestureResponderEvent) => void
  onLongPress?: (event: GestureResponderEvent) => void
  disabled?: boolean

  noTransform?: boolean

  variant?: 'solid' | 'outline' | 'glass'

  glassTint?: string

  glassColorScheme?: GlassColorScheme

  pointerEffect?: PointerEffect | 'tint' | 'auto'

  loading?: boolean

  loadingColor?: string

  submitShortcut?: boolean
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

const WEB_LIFT_STYLE: ViewStyle = {
  shadowColor: '#000',
  shadowOpacity: 0.22,
  shadowRadius: 6,
  shadowOffset: { width: 0, height: 2 },
}

const LARGE_WIDTH = 200
const LARGE_HEIGHT = 72

const isOpaque = (color: unknown) =>
  typeof color === 'string' &&
  color !== 'transparent' &&
  !/^rgba|^hsla/.test(color) &&
  !/^#([0-9a-f]{4}|[0-9a-f]{8})$/i.test(color)

export const hoverToneFor = (
  color: unknown,
  large: boolean
): { color: string; opacity: number } | null => {
  if (typeof color !== 'string' || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color))
    return null
  return relativeLuminance(color) > 0.3
    ? { color: '#000000', opacity: large ? 0.14 : 0.16 }
    : { color: '#FFFFFF', opacity: large ? 0.08 : 0.12 }
}

const MIN_HIGHLIGHT_RADIUS = 10

const numeric = (value: unknown) =>
  typeof value === 'number' ? value : undefined

export const hoverShape = (
  surface: ViewStyle,
  effect: PointerEffect | 'tint',
  web: boolean
): {
  control: number | undefined
  tint: ViewStyle['borderRadius']
} => {
  const radius = numeric(surface.borderRadius)
  const border = numeric(surface.borderWidth) ?? 0
  const shapeless =
    !border &&
    (surface.backgroundColor === undefined ||
      surface.backgroundColor === 'transparent')
  const control =
    web &&
    effect === 'highlight' &&
    shapeless &&
    (radius ?? 0) < MIN_HIGHLIGHT_RADIUS
      ? MIN_HIGHLIGHT_RADIUS
      : undefined
  const outer = control ?? radius
  return {
    control,
    tint:
      outer === undefined ? surface.borderRadius : Math.max(0, outer - border),
  }
}

const LAYOUT_KEYS = [
  'flexDirection',
  'alignItems',
  'justifyContent',
  'flexWrap',
  'gap',
  'rowGap',
  'columnGap',
] as const

const LoadingContent: React.FC<
  PropsWithChildren<{ surfaceStyle: ViewStyle; color: string | undefined }>
> = ({ surfaceStyle, color, children }) => {
  const theme = useTheme()
  const layout: ViewStyle = {}
  for (const key of LAYOUT_KEYS) {
    if (surfaceStyle[key] !== undefined)
      (layout as Record<string, unknown>)[key] = surfaceStyle[key]
  }
  return (
    <>
      <View style={[layout, { flexShrink: 1, opacity: 0 }]}>{children}</View>
      <View
        pointerEvents='none'
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
        style={[
          StyleSheet.absoluteFill,
          { alignItems: 'center', justifyContent: 'center' },
        ]}
      >
        <ActivityIndicator size='small' color={color ?? theme.colors.textAlt} />
      </View>
    </>
  )
}

const textContent = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node))
    return node.map(textContent).filter(Boolean).join(' ')
  if (isValidElement(node))
    return textContent((node.props as { children?: ReactNode }).children)
  return ''
}

const loadingLabel = (
  loading: boolean | undefined,
  label: string | undefined,
  children: ReactNode
) => label ?? (loading ? textContent(children) || undefined : undefined)

const busyState = (
  loading: boolean | undefined,
  state: ButtonProps['accessibilityState']
): ButtonProps['accessibilityState'] =>
  loading ? { ...state, busy: true } : state

const useButtonPointer = (
  pointerEffect: ButtonProps['pointerEffect'],
  surfaceStyle: ViewStyle,
  onLayoutProp: ButtonProps['onLayout'],
  disabled: boolean | null | undefined
) => {
  const [large, setLarge] = useState(false)
  const [hovered, setHovered] = useState(false)
  const requested = pointerEffect ?? 'auto'
  if (
    !(supportsPointerEffects || supportsWebHover) ||
    requested === 'none' ||
    disabled
  ) {
    return {
      wrap: (pressable: ReactElement, gesture?: SimultaneousGesture) =>
        gesture ? (
          <GestureDetector gesture={gesture}>{pressable}</GestureDetector>
        ) : (
          pressable
        ),
      overlay: null,
      style: undefined,
      onLayout: onLayoutProp,
    }
  }
  const effect =
    requested !== 'auto'
      ? requested
      : large
        ? 'tint'
        : isOpaque(surfaceStyle.backgroundColor)
          ? 'lift'
          : 'highlight'

  const drawn = supportsWebHover
  const tracksHover = drawn ? true : effect === 'tint'
  const tone = drawn
    ? hoverToneFor(surfaceStyle.backgroundColor, effect === 'tint')
    : null
  const shape = hoverShape(surfaceStyle, effect, drawn)
  return {
    wrap: (pressable: ReactElement, gesture?: SimultaneousGesture) => (
      <PointerHover
        effect={drawn || effect === 'tint' ? 'none' : effect}
        onHoverChange={tracksHover ? setHovered : undefined}
        gesture={gesture}
      >
        {pressable}
      </PointerHover>
    ),
    overlay: (
      <HoverTint
        visible={
          hovered && (drawn ? effect !== 'lift' || !!tone : effect === 'tint')
        }
        color={tone?.color}
        opacity={tone?.opacity}
        borderRadius={shape.tint}
        borderCurve={surfaceStyle.borderCurve}
        strong={drawn && effect === 'highlight'}
      />
    ),
    style: [
      shape.control !== undefined && { borderRadius: shape.control },
      drawn && effect === 'lift' && hovered && WEB_LIFT_STYLE,
    ],
    onLayout: (event: LayoutChangeEvent) => {
      onLayoutProp?.(event)
      const { width, height } = event.nativeEvent.layout
      setLarge(width > LARGE_WIDTH || height > LARGE_HEIGHT)
    },
  }
}

const useButtonBaseStyle = (
  variant: ButtonProps['variant'],
  glassTint: string | undefined
): { baseStyle: ViewStyle; isGlass: boolean } => {
  const theme = useTheme()
  const isGlass = variant === 'glass'
  const styled = !!variant
  return {
    baseStyle: {
      borderWidth: variant === 'outline' ? 1 : undefined,
      borderColor: styled ? theme.colors.border : undefined,
      borderRadius: styled ? 999 : undefined,
      paddingHorizontal: styled ? 15 : undefined,
      paddingVertical: styled ? 20 : undefined,
      flexDirection: styled ? 'row' : undefined,
      alignItems: styled ? 'center' : undefined,
      backgroundColor:
        variant === 'solid'
          ? theme.colors.card
          : isGlass
            ? (glassTint ??
              (isLiquidGlassAvailable() ? undefined : theme.colors.card))
            : undefined,

      overflow: isGlass ? 'hidden' : undefined,
    },
    isGlass,
  }
}

const useInteractiveButton = ({
  children,
  onPress,
  onLongPress,
  style,
  disabled,
  variant,
  glassTint,
  glassColorScheme,
  pointerEffect,
  onLayout,
  loading,
  loadingColor,
  accessibilityState,
  accessibilityLabel,
  accessibilityRole = 'button',
  ...restProps
}: PropsWithChildren<ButtonProps>) => {
  const { baseStyle, isGlass } = useButtonBaseStyle(variant, glassTint)
  const resolvedGlassColorScheme = useGlassColorScheme()
  const surfaceStyle = StyleSheet.flatten([
    baseStyle,
    (typeof style === 'function'
      ? style({ pressed: false })
      : style) as ViewStyle,
  ])
  const glassBorderRadius = isGlass ? surfaceStyle.borderRadius : undefined
  const isDisabled = disabled || loading
  const pointer = useButtonPointer(
    pointerEffect,
    surfaceStyle,
    onLayout,
    isDisabled
  )

  const handlePress = (event: GestureResponderEvent) => {
    Haptics.light()
    onPress?.(event)
  }

  const handleLongPress = (event: GestureResponderEvent) => {
    Haptics.medium()
    onLongPress?.(event)
  }

  const pressableProps = {
    hitSlop: 10,
    disabled: isDisabled,
    accessibilityState: busyState(loading, accessibilityState),
    accessibilityLabel: loadingLabel(loading, accessibilityLabel, children),
    accessibilityRole,
    onPress: onPress ? handlePress : undefined,
    onLongPress: onLongPress ? handleLongPress : undefined,
    onLayout: pointer.onLayout,
  }

  const content = (
    <>
      {isGlass && (
        <GlassView
          pointerEvents='none'
          glassEffectStyle='regular'
          tintColor={glassTint}
          isInteractive
          colorScheme={glassColorScheme ?? resolvedGlassColorScheme}
          style={[StyleSheet.absoluteFill, { borderRadius: glassBorderRadius }]}
        />
      )}
      {loading ? (
        <LoadingContent surfaceStyle={surfaceStyle} color={loadingColor}>
          {children}
        </LoadingContent>
      ) : (
        children
      )}
      {pointer.overlay}
    </>
  )

  return { baseStyle, pointer, pressableProps, content, style, restProps }
}

const usePressFeedback = ({
  disabled,
  hitSlop,
  withTranslate,
}: {
  disabled: boolean
  hitSlop: PressableProps['hitSlop']
  withTranslate: boolean
}) => {
  const opacity = useSharedValue(1)
  const translateY = useSharedValue(0)

  useEffect(() => {
    if (disabled) {
      opacity.value = 1
      translateY.value = 0
    }
  }, [disabled, opacity, translateY])

  const gesture = useMemo(() => {
    if (Platform.OS === 'web') return undefined
    const reset = () => {
      'worklet'
      opacity.value = 1
      if (withTranslate) {
        translateY.value = withTiming(0, {
          duration: 20,
          easing: Easing.in(Easing.quad),
        })
      }
    }
    const manual = Gesture.Manual()
      .enabled(!disabled)
      .cancelsTouchesInView(false)
      .shouldCancelWhenOutside(true)
      .onTouchesDown(() => {
        'worklet'
        opacity.value = 0.7
        if (withTranslate) {
          translateY.value = withTiming(1, {
            duration: 10,
            easing: Easing.in(Easing.quad),
          })
        }
      })
      .onTouchesUp(reset)
      .onTouchesCancelled(reset)
      .onFinalize(reset)
    if (typeof hitSlop === 'number') {
      manual.hitSlop(hitSlop)
    } else if (hitSlop && typeof hitSlop === 'object') {
      manual.hitSlop({
        top: hitSlop.top ?? undefined,
        bottom: hitSlop.bottom ?? undefined,
        left: hitSlop.left ?? undefined,
        right: hitSlop.right ?? undefined,
      })
    }
    return manual
  }, [disabled, hitSlop, opacity, translateY, withTranslate])

  const animatedStyle = useAnimatedStyle(() =>
    withTranslate
      ? {
          transform: [{ translateY: translateY.value }],
          opacity: opacity.value,
        }
      : { opacity: opacity.value }
  )

  const pressIn = () => {
    opacity.value = 0.7
    if (withTranslate) {
      translateY.value = withTiming(1, {
        duration: 10,
        easing: Easing.in(Easing.quad),
      })
    }
  }

  const pressOut = () => {
    opacity.value = 1
    if (withTranslate) {
      translateY.value = withTiming(0, {
        duration: 20,
        easing: Easing.in(Easing.quad),
      })
    }
  }

  return { gesture, animatedStyle, pressIn, pressOut }
}

const PlainButton: React.FC<PropsWithChildren<ButtonProps>> = (allProps) => {
  const { baseStyle, pointer, pressableProps, content, style, restProps } =
    useInteractiveButton(allProps)
  const { gesture, animatedStyle } = usePressFeedback({
    disabled: !!pressableProps.disabled,
    hitSlop: restProps.hitSlop ?? pressableProps.hitSlop,
    withTranslate: false,
  })

  if (Platform.OS === 'web') {
    return pointer.wrap(
      <Pressable
        {...pressableProps}
        style={({ pressed }) => [
          baseStyle,
          { opacity: pressed ? 0.7 : 1 },
          style as ViewStyle,
          pointer.style,
        ]}
        {...restProps}
      >
        {content}
      </Pressable>
    )
  }

  return pointer.wrap(
    <AnimatedPressable
      {...pressableProps}
      {...restProps}
      style={[[baseStyle, animatedStyle], [style], pointer.style]}
    >
      {content}
    </AnimatedPressable>,
    gesture
  )
}

const AnimatedButton: React.FC<PropsWithChildren<ButtonProps>> = (allProps) => {
  const { baseStyle, pointer, pressableProps, content, style, restProps } =
    useInteractiveButton(allProps)
  const {
    onPressIn: propOnPressIn,
    onPressOut: propOnPressOut,
    ...otherProps
  } = restProps
  const { gesture, animatedStyle, pressIn, pressOut } = usePressFeedback({
    disabled: !!pressableProps.disabled,
    hitSlop: otherProps.hitSlop ?? pressableProps.hitSlop,
    withTranslate: true,
  })

  const onPressIn = (event: GestureResponderEvent) => {
    if (Platform.OS === 'web') pressIn()
    propOnPressIn?.(event)
  }

  const onPressOut = (event: GestureResponderEvent) => {
    if (Platform.OS === 'web') pressOut()
    propOnPressOut?.(event)
  }

  return pointer.wrap(
    <AnimatedPressable
      {...pressableProps}
      {...otherProps}
      onPressIn={Platform.OS === 'web' || propOnPressIn ? onPressIn : undefined}
      onPressOut={
        Platform.OS === 'web' || propOnPressOut ? onPressOut : undefined
      }
      style={[[baseStyle, animatedStyle], [style], pointer.style]}
    >
      {content}
    </AnimatedPressable>,
    gesture
  )
}

const InertButton: React.FC<PropsWithChildren<ButtonProps>> = ({
  children,
  style,
  variant,
  glassTint,
  glassColorScheme,
  noTransform: _noTransform,
  hitSlop: _hitSlop,
  pointerEffect: _pointerEffect,
  loading: _loading,
  loadingColor: _loadingColor,
  ...props
}) => {
  const { baseStyle, isGlass } = useButtonBaseStyle(variant, glassTint)
  const resolvedGlassColorScheme = useGlassColorScheme()
  const resolvedStyle =
    typeof style === 'function' ? style({ pressed: false }) : style
  const glassBorderRadius = isGlass
    ? StyleSheet.flatten([baseStyle, resolvedStyle as ViewStyle]).borderRadius
    : undefined

  return (
    <View
      accessible={
        props.accessibilityLabel != null || props.accessibilityRole != null
      }
      {...props}
      style={[baseStyle, resolvedStyle as ViewStyle]}
    >
      {isGlass && (
        <GlassView
          pointerEvents='none'
          glassEffectStyle='regular'
          tintColor={glassTint}
          colorScheme={glassColorScheme ?? resolvedGlassColorScheme}
          style={[StyleSheet.absoluteFill, { borderRadius: glassBorderRadius }]}
        />
      )}
      {children}
    </View>
  )
}

const Button: React.FC<PropsWithChildren<ButtonProps>> = ({
  submitShortcut,
  ...rest
}) => {
  const mark = useSubmitAction(
    !!submitShortcut,
    rest.onPress,
    !!(rest.disabled || rest.loading)
  )
  const props = mark ? { ...rest, ...mark } : rest
  if (
    !props.onPress &&
    !props.onLongPress &&
    !props.onPressIn &&
    !props.onPressOut
  ) {
    return <InertButton {...props} />
  }
  if (props.noTransform) {
    return <PlainButton {...props} />
  }
  return <AnimatedButton {...props} />
}

export default Button
