import { View } from 'react-native'
import DateTimePicker from '@/components/ui/DateTimePicker'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import type { AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import {
  routineReminderSummary,
  type RoutineReminderSummary,
} from '@/lib/routine/reminders'
import type { RoutineHabit, RoutineHabitReminders } from '@/types/routine'

export const timeOfDay = (minutes: number): Date => {
  const today = new Date()
  return new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
    0,
    minutes
  )
}

const summaryLabel = (summary: RoutineReminderSummary): string => {
  if (summary.kind === 'allOff') return i18n.t('routine.reminder.summaryAllOff')
  if (summary.kind === 'custom')
    return i18n.t('routine.reminder.summaryCustom', {
      count: summary.customCount,
    })
  return i18n.t('routine.reminder.summaryGrouped')
}

export default function RoutineReminderFields({
  label,
  leftIcon,
  enabled,
  time,
  habits,
  habitReminders,
  onEnabledChange,
  onTimeChange,
  onCustomizePress,
}: {
  label?: string
  leftIcon?: AppIcon
  enabled: boolean
  time: number
  habits?: readonly RoutineHabit[]
  habitReminders?: RoutineHabitReminders
  onEnabledChange: (enabled: boolean) => void
  onTimeChange: (time: number) => void
  onCustomizePress?: () => void
}) {
  const theme = useTheme()
  const summary = habits ? routineReminderSummary(habits, habitReminders) : null
  const showCustomize =
    enabled &&
    !!onCustomizePress &&
    !!habits &&
    (habits.length > 1 || (habits.length === 1 && summary?.kind !== 'grouped'))
  const showDefaultTime =
    enabled && (!showCustomize || (summary?.hasDefaultHabit ?? true))

  return (
    <>
      <InputRowSwitch
        label={label ?? i18n.t('routine.reminder.label')}
        info={i18n.t('routine.reminder.info')}
        leftIcon={leftIcon}
        value={enabled}
        onValueChange={onEnabledChange}
        lastInSection={!showDefaultTime && !showCustomize}
      />
      {showDefaultTime && (
        <InputRowContainer
          label={i18n.t('routine.reminder.time')}
          indented={!!leftIcon}
          lastInSection={!showCustomize}
        >
          <View style={{ flex: 1, alignItems: 'flex-end' }}>
            <DateTimePicker
              value={timeOfDay(time)}
              onChange={(_event, date) => {
                if (date) onTimeChange(date.getHours() * 60 + date.getMinutes())
              }}
              iOSMode='time'
            />
          </View>
        </InputRowContainer>
      )}
      {showCustomize && summary && (
        <InputRowButton
          label={i18n.t('routine.reminder.byHabit')}
          indented={!!leftIcon}
          onPress={onCustomizePress}
          testID='routine-reminder-by-habit'
          lastInSection
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: theme.colors.textAlt, flexShrink: 1 }}>
              {summaryLabel(summary)}
            </Text>
            <IconButton icon={ChevronForwardIcon} />
          </View>
        </InputRowButton>
      )}
    </>
  )
}
