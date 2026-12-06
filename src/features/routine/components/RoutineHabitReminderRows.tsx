import { type ReactElement } from 'react'
import { View } from 'react-native'
import DateTimePicker from '@/components/ui/DateTimePicker'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import InputRowSelect from '@/components/ui/inputs/InputRowSelect'
import i18n from '@/lib/locales'
import { habitName } from '@/lib/routine/habitNames'
import { habitReminderMode } from '@/lib/routine/reminders'
import {
  ROUTINE_HABITS,
  type RoutineHabit,
  type RoutineHabitReminder,
  type RoutineHabitReminders,
} from '@/types/routine'
import { timeOfDay } from '@/features/routine/components/RoutineReminderFields'
import { HABIT_ICONS } from '@/features/routine/lib/habitIcons'

export default function RoutineHabitReminderRows({
  habits,
  defaultTime,
  habitReminders,
  onChangeHabitReminder,
}: {
  habits: readonly RoutineHabit[]
  defaultTime: number
  habitReminders: RoutineHabitReminders
  onChangeHabitReminder: (
    habit: RoutineHabit,
    value: RoutineHabitReminder | undefined
  ) => void
}) {
  const rows: ((last: boolean) => ReactElement)[] = []
  for (const habit of ROUTINE_HABITS) {
    if (!habits.includes(habit)) continue
    const mode = habitReminderMode(habit, habitReminders)
    const customTime =
      mode === 'custom' ? (habitReminders[habit] as number) : defaultTime

    rows.push((last) => (
      <InputRowSelect
        key={habit}
        leftIcon={HABIT_ICONS[habit]}
        label={habitName(habit)}
        lastInSection={last}
        selectProps={{
          data: [
            {
              label: i18n.t('routine.reminder.modeDefault'),
              value: 'default' as const,
            },
            {
              label: i18n.t('routine.reminder.modeCustom'),
              value: 'custom' as const,
            },
            {
              label: i18n.t('routine.reminder.modeOff'),
              value: 'off' as const,
            },
          ],
          value: mode,
          onChange: ({ value }) => {
            if (value === mode) return
            if (value === 'default') onChangeHabitReminder(habit, undefined)
            else if (value === 'off') onChangeHabitReminder(habit, null)
            else onChangeHabitReminder(habit, defaultTime)
          },
        }}
      />
    ))

    if (mode === 'custom')
      rows.push((last) => (
        <InputRowContainer
          key={`${habit}-time`}
          label={i18n.t('routine.reminder.time')}
          indented
          lastInSection={last}
        >
          <View style={{ flex: 1, alignItems: 'flex-end' }}>
            <DateTimePicker
              value={timeOfDay(customTime)}
              onChange={(_event, date) => {
                if (date)
                  onChangeHabitReminder(
                    habit,
                    date.getHours() * 60 + date.getMinutes()
                  )
              }}
              iOSMode='time'
              testID={`routine-reminder-time-${habit}`}
            />
          </View>
        </InputRowContainer>
      ))
  }

  return <>{rows.map((row, index) => row(index === rows.length - 1))}</>
}
