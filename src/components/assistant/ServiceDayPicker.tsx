import { Pressable, View } from 'react-native'
import Text from '@/components/ui/MyText'
import PointerHover from '@/components/ui/PointerHover'
import useTheme from '@/contexts/theme'
import i18n, { TranslationKey } from '@/lib/locales'
import { orderedWeekdays } from '@/lib/monthPlanner'

const WEEKDAY_KEYS: readonly TranslationKey[] = [
  'availability.weekday.sun',
  'availability.weekday.mon',
  'availability.weekday.tue',
  'availability.weekday.wed',
  'availability.weekday.thu',
  'availability.weekday.fri',
  'availability.weekday.sat',
]

type Props = {
  selected: readonly number[]
  startOfWeek: number
  onToggle: (weekday: number) => void
  tone?: 'accent' | 'warn'
  meetingDays?: readonly number[]
  testIDPrefix?: string
}

const ServiceDayPicker = ({
  selected,
  startOfWeek,
  onToggle,
  tone = 'accent',
  meetingDays,
  testIDPrefix,
}: Props) => {
  const theme = useTheme()

  return (
    <View style={{ flexDirection: 'row', gap: 6 }}>
      {orderedWeekdays(startOfWeek).map((weekday) => {
        const isSelected = selected.includes(weekday)
        const isMeeting =
          tone === 'accent' && (meetingDays?.includes(weekday) ?? false)
        const selectedBg =
          tone === 'warn' ? theme.colors.warnTranslucent : theme.colors.accent
        const selectedBorder =
          tone === 'warn' ? theme.colors.warn : theme.colors.accent
        const selectedText =
          tone === 'warn' ? theme.colors.warnText : theme.colors.textInverse
        return (
          <PointerHover key={weekday} effect='highlight'>
            <Pressable
              testID={testIDPrefix ? `${testIDPrefix}-${weekday}` : undefined}
              onPress={() => onToggle(weekday)}
              accessibilityRole='checkbox'
              accessibilityState={{ checked: isSelected }}
              style={{
                flex: 1,
                height: 44,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.numbers.borderRadiusMd,
                borderWidth: 1,
                borderColor: isSelected ? selectedBorder : theme.colors.border,
                backgroundColor: isSelected ? selectedBg : theme.colors.card,
              }}
            >
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={{
                  fontSize: theme.fontSize('sm'),
                  fontFamily: theme.fonts.semiBold,
                  color: isSelected ? selectedText : theme.colors.text,
                }}
              >
                {i18n.t(WEEKDAY_KEYS[weekday])}
              </Text>
              {isMeeting ? (
                <View
                  style={{
                    position: 'absolute',
                    bottom: 5,
                    width: 4,
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: isSelected
                      ? theme.colors.textInverse
                      : theme.colors.warn,
                    opacity: isSelected ? 0.85 : 1,
                  }}
                />
              ) : null}
            </Pressable>
          </PointerHover>
        )
      })}
    </View>
  )
}

export default ServiceDayPicker
