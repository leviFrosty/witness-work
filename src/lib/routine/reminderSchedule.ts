import { addDays, localDayKey } from '@/lib/dayKeys'
import { todayItems, type RoutineSettings } from '@/lib/routine/habits'
import {
  DEFAULT_ROUTINE_REMINDER_TIME,
  habitReminderMode,
  habitReminderTime,
  isValidReminderTime,
} from '@/lib/routine/reminders'
import type {
  PersonalStudyGoal,
  RoutineEntry,
  RoutineHabit,
  RoutineHabitReminders,
} from '@/types/routine'

export const ROUTINE_REMINDER_DAYS = 7

export type RoutineReminderSources = {
  settings: RoutineSettings
  entries: readonly RoutineEntry[]

  remindAt: number

  habitReminders?: RoutineHabitReminders
}

export type RoutineReminderPreferences = {
  routineEnabled?: boolean
  routineReminders: boolean
  routineReminderTime: number
  routineHabitReminders?: RoutineHabitReminders
  routineHabits: readonly RoutineHabit[]
  meetingDays: readonly number[]
  midweekPrepLeadDays: number
  weekendPrepLeadDays: number
  personalStudyGoal: PersonalStudyGoal
  worshipDay: number | null
}

export function routineReminderSources(
  entries: readonly RoutineEntry[],
  prefs: RoutineReminderPreferences
): RoutineReminderSources | undefined {
  if (prefs.routineEnabled !== true || !prefs.routineReminders) return undefined
  if (prefs.routineHabits.length === 0) return undefined
  return {
    settings: {
      habits: prefs.routineHabits,
      meetingDays: prefs.meetingDays,
      midweekPrepLeadDays: prefs.midweekPrepLeadDays,
      weekendPrepLeadDays: prefs.weekendPrepLeadDays,
      personalStudyGoal: prefs.personalStudyGoal,
      worshipDay: prefs.worshipDay,
    },
    entries,
    remindAt: isValidReminderTime(prefs.routineReminderTime)
      ? prefs.routineReminderTime
      : DEFAULT_ROUTINE_REMINDER_TIME,
    ...(prefs.routineHabitReminders
      ? { habitReminders: prefs.routineHabitReminders }
      : {}),
  }
}

export const openHabitsOn = (
  sources: Pick<RoutineReminderSources, 'settings' | 'entries'>,
  day: string
): RoutineHabit[] =>
  todayItems(sources.settings, sources.entries, day)
    .filter((item) => !item.done)
    .map((item) => item.habit)

export const openRemindableHabitsOn = (
  sources: RoutineReminderSources,
  day: string
): RoutineHabit[] =>
  openHabitsOn(sources, day).filter(
    (habit) =>
      habitReminderTime(habit, sources.remindAt, sources.habitReminders) !==
      null
  )

export function routineReminderStillOpen(
  sources: RoutineReminderSources,
  day: string,
  habits?: readonly RoutineHabit[]
): boolean {
  const open = openRemindableHabitsOn(sources, day)
  if (!habits?.length) return open.length > 0
  return habits.some((habit) => open.includes(habit))
}

export type RoutineReminderDate = {
  date: Date
  day: string
  time: number
  habits: RoutineHabit[]
  custom: boolean
}

export function routineReminderDates(
  sources: RoutineReminderSources,
  now: number
): RoutineReminderDate[] {
  const today = localDayKey(new Date(now))
  const reminders: RoutineReminderDate[] = []
  for (let offset = 0; offset < ROUTINE_REMINDER_DAYS; offset++) {
    const day = addDays(today, offset)
    const open = openHabitsOn(sources, day)
    if (open.length === 0) continue
    const byTime = new Map<number, RoutineHabit[]>()
    for (const habit of open) {
      const time = habitReminderTime(
        habit,
        sources.remindAt,
        sources.habitReminders
      )
      if (time === null) continue
      const group = byTime.get(time)
      if (group) group.push(habit)
      else byTime.set(time, [habit])
    }
    if (byTime.size === 0) continue
    const [year, month, date] = day.split('-').map(Number)
    const sorted = [...byTime.entries()].sort(([a], [b]) => a - b)
    for (const [time, habits] of sorted) {
      reminders.push({
        date: new Date(year, month - 1, date, 0, time),
        day,
        time,
        habits,
        custom:
          habits.length === 1 &&
          habitReminderMode(habits[0], sources.habitReminders) === 'custom',
      })
    }
  }
  return reminders
}
