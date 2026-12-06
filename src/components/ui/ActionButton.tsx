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
  size?: ThemeSizes
}

const ActionButton: React.FC<PropsWithChildren<Props>> = ({
  onPress,
  children,
  disabled,
  subdued,
  size = 'lg',
  loadingColor,
  submitShortcut = true,
  ...props
}) => {
  const theme = useTheme()
  const isLight = theme.colors.background === lightModeColors.background
  const subduedBackground = isLight
    ? 'rgba(118,118,128,0.14)'
    : theme.colors.card

  return (
    <Button
      accessibilityRole='button'
      style={[
        {
          backgroundColor: disabled
            ? theme.colors.accentAlt
            : subdued
              ? subduedBackground
              : theme.colors.accent,
          minHeight: 50,
          borderRadius: 999,
          borderCurve: 'continuous',
          paddingVertical: 14,
          paddingHorizontal: 24,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
        },
      ]}
      onPress={onPress}
      disabled={disabled}
      loadingColor={
        loadingColor ??
        (subdued ? theme.colors.textAlt : theme.colors.textInverse)
      }
      submitShortcut={submitShortcut}
      {...props}
    >
      {typeof children === 'string' ? (
        <Text
          style={{
            fontSize: theme.fontSize(size),
            color: subdued ? theme.colors.textAlt : theme.colors.textInverse,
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
