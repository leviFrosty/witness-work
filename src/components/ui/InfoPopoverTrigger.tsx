import { Info } from 'lucide-react-native'
import { Pressable, View } from 'react-native'
import LucideIcon from '@/components/ui/LucideIcon'
import { webFocus, webFocusVisual } from '@/components/ui/webFocus'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

export type InfoPopoverProps = {
  title: string
  description: string

  inline?: boolean

  centered?: boolean

  align?: 'start' | 'center' | 'end'

  color?: string

  iconOpacity?: number
}

export const infoPopoverHostStyle = (inline = false) =>
  ({ marginVertical: inline ? -12 : 0, flexShrink: 0 }) as const

export default function InfoPopoverTrigger({
  title,
  centered = false,
  align,
  color,
  iconOpacity = 1,
  expanded,
  onPress,
}: Omit<InfoPopoverProps, 'description' | 'inline'> & {
  expanded?: boolean
  onPress: () => void
}) {
  const theme = useTheme()
  const iconSize = theme.fontSize('md')
  const visualSize = iconSize + 10
  const resolvedAlign = align ?? (centered ? 'center' : 'start')
  const alignItems =
    resolvedAlign === 'center'
      ? 'center'
      : resolvedAlign === 'end'
        ? 'flex-end'
        : 'flex-start'
  return (
    <Pressable
      {...webFocus('proxy')}
      onPress={onPress}
      accessibilityRole='button'
      accessibilityLabel={i18n.t('infoPopoverLabel', { title })}
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        alignItems,
        paddingLeft: resolvedAlign === 'start' ? 1 : 0,
        paddingRight: resolvedAlign === 'end' ? 1 : 0,
        justifyContent: 'center',
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <View
        {...webFocusVisual}
        style={{
          width: visualSize,
          height: visualSize,
          borderRadius: visualSize / 2,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: iconOpacity,
        }}
      >
        <LucideIcon
          icon={Info}
          size={iconSize}
          color={color ?? theme.colors.textAlt}
        />
      </View>
    </Pressable>
  )
}
