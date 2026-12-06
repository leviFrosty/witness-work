import {
  ArrowDown as ArrowDownIcon,
  ArrowUp as ArrowUpIcon,
} from 'lucide-react-native'
import { StyleSheet } from 'react-native'
import {
  ArrowBackwardIcon,
  ArrowForwardIcon,
} from '@/components/ui/DirectionalIcon'
import Animated from 'react-native-reanimated'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

const ICONS = {
  up: ArrowUpIcon,
  down: ArrowDownIcon,
  backward: ArrowBackwardIcon,
  forward: ArrowForwardIcon,
}

export default function JumpToTodayButton({
  visible,
  direction,
  bottom,
  collapsedBottom,
  barsHidden = false,
  onPress,
}: {
  visible: boolean

  direction: 'up' | 'down' | 'backward' | 'forward'
  bottom: number
  collapsedBottom?: number
  barsHidden?: boolean
  onPress: () => void
}) {
  const theme = useTheme()
  const collapsedOffset =
    barsHidden && collapsedBottom !== undefined
      ? Math.max(0, bottom - collapsedBottom)
      : 0
  return (
    <Animated.View
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      style={{
        position: 'absolute',
        alignSelf: 'center',
        bottom,
        opacity: visible ? 1 : 0,
        transform: [{ translateY: (visible ? 0 : 12) + collapsedOffset }],
        transitionProperty: ['opacity', 'transform'],
        transitionDuration: 220,
      }}
    >
      <Button
        variant='glass'
        onPress={onPress}
        accessibilityLabel={i18n.t('today')}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          minHeight: MIN_TOUCH_TARGET,
          gap: 6,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderRadius: 999,
          borderCurve: 'continuous',
          backgroundColor: theme.colors.card,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          shadowColor: theme.colors.shadow,
          shadowOpacity: 0.22,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 4 },
          elevation: 4,
        }}
      >
        <LucideIcon
          icon={ICONS[direction]}
          size={theme.fontSize('md')}
          color={theme.colors.accent}
        />
        <Text
          style={{
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('md'),
          }}
        >
          {i18n.t('today')}
        </Text>
      </Button>
    </Animated.View>
  )
}
