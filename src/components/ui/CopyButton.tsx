import { useCallback, useEffect, useRef, useState } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { Check as CheckIcon, Copy as CopyIcon } from 'lucide-react-native'
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerTooltip from '@/components/ui/PointerTooltip'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { errorTracking } from '@/lib/errorTracking'
import Haptics from '@/lib/haptics'
import i18n from '@/lib/locales'
import { toast } from '@/stores/toasts'
import type { ThemeSizes } from '@/types/theme'

const DEFAULT_RESET_MS = 2000

export type CopyOptions = {
  toastMessage?: string | false
  onCopied?: () => void
  onError?: (error: unknown) => void
}

export async function copyToClipboard(
  value: string,
  options?: CopyOptions
): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(value)
    void Haptics.success()
    if (options?.toastMessage) {
      toast.success(options.toastMessage, { durationMs: 2000 })
    }
    options?.onCopied?.()
    return true
  } catch (error) {
    errorTracking.captureException(error)
    void Haptics.error()
    options?.onError?.(error)
    return false
  }
}

export function useCopiedKey<T extends string = string>(
  resetDelayMs = DEFAULT_RESET_MS
) {
  const [copiedKey, setCopiedKey] = useState<T | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clear = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  useEffect(() => clear, [clear])

  const markCopied = useCallback(
    (key: T) => {
      clear()
      setCopiedKey(key)
      timer.current = setTimeout(() => {
        timer.current = null
        setCopiedKey((current) => (current === key ? null : current))
      }, resetDelayMs)
    },
    [clear, resetDelayMs]
  )

  const copy = useCallback(
    async (key: T, value: string, options?: CopyOptions): Promise<boolean> => {
      const ok = await copyToClipboard(value, options)
      if (ok) markCopied(key)
      return ok
    },
    [markCopied]
  )

  return { copiedKey, markCopied, copy }
}

export function useCopyFeedback(resetDelayMs = DEFAULT_RESET_MS) {
  const { copiedKey, markCopied, copy } = useCopiedKey<'copied'>(resetDelayMs)

  return {
    copied: copiedKey === 'copied',
    markCopied: useCallback(() => markCopied('copied'), [markCopied]),
    copy: useCallback(
      (value: string, options?: CopyOptions) => copy('copied', value, options),
      [copy]
    ),
  }
}

export function CopyStatusIcon({
  copied,
  size = 18,
  color,
  copiedColor,
}: {
  copied: boolean
  size?: number
  color?: string
  copiedColor?: string
}) {
  const theme = useTheme()
  const reduceMotion = useReducedMotion()
  const scale = useSharedValue(1)

  useEffect(() => {
    if (!copied || reduceMotion) return
    scale.value = withSequence(
      withTiming(0.82, { duration: 70 }),
      withTiming(1.12, { duration: 110 }),
      withTiming(1, { duration: 100 })
    )
  }, [copied, reduceMotion, scale])

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }))

  return (
    <Animated.View style={animatedStyle}>
      <LucideIcon
        icon={copied ? CheckIcon : CopyIcon}
        size={size}
        color={
          copied
            ? (copiedColor ?? theme.colors.accent)
            : (color ?? theme.colors.textAlt)
        }
      />
    </Animated.View>
  )
}

export type CopyButtonProps = {
  value: string
  label?: string
  copiedLabel?: string
  accessibilityLabel?: string
  variant?: 'icon' | 'soft' | 'outline'
  size?: ThemeSizes | number
  color?: string
  copied?: boolean
  onCopied?: () => void
  onCopyError?: (error: unknown) => void
  toastMessage?: string | false
  resetDelayMs?: number
  disabled?: boolean
  style?: StyleProp<ViewStyle>
  testID?: string
}

export default function CopyButton({
  value,
  label,
  copiedLabel,
  accessibilityLabel,
  variant,
  size,
  color,
  copied: controlledCopied,
  onCopied,
  onCopyError,
  toastMessage = false,
  resetDelayMs = DEFAULT_RESET_MS,
  disabled,
  style,
  testID,
}: CopyButtonProps) {
  const theme = useTheme()
  const feedback = useCopyFeedback(resetDelayMs)
  const copied = controlledCopied ?? feedback.copied
  const resolvedVariant = variant ?? (label ? 'soft' : 'icon')
  const isIconOnly = resolvedVariant === 'icon' && !label
  const iconSize =
    typeof size === 'number'
      ? size
      : size
        ? theme.fontSize(size)
        : isIconOnly
          ? 18
          : 17

  const resolvedLabel = copied
    ? (copiedLabel ?? i18n.t('copied'))
    : (label ?? i18n.t('copy'))
  const a11yLabel = copied
    ? (copiedLabel ?? i18n.t('copied'))
    : (accessibilityLabel ?? label ?? i18n.t('copy'))

  const handlePress = () => {
    if (disabled) return
    void feedback.copy(value, {
      toastMessage,
      onCopied,
      onError: onCopyError,
    })
  }

  const baseStyle: ViewStyle = isIconOnly
    ? {
        minWidth: MIN_TOUCH_TARGET,
        minHeight: MIN_TOUCH_TARGET,
        borderRadius: 999,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: copied
          ? theme.colors.accentTranslucent
          : theme.colors.backgroundLighter,
        borderWidth: 1,
        borderColor: copied ? theme.colors.accent : theme.colors.border,
        opacity: disabled ? 0.45 : 1,
      }
    : {
        minHeight: MIN_TOUCH_TARGET,
        paddingHorizontal: 18,
        paddingVertical: 11,
        borderRadius: 999,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        backgroundColor: copied
          ? theme.colors.accentTranslucent
          : resolvedVariant === 'soft'
            ? theme.colors.backgroundLighter
            : 'transparent',
        borderWidth: 1,
        borderColor: copied ? theme.colors.accent : theme.colors.border,
        opacity: disabled ? 0.45 : 1,
      }

  const button = (
    <Button
      onPress={handlePress}
      disabled={disabled}
      accessibilityRole='button'
      accessibilityLabel={a11yLabel}
      accessibilityState={{ disabled: !!disabled }}
      testID={testID}
      style={[baseStyle, style]}
    >
      <CopyStatusIcon
        copied={copied}
        size={iconSize}
        color={color ?? theme.colors.text}
      />
      {!isIconOnly && (
        <View style={{ flexShrink: 1 }}>
          <Text
            numberOfLines={1}
            style={{
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('md'),
              color: copied
                ? theme.colors.accent
                : (color ?? theme.colors.text),
            }}
          >
            {resolvedLabel}
          </Text>
        </View>
      )}
    </Button>
  )

  if (isIconOnly) {
    return (
      <PointerTooltip label={resolvedLabel} effect='none'>
        {button}
      </PointerTooltip>
    )
  }

  return button
}
