import { addDays, weekOfDayKey } from '@/lib/dayKeys'
import {
  entriesById,
  midweekMeetingDay,
  offsetInWeek,
  routineEntryId,
  weekdayOf,
  weekendMeetingDay,
  type RoutineSettings,
} from '@/lib/routine/habits'
import {
  isWeeklyHabit,
  type RoutineEntry,
  type RoutineHabit,
  type RoutineNote,
} from '@/types/routine'

export const routineNoteId = (habit: RoutineHabit, day: string): string =>
  `note:${routineEntryId(habit, day)}`

export type NotesById = ReadonlyMap<string, RoutineNote>

export const notesById = (notes: readonly RoutineNote[]): NotesById =>
  new Map(notes.map((note) => [note.id, note]))

export const noteFor = (
  byId: NotesById,
  habit: RoutineHabit,
  day: string
): RoutineNote | undefined => byId.get(routineNoteId(habit, day))

export function scheduledWeekday(
  habit: RoutineHabit,
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
): number | null {
  if (habit === 'worship') return settings.worshipDay
  if (habit === 'midweekPrep') return midweekMeetingDay(settings.meetingDays)
  if (habit === 'weekendPrep') return weekendMeetingDay(settings.meetingDays)
  return null
}

export function occurrenceDay(
  habit: RoutineHabit,
  day: string,
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
): string {
  if (!isWeeklyHabit(habit)) return day
  const week = weekOfDayKey(day)
  const weekday = scheduledWeekday(habit, settings)
  return weekday === null ? week : addDays(week, offsetInWeek(weekday))
}

export type RoutineNoteTiming = 'past' | 'current' | 'upcoming'

export function noteTiming(
  habit: RoutineHabit,
  day: string,
  today: string
): RoutineNoteTiming {
  const key = isWeeklyHabit(habit) ? weekOfDayKey(day) : day
  const currentKey = isWeeklyHabit(habit) ? weekOfDayKey(today) : today
  if (key === currentKey) return 'current'
  return key > currentKey ? 'upcoming' : 'past'
}

export type PartitionedHabitNotes = {
  current: RoutineNote | null
  upcoming: RoutineNote[]
  past: RoutineNote[]
}

export function partitionHabitNotes(
  habit: RoutineHabit,
  notes: readonly RoutineNote[],
  today: string
): PartitionedHabitNotes {
  const currentId = routineNoteId(habit, today)
  let current: RoutineNote | null = null
  const upcoming: RoutineNote[] = []
  const past: RoutineNote[] = []
  for (const note of notes) {
    if (note.habit !== habit) continue
    if (note.id === currentId) {
      current = note
      continue
    }
    const timing = noteTiming(habit, note.on, today)
    if (timing === 'upcoming') upcoming.push(note)
    else past.push(note)
  }
  upcoming.sort((a, b) => a.on.localeCompare(b.on))
  past.sort((a, b) => b.on.localeCompare(a.on))
  return { current, upcoming, past }
}

const DEFAULT_OCCURRENCE_COUNT = 8
const MAX_STUDY_LOOKBACK_DAYS = 120

export function upcomingOccurrences(
  habit: RoutineHabit,
  settings: Pick<
    RoutineSettings,
    'meetingDays' | 'worshipDay' | 'personalStudyGoal'
  >,
  today: string,
  count = DEFAULT_OCCURRENCE_COUNT
): string[] {
  if (isWeeklyHabit(habit)) {
    const thisWeek = weekOfDayKey(today)
    const weekday = scheduledWeekday(habit, settings)
    const days: string[] = []
    if (weekday !== null) {
      const thisWeekDay = addDays(thisWeek, offsetInWeek(weekday))
      if (thisWeekDay > today) days.push(thisWeekDay)
    }
    for (let offset = 1; days.length < count; offset++) {
      const week = addDays(thisWeek, offset * 7)
      days.push(weekday === null ? week : addDays(week, offsetInWeek(weekday)))
    }
    return days
  }

  if (
    habit === 'personalStudy' &&
    settings.personalStudyGoal.kind === 'days' &&
    settings.personalStudyGoal.days.length > 0
  ) {
    const allowed = new Set(settings.personalStudyGoal.days)
    const days: string[] = []
    for (
      let offset = 1;
      days.length < count && offset <= MAX_STUDY_LOOKBACK_DAYS;
      offset++
    ) {
      const day = addDays(today, offset)
      if (allowed.has(weekdayOf(day))) days.push(day)
    }
    return days
  }

  return Array.from({ length: count }, (_, index) => addDays(today, index + 1))
}

export function pastOccurrences(
  habit: RoutineHabit,
  settings: Pick<
    RoutineSettings,
    'meetingDays' | 'worshipDay' | 'personalStudyGoal'
  >,
  entries: readonly RoutineEntry[],
  notes: readonly RoutineNote[],
  today: string,
  count = DEFAULT_OCCURRENCE_COUNT
): string[] {
  const entryMap = entriesById(entries)
  const noteMap = notesById(notes)

  if (isWeeklyHabit(habit)) {
    const thisWeek = weekOfDayKey(today)
    const days: string[] = []
    for (let offset = 1; offset <= count; offset++) {
      const week = addDays(thisWeek, -offset * 7)
      const entry = entryMap.get(routineEntryId(habit, week))
      days.push(entry ? entry.on : occurrenceDay(habit, week, settings))
    }
    return days
  }

  if (
    habit === 'personalStudy' &&
    settings.personalStudyGoal.kind === 'days' &&
    settings.personalStudyGoal.days.length > 0
  ) {
    const allowed = new Set(settings.personalStudyGoal.days)
    const days: string[] = []
    for (
      let offset = 1;
      days.length < count && offset <= MAX_STUDY_LOOKBACK_DAYS;
      offset++
    ) {
      const day = addDays(today, -offset)
      if (
        allowed.has(weekdayOf(day)) ||
        entryMap.has(routineEntryId(habit, day)) ||
        noteMap.has(routineNoteId(habit, day))
      ) {
        days.push(day)
      }
    }
    return days
  }

  return Array.from({ length: count }, (_, index) =>
    addDays(today, -(index + 1))
  )
}
