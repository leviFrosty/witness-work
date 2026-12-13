import type { ReactNode } from 'react'
import { View } from 'react-native'
import Card from '@/components/ui/Card'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import { tracking } from '@/lib/tracking'
import type { ScheduleCardSize } from '@/lib/scheduleCards'

type Props = {
  icon: AppIcon
  iconColor?: string
  title: string
  value: string
  suffix?: string
  caption?: string
  detail?: string
  tone?: 'default' | 'accent' | 'warn' | 'error' | 'muted'
  captionTone?: 'default' | 'warn' | 'accent'
  headerTrailing?: ReactNode
  footer?: ReactNode
  size: ScheduleCardSize
}

export default function ScheduleStatCard({
  icon,
  iconColor,
  title,
  value,
  suffix,
  caption,
  detail,
  tone = 'default',
  captionTone = 'default',
  headerTrailing,
  footer,
  size,
}: Props) {
  const theme = useTheme()
  const wide = size === 'wide'
  const lines = useAccessibilityTextSize() ? undefined : 2

  const valueColor =
    tone === 'accent'
      ? theme.colors.accent
      : tone === 'warn'
        ? theme.colors.warnText
        : tone === 'error'
          ? theme.colors.error
          : tone === 'muted'
            ? theme.colors.textAlt
            : theme.colors.text

  const captionColor =
    captionTone === 'warn'
      ? theme.colors.warnText
      : captionTone === 'accent'
        ? theme.colors.accent
        : theme.colors.textAlt

  return (
    <Card
      style={{
        flex: 1,
        paddingVertical: 18,
        paddingHorizontal: 16,
        gap: 6,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          minHeight: 18,
        }}
      >
        <LucideIcon
          icon={icon}
          size={13}
          color={iconColor ?? theme.colors.textAlt}
        />
        <Text
          numberOfLines={lines}
          style={{
            flexShrink: 1,
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('xs'),
            color: theme.colors.textAlt,
            textTransform: 'uppercase',
            letterSpacing: tracking(0.5),
          }}
        >
          {title}
        </Text>
        {headerTrailing ? (
          <View style={{ marginStart: 'auto' }}>{headerTrailing}</View>
        ) : null}
      </View>

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          columnGap: 4,
        }}
      >
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
          style={{
            flexShrink: 1,
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize(wide ? '2xl' : 'xl'),
            color: valueColor,
          }}
        >
          {value}
        </Text>
        {suffix ? (
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {suffix}
          </Text>
        ) : null}
      </View>

      {caption ? (
        <Text
          numberOfLines={lines}
          style={{
            fontSize: theme.fontSize('xs'),
            color: captionColor,
          }}
        >
          {caption}
        </Text>
      ) : null}

      {wide && detail ? (
        <Text
          numberOfLines={lines}
          style={{
            fontSize: theme.fontSize('xs'),
            color: theme.colors.text,
          }}
        >
          {detail}
        </Text>
      ) : null}

      {footer ? <View style={{ marginTop: 4 }}>{footer}</View> : null}
    </Card>
  )
}
