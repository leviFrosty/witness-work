import Wrapper from '@/components/ui/layout/Wrapper'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { formatTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { withHabitReminder } from '@/lib/routine/reminders'
import { usePreferences } from '@/stores/preferences'
import type { RoutineHabit, RoutineHabitReminder } from '@/types/routine'
import RoutineHabitReminderRows from '@/features/routine/components/RoutineHabitReminderRows'
import { timeOfDay } from '@/features/routine/components/RoutineReminderFields'
import Group from '@/features/settings/components/shared/SettingsGroup'
import SettingsInputLayout from '@/features/settings/components/shared/SettingsInputLayout'
import SettingsScrollView from '@/features/settings/components/shared/SettingsScrollView'

export default function RoutineRemindersScreen() {
  const theme = useTheme()
  const habits = usePreferences((s) => s.routineHabits)
  const reminderTime = usePreferences((s) => s.routineReminderTime)
  const habitReminders = usePreferences((s) => s.routineHabitReminders)
  const set = usePreferences((s) => s.set)

  const changeHabitReminder = (
    habit: RoutineHabit,
    value: RoutineHabitReminder | undefined
  ) => {
    set({
      routineHabitReminders: withHabitReminder(habitReminders, habit, value),
    })
  }

  return (
    <SettingsInputLayout>
      <Wrapper insets='bottom'>
        <SettingsScrollView
          contentContainerStyle={{ gap: 30, paddingTop: 30, paddingBottom: 30 }}
          testID='routine-reminders-screen'
        >
          {habits.length === 0 ? (
            <Text style={{ color: theme.colors.textAlt, textAlign: 'center' }}>
              {i18n.t('routine.screen.noHabits')}
            </Text>
          ) : (
            <Group
              footer={i18n.t('routine.reminder.byHabitFooter', {
                time: formatTime(timeOfDay(reminderTime)),
              })}
            >
              <RoutineHabitReminderRows
                habits={habits}
                defaultTime={reminderTime}
                habitReminders={habitReminders ?? {}}
                onChangeHabitReminder={changeHabitReminder}
              />
            </Group>
          )}
        </SettingsScrollView>
      </Wrapper>
    </SettingsInputLayout>
  )
}
