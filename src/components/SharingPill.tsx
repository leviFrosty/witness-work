import { UserPlus as UserPlusIcon } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import type { PullDownMenuProps } from '@/components/ui/PullDownMenu.types'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { withAlpha } from '@/lib/color'

type Props = {
  testID: string
  label: string
  accessibilityLabel?: string
  onHero?: boolean
  leading?: ReactNode
} & (
  | { onPress: () => void; actions?: never }
  | { actions: PullDownMenuProps['actions']; onPress?: never }
)

export default function SharingPill({
  testID,
  label,
  accessibilityLabel = label,
  leading,
  onHero,
  actions,
  onPress,
}: Props) {
  const theme = useTheme()
  const foreground = onHero ? '#FFFFFF' : theme.colors.text
  const frame = {
    alignSelf: onHero ? ('flex-start' as const) : ('center' as const),
    maxWidth: '100%' as const,
    marginVertical: (28 - MIN_TOUCH_TARGET) / 2,
  }
  const content = (
    <View style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: 'center' }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          minHeight: 28,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: onHero
            ? leading
              ? 'rgba(0,0,0,0.26)'
              : 'rgba(0,0,0,0.20)'
            : withAlpha(foreground, 0x14),
        }}
      >
        {leading ?? (
          <LucideIcon icon={UserPlusIcon} size={13} color={foreground} />
        )}
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 1,
            fontSize: theme.fontSize('xs') + 1,
            fontFamily: theme.fonts.semiBold,
            color: foreground,
          }}
        >
          {label}
        </Text>
        <LucideIcon
          icon={ChevronForwardIcon}
          size={12}
          color={withAlpha(foreground, 0xcc)}
        />
      </View>
    </View>
  )
  return actions ? (
    <PullDownMenu
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      actions={actions}
      style={frame}
    >
      {content}
    </PullDownMenu>
  ) : (
    <Button
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole='button'
      onPress={onPress}
      hitSlop={0}
      style={frame}
    >
      {content}
    </Button>
  )
}
