import type {
  RoutineHabit,
  RoutineHabitReminder,
  RoutineHabitReminderMode,
  RoutineHabitReminders,
} from '@/types/routine'

export const DEFAULT_ROUTINE_REMINDER_TIME = 19 * 60

export const isValidReminderTime = (time: unknown): time is number =>
  typeof time === 'number' &&
  Number.isInteger(time) &&
  time >= 0 &&
  time < 24 * 60

export const habitReminderMode = (
  habit: RoutineHabit,
  habitReminders?: RoutineHabitReminders
): RoutineHabitReminderMode => {
  const value = habitReminders?.[habit]
  if (value === null) return 'off'
  if (isValidReminderTime(value)) return 'custom'
  return 'default'
}

export const habitReminderTime = (
  habit: RoutineHabit,
  defaultTime: number,
  habitReminders?: RoutineHabitReminders
): number | null => {
  const value = habitReminders?.[habit]
  if (value === null) return null
  if (isValidReminderTime(value)) return value
  return defaultTime
}

export const withHabitReminder = (
  habitReminders: RoutineHabitReminders | undefined,
  habit: RoutineHabit,
  value: RoutineHabitReminder | undefined
): RoutineHabitReminders => {
  const next: RoutineHabitReminders = { ...habitReminders }
  if (value === undefined) delete next[habit]
  else next[habit] = value
  return next
}

export type RoutineReminderSummary = {
  kind: 'grouped' | 'custom' | 'allOff'
  customCount: number
  hasDefaultHabit: boolean
}

export function routineReminderSummary(
  habits: readonly RoutineHabit[],
  habitReminders?: RoutineHabitReminders
): RoutineReminderSummary {
  let defaultCount = 0
  let customCount = 0
  let offCount = 0
  for (const habit of habits) {
    const mode = habitReminderMode(habit, habitReminders)
    if (mode === 'default') defaultCount++
    else if (mode === 'custom') customCount++
    else offCount++
  }
  const overrides = customCount + offCount
  if (overrides === 0)
    return {
      kind: 'grouped',
      customCount: 0,
      hasDefaultHabit: habits.length > 0,
    }
  if (habits.length > 0 && offCount === habits.length)
    return { kind: 'allOff', customCount: offCount, hasDefaultHabit: false }
  return {
    kind: 'custom',
    customCount: overrides,
    hasDefaultHabit: defaultCount > 0,
  }
}
