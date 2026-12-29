import type { ReactNode } from 'react'
import { View } from 'react-native'
import Button from '@/components/ui/Button'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'

type Props = {
  title: string
  subtitle: string
  subtitleAccent?: boolean
  icon?: AppIcon
  leading?: ReactNode
  badge?: boolean
  disabled?: boolean
  accessibilityLabel?: string
  testID?: string
  onPress: () => void
}

export default function HomeShortcutCard({
  title,
  subtitle,
  subtitleAccent = false,
  icon,
  leading,
  badge = false,
  disabled = false,
  accessibilityLabel,
  testID,
  onPress,
}: Props) {
  const theme = useTheme()

  return (
    <Button
      onPress={onPress}
      disabled={disabled}
      accessibilityRole='button'
      accessibilityLabel={accessibilityLabel ?? `${title}, ${subtitle}`}
      testID={testID}
      style={{
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 68,
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: theme.numbers.borderRadiusLg,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.card,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {leading ??
        (icon ? (
          <View
            style={{
              width: 36,
              height: 36,
              borderRadius: 18,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.colors.accentTranslucent,
            }}
          >
            <LucideIcon icon={icon} size={18} color={theme.colors.accent} />
          </View>
        ) : null)}
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={{
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('md'),
            color: theme.colors.text,
          }}
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          style={{
            fontSize: theme.fontSize('xs'),
            fontFamily: subtitleAccent
              ? theme.fonts.medium
              : theme.fonts.regular,
            color: subtitleAccent ? theme.colors.accent : theme.colors.textAlt,
          }}
        >
          {subtitle}
        </Text>
      </View>
      {badge ? (
        <View
          style={{
            position: 'absolute',
            top: 10,
            right: 10,
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: theme.colors.accent,
          }}
        />
      ) : null}
    </Button>
  )
}
