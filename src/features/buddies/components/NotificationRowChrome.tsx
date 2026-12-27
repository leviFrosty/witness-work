import { View } from 'react-native'
import { X as XIcon } from 'lucide-react-native'
import IconButton from '@/components/ui/IconButton'
import { touchTargetFrame } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

const dismissFrame = {
  ...touchTargetFrame(16),
  marginTop: Number(touchTargetFrame(16).marginVertical) + 10,
}

export function NotificationDismissButton({
  onPress,
}: {
  onPress: () => void
}) {
  return (
    <IconButton
      icon={XIcon}
      size={16}
      style={dismissFrame}
      accessibilityLabel={i18n.t('dismiss')}
      onPress={onPress}
    />
  )
}

export function NotificationUnreadDot({ unread }: { unread: boolean }) {
  const theme = useTheme()
  if (!unread) return null
  return (
    <View
      accessibilityElementsHidden
      style={{
        position: 'absolute',
        top: -2,
        left: -2,
        width: 10,
        height: 10,
        borderRadius: 5,
        borderWidth: 1.5,
        borderColor: theme.colors.card,
        backgroundColor: theme.colors.accent,
      }}
    />
  )
}
