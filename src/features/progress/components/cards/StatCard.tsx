import type { ReactNode } from 'react'
import { View } from 'react-native'
import Card from '@/components/ui/Card'
import InfoPopover from '@/components/ui/InfoPopover'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import { tracking } from '@/lib/tracking'
import type { ProgressCardSize } from '@/lib/progressCards'

type Props = {
  icon: AppIcon
  title: string

  value: string

  suffix?: string

  caption?: string

  detail?: string

  tone?: 'default' | 'accent' | 'muted'

  captionTone?: 'default' | 'warn'

  info?: string

  footer?: ReactNode
  size: ProgressCardSize
}

export default function StatCard({
  icon,
  title,
  value,
  suffix,
  caption,
  detail,
  tone = 'default',
  captionTone = 'default',
  info,
  footer,
  size,
}: Props) {
  const theme = useTheme()
  const wide = size !== 'small'

  const lines = useAccessibilityTextSize() ? undefined : 2
  const valueColor =
    tone === 'accent'
      ? theme.colors.accent
      : tone === 'muted'
        ? theme.colors.textAlt
        : theme.colors.text
  const captionColor =
    captionTone === 'warn' ? theme.colors.warnText : theme.colors.textAlt

  return (
    <Card
      style={{
        flex: 1,
        paddingVertical: 18,
        paddingHorizontal: 20,
        gap: 6,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          minHeight: 20,
        }}
      >
        <LucideIcon icon={icon} size={13} color={theme.colors.textAlt} />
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
        {info ? (
          <View style={{ marginStart: 'auto', marginEnd: -6 }}>
            <InfoPopover
              title={title}
              description={info}
              inline
              align='end'
              iconOpacity={0.55}
            />
          </View>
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
            fontSize: theme.fontSize(wide ? '3xl' : '2xl'),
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
      {footer ? <View style={{ marginTop: 'auto' }}>{footer}</View> : null}
    </Card>
  )
}
