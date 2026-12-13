import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { lightModeColors } from '@/constants/theme'
import Button, { ButtonProps } from '@/components/ui/Button'
import { ThemeSizes } from '@/types/theme'
import React, { PropsWithChildren } from 'react'
interface Props extends ButtonProps {
  onPress: () => unknown
  disabled?: boolean
  subdued?: boolean
  destructive?: boolean
  size?: ThemeSizes
}

const ActionButton: React.FC<PropsWithChildren<Props>> = ({
  onPress,
  children,
  disabled,
  subdued,
  destructive,
  size = 'lg',
  loadingColor,
  submitShortcut = true,
  style,
  ...props
}) => {
  const theme = useTheme()
  const isLight = theme.colors.background === lightModeColors.background
  const subduedBackground = isLight
    ? 'rgba(118,118,128,0.14)'
    : theme.colors.card
  const textColor = destructive
    ? '#FFFFFF'
    : subdued
      ? theme.colors.textAlt
      : theme.colors.textInverse

  const baseStyle = {
    backgroundColor: disabled
      ? theme.colors.accentAlt
      : destructive
        ? theme.colors.error
        : subdued
          ? subduedBackground
          : theme.colors.accent,
    minHeight: 50,
    borderRadius: 999,
    borderCurve: 'continuous' as const,
    paddingVertical: 14,
    paddingHorizontal: 24,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  }

  return (
    <Button
      accessibilityRole='button'
      {...props}
      style={
        typeof style === 'function'
          ? (state) => [baseStyle, style(state)]
          : [baseStyle, style]
      }
      onPress={onPress}
      disabled={disabled}
      loadingColor={loadingColor ?? textColor}
      submitShortcut={submitShortcut}
    >
      {typeof children === 'string' ? (
        <Text
          style={{
            fontSize: theme.fontSize(size),
            color: textColor,
            fontFamily: theme.fonts.bold,
            fontVariant: ['tabular-nums'],
          }}
        >
          {children}
        </Text>
      ) : (
        children
      )}
    </Button>
  )
}

export default ActionButton
