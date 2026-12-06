import { describe, expect, it } from 'vitest'
import { routineEntryId } from '@/lib/routine/habits'
import {
  habitReminderMode,
  routineReminderSummary,
  withHabitReminder,
} from '@/lib/routine/reminders'
import {
  routineReminderDates,
  routineReminderSources,
  routineReminderStillOpen,
  type RoutineReminderPreferences,
} from '@/lib/routine/reminderSchedule'
import { buildReminderSchedule } from '@/lib/reminderSchedule'
import { ROUTINE_HABITS, type RoutineEntry } from '@/types/routine'

const prefs = (
  patch: Partial<RoutineReminderPreferences> = {}
): RoutineReminderPreferences => ({
  routineEnabled: true,
  routineReminders: true,
  routineReminderTime: 19 * 60,
  routineHabitReminders: {},
  routineHabits: ['bibleReading'],
  meetingDays: [3, 0],
  midweekPrepLeadDays: 2,
  weekendPrepLeadDays: 2,
  personalStudyGoal: { kind: 'perWeek', times: 1 },
  worshipDay: null,
  ...patch,
})

const read = (on: string): RoutineEntry => ({
  id: routineEntryId('bibleReading', on),
  habit: 'bibleReading',
  on,
  updatedAt: 1,
})

const studied = (on: string): RoutineEntry => ({
  id: routineEntryId('personalStudy', on),
  habit: 'personalStudy',
  on,
  updatedAt: 1,
})

const NOW = new Date(2026, 10, 5, 6).getTime()

describe('routine reminders', () => {
  it('stays off unless Routine and its reminder are both on', () => {
    expect(routineReminderSources([], prefs({ routineEnabled: false }))).toBe(
      undefined
    )
    expect(
      routineReminderSources([], prefs({ routineEnabled: undefined }))
    ).toBe(undefined)
    expect(routineReminderSources([], prefs({ routineReminders: false }))).toBe(
      undefined
    )
    expect(routineReminderSources([], prefs({ routineHabits: [] }))).toBe(
      undefined
    )
  })

  it('reminds each day at the chosen time with what is still open', () => {
    const sources = routineReminderSources([], prefs())!
    const dates = routineReminderDates(sources, NOW)
    expect(dates).toHaveLength(7)
    expect(dates[0]).toEqual({
      date: new Date(2026, 10, 5, 19, 0),
      day: '2026-11-05',
      time: 19 * 60,
      habits: ['bibleReading'],
      custom: false,
    })
  })

  it('skips a day once everything is done', () => {
    const sources = routineReminderSources([read('2026-11-05')], prefs())!
    const days = routineReminderDates(sources, NOW).map(({ day }) => day)
    expect(days).not.toContain('2026-11-05')
    expect(days).toContain('2026-11-06')
  })

  it('reminds about meeting prep from the start day the User picks', () => {
    const prepDays = (midweekPrepLeadDays: number) =>
      routineReminderDates(
        routineReminderSources(
          [],
          prefs({ routineHabits: ['midweekPrep'], midweekPrepLeadDays })
        )!,
        new Date(2026, 10, 2, 9).getTime()
      ).map(({ day }) => day)
    expect(prepDays(0)).toEqual(['2026-11-04'])
    expect(prepDays(2)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04'])
  })

  it('lists only the open habits in the scheduled notification', () => {
    const schedule = buildReminderSchedule({
      contacts: [],
      visits: [],
      plans: [],
      visitOffset: { amount: 1, unit: 'hours' },
      planOffset: { amount: 1, unit: 'hours' },
      routine: routineReminderSources(
        [read('2026-11-05')],
        prefs({ routineHabits: [...ROUTINE_HABITS] })
      )!,
      now: NOW,
    })
    const today = schedule.find((reminder) => reminder.day === '2026-11-05')
    expect(today).toMatchObject({
      id: 'witness-work-routine-2026-11-05',
      kind: 'routine',
    })
    expect(today?.habits).not.toContain('bibleReading')
    expect(today?.habits).toContain('personalStudy')
  })

  it('schedules separate notifications for habits with custom times and keeps others grouped', () => {
    const sources = routineReminderSources(
      [],
      prefs({
        routineHabits: ['bibleReading', 'personalStudy', 'worship'],
        routineReminderTime: 19 * 60,
        routineHabitReminders: {
          personalStudy: 7 * 60,
          worship: 20 * 60,
        },
      })
    )!
    const schedule = buildReminderSchedule({
      contacts: [],
      visits: [],
      plans: [],
      visitOffset: { amount: 1, unit: 'hours' },
      planOffset: { amount: 1, unit: 'hours' },
      routine: sources,
      now: NOW,
    })
    const today = schedule.filter((r) => r.day === '2026-11-05')
    expect(today).toHaveLength(3)
    expect(today[0]).toMatchObject({
      id: 'witness-work-routine-2026-11-05-420',
      date: new Date(2026, 10, 5, 7, 0),
      habits: ['personalStudy'],
      customRoutine: true,
    })
    expect(today[1]).toMatchObject({
      id: 'witness-work-routine-2026-11-05',
      date: new Date(2026, 10, 5, 19, 0),
      habits: ['bibleReading'],
    })
    expect(today[1].customRoutine).toBeUndefined()
    expect(today[2]).toMatchObject({
      id: 'witness-work-routine-2026-11-05-1200',
      date: new Date(2026, 10, 5, 20, 0),
      habits: ['worship'],
      customRoutine: true,
    })
  })

  it('groups habits that share the same custom reminder time', () => {
    const sources = routineReminderSources(
      [],
      prefs({
        routineHabits: ['bibleReading', 'personalStudy', 'worship'],
        routineReminderTime: 19 * 60,
        routineHabitReminders: {
          bibleReading: 7 * 60,
          personalStudy: 7 * 60,
        },
      })
    )!
    const today = routineReminderDates(sources, NOW).filter(
      (r) => r.day === '2026-11-05'
    )
    expect(today).toEqual([
      {
        date: new Date(2026, 10, 5, 7, 0),
        day: '2026-11-05',
        time: 7 * 60,
        habits: ['bibleReading', 'personalStudy'],
        custom: false,
      },
      {
        date: new Date(2026, 10, 5, 19, 0),
        day: '2026-11-05',
        time: 19 * 60,
        habits: ['worship'],
        custom: false,
      },
    ])
  })

  it('omits habits whose reminder is turned off', () => {
    const sources = routineReminderSources(
      [],
      prefs({
        routineHabits: ['bibleReading', 'personalStudy'],
        routineHabitReminders: {
          bibleReading: null,
          personalStudy: null,
        },
      })
    )!
    expect(routineReminderDates(sources, NOW)).toEqual([])
  })

  it('skips only the completed custom habit while keeping remaining reminders', () => {
    const sources = routineReminderSources(
      [studied('2026-11-05')],
      prefs({
        routineHabits: ['bibleReading', 'personalStudy', 'worship'],
        routineHabitReminders: {
          personalStudy: 7 * 60,
          worship: 20 * 60,
        },
      })
    )!
    const today = routineReminderDates(sources, NOW).filter(
      (r) => r.day === '2026-11-05'
    )
    expect(today.map((r) => r.habits)).toEqual([['bibleReading'], ['worship']])
  })

  it('retracts a presented single-habit notification once that habit is done or muted', () => {
    const doneStudy = routineReminderSources(
      [studied('2026-11-05')],
      prefs({
        routineHabits: ['bibleReading', 'personalStudy'],
        routineHabitReminders: { personalStudy: 7 * 60 },
      })
    )!
    expect(
      routineReminderStillOpen(doneStudy, '2026-11-05', ['personalStudy'])
    ).toBe(false)
    expect(
      routineReminderStillOpen(doneStudy, '2026-11-05', ['bibleReading'])
    ).toBe(true)
    expect(
      routineReminderStillOpen(doneStudy, '2026-11-05', [
        'bibleReading',
        'personalStudy',
      ])
    ).toBe(true)
    expect(routineReminderStillOpen(doneStudy, '2026-11-05')).toBe(true)

    const mutedReading = routineReminderSources(
      [],
      prefs({
        routineHabits: ['bibleReading', 'personalStudy'],
        routineHabitReminders: { bibleReading: null },
      })
    )!
    expect(
      routineReminderStillOpen(mutedReading, '2026-11-05', ['bibleReading'])
    ).toBe(false)
  })

  it('summarizes and updates per-habit overrides only for enabled habits', () => {
    expect(
      routineReminderSummary(['bibleReading', 'worship'], {
        personalStudy: 7 * 60,
      })
    ).toEqual({ kind: 'grouped', customCount: 0, hasDefaultHabit: true })

    expect(
      routineReminderSummary(['bibleReading', 'personalStudy', 'worship'], {
        personalStudy: 7 * 60,
        worship: null,
      })
    ).toEqual({ kind: 'custom', customCount: 2, hasDefaultHabit: true })

    expect(
      routineReminderSummary(['bibleReading', 'personalStudy'], {
        bibleReading: 7 * 60,
        personalStudy: 20 * 60,
      })
    ).toEqual({ kind: 'custom', customCount: 2, hasDefaultHabit: false })

    expect(
      routineReminderSummary(['bibleReading', 'personalStudy'], {
        bibleReading: null,
        personalStudy: null,
      })
    ).toEqual({ kind: 'allOff', customCount: 2, hasDefaultHabit: false })

    const setCustom = withHabitReminder({}, 'personalStudy', 7 * 60)
    expect(habitReminderMode('personalStudy', setCustom)).toBe('custom')
    const setOff = withHabitReminder(setCustom, 'personalStudy', null)
    expect(habitReminderMode('personalStudy', setOff)).toBe('off')
    const reset = withHabitReminder(setOff, 'personalStudy', undefined)
    expect(reset).toEqual({})
    expect(habitReminderMode('personalStudy', reset)).toBe('default')
  })
})
