import {
  CalendarDays as CalendarDaysIcon,
  LayoutGrid as LayoutGridIcon,
  LucideIcon as LucideIconType,
} from 'lucide-react-native'
import { Platform, StyleSheet, View } from 'react-native'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import Haptics from '@/lib/haptics'
import LucideIcon from '@/components/ui/LucideIcon'
import Button from '@/components/ui/Button'
import PointerTooltip from '@/components/ui/PointerTooltip'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'

export type ScheduleView = 'year' | 'month'

const PILL_HEIGHT = 36

const OPTIONS: {
  key: ScheduleView
  icon: LucideIconType
  label: () => string
}[] = [
  { key: 'year', icon: LayoutGridIcon, label: () => i18n.t('year') },
  { key: 'month', icon: CalendarDaysIcon, label: () => i18n.t('month') },
]

const ScheduleViewToggle = ({
  value,
  onChange,
}: {
  value: ScheduleView
  onChange: (view: ScheduleView) => void
}) => {
  const theme = useTheme()
  const verticalBleed = (MIN_TOUCH_TARGET - PILL_HEIGHT) / 2
  return (
    <View
      accessibilityRole='tablist'
      style={{
        flexDirection: 'row',
        gap: 2,
        padding: 2,
        borderRadius: 999,
        borderCurve: 'continuous',
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.card,
      }}
    >
      {OPTIONS.map(({ key, icon, label }) => {
        const active = key === value
        return (
          <PointerTooltip key={key} label={label()} effect='none'>
            <Button
              onPress={() => {
                if (active) return
                Haptics.selection()
                onChange(key)
              }}
              noTransform
              hitSlop={0}
              accessibilityRole={Platform.OS === 'ios' ? 'button' : 'tab'}
              accessibilityLabel={label()}
              accessibilityState={{ selected: active }}
              style={{
                width: MIN_TOUCH_TARGET,
                height: MIN_TOUCH_TARGET,
                marginVertical: -verticalBleed,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <View
                style={{
                  width: 42,
                  height: PILL_HEIGHT,
                  borderRadius: 999,
                  borderCurve: 'continuous',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: active
                    ? theme.colors.accentTranslucent
                    : 'transparent',
                }}
              >
                <LucideIcon
                  icon={icon}
                  size={theme.fontSize('lg')}
                  style={{
                    color: active ? theme.colors.accent : theme.colors.textAlt,
                  }}
                />
              </View>
            </Button>
          </PointerTooltip>
        )
      })}
    </View>
  )
}

export default ScheduleViewToggle
