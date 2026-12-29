import { useEffect } from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { useSharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import useTheme from '@/contexts/theme'
import Haptics from '@/lib/haptics'
import { isRtlLayout } from '@/lib/direction'
import { clampVolume, VOLUME_STEP } from '@/lib/audioHaptics'
import Text from '@/components/ui/MyText'
import WholeWordsText from '@/components/ui/WholeWordsText'
import InfoPopover from '@/components/ui/InfoPopover'
import InputRowContainer, {
  type InputRowContainerProps,
} from '@/components/ui/inputs/InputRowContainer'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import PointerStyleView from '../../../../modules/pointer-style'

const THUMB_SIZE = 24
const TRACK_HEIGHT = 6

type Props = Pick<
  InputRowContainerProps,
  'info' | 'lastInSection' | 'leftIcon' | 'indented'
> & {
  label: string
  value: number
  valueLabel: string
  onChange: (value: number) => void
  onCommit?: (value: number) => void
  step?: number
  dimmed?: boolean
  tickHaptics?: boolean
  testID?: string
}

export default function InputRowSlider({
  label,
  value,
  valueLabel,
  onChange,
  onCommit,
  step = VOLUME_STEP,
  dimmed = false,
  tickHaptics = true,
  info,
  testID,
  ...containerProps
}: Props) {
  const theme = useTheme()
  const clamped = clampVolume(value, 1)
  const width = useSharedValue(0)
  const emitted = useSharedValue(clamped)

  useEffect(() => {
    emitted.value = clamped
  }, [clamped, emitted])

  const rtl = isRtlLayout()

  const emitChange = (next: number) => {
    if (tickHaptics) void Haptics.selection().catch(() => {})
    onChange(next)
  }

  const emitCommit = (next: number) => {
    onCommit?.(next)
  }

  const resolveAt = (x: number) => {
    'worklet'
    const usable = width.value - THUMB_SIZE
    if (usable <= 0) return emitted.value
    const along = Math.min(1, Math.max(0, (x - THUMB_SIZE / 2) / usable))
    const fraction = rtl ? 1 - along : along
    const snapped = Math.round(fraction / step) * step
    return Math.min(1, Math.max(0, Math.round(snapped * 1000) / 1000))
  }

  const moveTo = (x: number) => {
    'worklet'
    const next = resolveAt(x)
    if (next === emitted.value) return
    emitted.value = next
    scheduleOnRN(emitChange, next)
  }

  const pan = Gesture.Pan()
    .activeOffsetX([-4, 4])
    .failOffsetY([-12, 12])
    .onStart(({ x }) => moveTo(x))
    .onUpdate(({ x }) => moveTo(x))
    .onEnd(() => scheduleOnRN(emitCommit, emitted.value))

  const tap = Gesture.Tap().onEnd(({ x }) => {
    const next = resolveAt(x)
    if (next !== emitted.value) {
      emitted.value = next
      scheduleOnRN(emitChange, next)
    }
    scheduleOnRN(emitCommit, next)
  })

  const activeFill =
    dimmed || clamped <= 0 ? theme.colors.textAlt : theme.colors.accent

  return (
    <InputRowContainer
      {...containerProps}
      controlWidth='full'
      style={{ paddingTop: 12, paddingBottom: 6 }}
    >
      <View style={dimmed ? { opacity: 0.45 } : undefined}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              flexShrink: 1,
            }}
          >
            <WholeWordsText
              style={{
                flexShrink: 1,
                fontFamily: theme.fonts.medium,
                fontSize: theme.fontSize('md'),
              }}
            >
              {label}
            </WholeWordsText>
            {info ? (
              <InfoPopover title={label} description={info} inline />
            ) : null}
          </View>
          <Text
            style={{
              fontFamily: theme.fonts.medium,
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
              fontVariant: ['tabular-nums'],
            }}
          >
            {valueLabel}
          </Text>
        </View>

        <GestureDetector
          gesture={Gesture.Exclusive(pan, tap)}
          touchAction='pan-y'
        >
          <View
            testID={testID}
            accessible
            accessibilityRole='adjustable'
            accessibilityLabel={label}
            accessibilityValue={{
              min: 0,
              max: 100,
              now: Math.round(clamped * 100),
              text: valueLabel,
            }}
            accessibilityActions={[
              { name: 'increment' },
              { name: 'decrement' },
            ]}
            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
              const delta =
                actionName === 'increment'
                  ? step
                  : actionName === 'decrement'
                    ? -step
                    : 0
              const next = Math.min(
                1,
                Math.max(0, Math.round((clamped + delta) * 1000) / 1000)
              )
              if (next === clamped) return
              emitChange(next)
              emitCommit(next)
            }}
            onLayout={(event) => {
              width.value = event.nativeEvent.layout.width
            }}
            style={[
              {
                height: MIN_TOUCH_TARGET,
                justifyContent: 'center',
              },
              Platform.OS === 'web' && { cursor: 'pointer' },
            ]}
          >
            <PointerStyleView
              accessories={['left', 'right']}
              style={StyleSheet.absoluteFill}
            />
            <View
              pointerEvents='none'
              style={{
                marginHorizontal: THUMB_SIZE / 2,
                height: TRACK_HEIGHT,
                borderRadius: TRACK_HEIGHT / 2,
                backgroundColor: theme.colors.border,
              }}
            >
              <View
                style={{
                  width: `${clamped * 100}%`,
                  height: '100%',
                  borderRadius: TRACK_HEIGHT / 2,
                  backgroundColor: activeFill,
                }}
              />
              <View
                style={{
                  position: 'absolute',
                  left: `${clamped * 100}%`,
                  top: TRACK_HEIGHT / 2 - THUMB_SIZE / 2,
                  marginLeft: -THUMB_SIZE / 2,
                  width: THUMB_SIZE,
                  height: THUMB_SIZE,
                  borderRadius: THUMB_SIZE / 2,
                  backgroundColor: '#FFFFFF',
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: theme.colors.border,
                  shadowColor: theme.colors.shadow,
                  shadowOpacity: 0.25,
                  shadowRadius: 3,
                  shadowOffset: { width: 0, height: 1 },
                  elevation: 2,
                }}
              />
            </View>
          </View>
        </GestureDetector>
      </View>
    </InputRowContainer>
  )
}
