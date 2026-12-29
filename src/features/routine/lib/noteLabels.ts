import moment from 'moment'
import {
  formatDate,
  formatDisplay,
  formatMonthDayCompact,
  formatWeekdayMonthDayCompact,
} from '@/lib/dates'
import { addDays, weekOfDayKey } from '@/lib/dayKeys'
import i18n from '@/lib/locales'
import { getNoteText, hasNote } from '@/lib/richText/notes'
import type { RoutineSettings } from '@/lib/routine/habits'
import { habitLabel } from '@/lib/routine/labels'
import { occurrenceDay, scheduledWeekday } from '@/lib/routine/notes'
import {
  isWeeklyHabit,
  type RoutineHabit,
  type RoutineNote,
} from '@/types/routine'

export function routineNotePreview(note?: RoutineNote): string | undefined {
  if (!note || !hasNote(note)) return undefined
  return getNoteText(note) || i18n.t('routine.notes.hasNoteA11y')
}

const sameYear = (a: string, b: string) => a.slice(0, 4) === b.slice(0, 4)

const formatDayForYear = (day: string, today: string): string => {
  const m = moment(day, 'YYYY-MM-DD')
  return sameYear(day, today)
    ? formatWeekdayMonthDayCompact(m)
    : formatDisplay(m, 'ddd, ll')
}

export function routineRelativeLabel({
  habit,
  day,
  today,
}: {
  habit: RoutineHabit
  day: string
  today: string
}): string | null {
  if (isWeeklyHabit(habit)) {
    const week = weekOfDayKey(day)
    const thisWeek = weekOfDayKey(today)
    if (week === thisWeek) return i18n.t('routine.notes.thisWeek')
    if (week === addDays(thisWeek, 7)) return i18n.t('routine.notes.nextWeek')
    if (week === addDays(thisWeek, -7)) return i18n.t('routine.notes.lastWeek')
    return null
  }
  if (day === today) return i18n.t('today')
  if (day === addDays(today, 1)) return i18n.t('tomorrow')
  if (day === addDays(today, -1)) return i18n.t('yesterday')
  return null
}

export function routineDateLabel({
  habit,
  day,
  today,
  settings,
  hasEntry = false,
}: {
  habit: RoutineHabit
  day: string
  today: string
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
  hasEntry?: boolean
}): string {
  if (
    isWeeklyHabit(habit) &&
    !hasEntry &&
    scheduledWeekday(habit, settings) === null
  ) {
    const week = weekOfDayKey(day)
    const m = moment(week, 'YYYY-MM-DD')
    const formatted = sameYear(week, today)
      ? formatMonthDayCompact(m)
      : formatDate(m, { style: 'medium' })
    return i18n.t('routine.notes.weekOf', { date: formatted })
  }
  const displayDay =
    isWeeklyHabit(habit) && !hasEntry
      ? occurrenceDay(habit, day, settings)
      : day
  return formatDayForYear(displayDay, today)
}

export function routineOccurrenceHeading({
  habit,
  day,
  today,
  settings,
  hasEntry = false,
}: {
  habit: RoutineHabit
  day: string
  today: string
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
  hasEntry?: boolean
}): string {
  const relative = routineRelativeLabel({ habit, day, today })
  const date = routineDateLabel({ habit, day, today, settings, hasEntry })
  return relative ? `${relative} · ${date}` : date
}

export function routineNoteEditorTitle({
  habit,
  day,
  today,
  settings,
  hasEntry = false,
}: {
  habit: RoutineHabit
  day: string
  today: string
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
  hasEntry?: boolean
}): string {
  const relative = routineRelativeLabel({ habit, day, today })
  const date =
    relative === i18n.t('today') ||
    relative === i18n.t('routine.notes.thisWeek')
      ? relative
      : routineDateLabel({ habit, day, today, settings, hasEntry })
  return i18n.t('routine.notes.editorTitle', {
    habit: habitLabel(habit),
    date,
  })
}
