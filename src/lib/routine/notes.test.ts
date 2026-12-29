import { describe, expect, it } from 'vitest'
import { routineEntryId, type RoutineSettings } from '@/lib/routine/habits'
import {
  noteFor,
  notesById,
  noteTiming,
  occurrenceDay,
  partitionHabitNotes,
  pastOccurrences,
  routineNoteId,
  upcomingOccurrences,
} from '@/lib/routine/notes'
import {
  ROUTINE_HABITS,
  type RoutineEntry,
  type RoutineNote,
} from '@/types/routine'

const settings = (patch: Partial<RoutineSettings> = {}): RoutineSettings => ({
  habits: ROUTINE_HABITS,
  meetingDays: [3, 0],
  midweekPrepLeadDays: 2,
  weekendPrepLeadDays: 2,
  personalStudyGoal: { kind: 'perWeek', times: 1 },
  worshipDay: 3,
  ...patch,
})

const entry = (habit: RoutineEntry['habit'], on: string): RoutineEntry => ({
  id: routineEntryId(habit, on),
  habit,
  on,
  updatedAt: 1,
})

const note = (
  habit: RoutineNote['habit'],
  on: string,
  text = 'Note'
): RoutineNote => ({
  id: routineNoteId(habit, on),
  habit,
  on,
  note: text,
  updatedAt: 1,
})

describe('routine notes model', () => {
  it('keys daily notes by day and weekly notes by Monday with a distinct prefix', () => {
    expect(routineNoteId('bibleReading', '2026-12-12')).toBe(
      'note:bibleReading:2026-12-12'
    )
    expect(routineNoteId('worship', '2026-12-09')).toBe(
      'note:worship:2026-12-07'
    )
    expect(routineNoteId('worship', '2026-12-12')).toBe(
      'note:worship:2026-12-07'
    )
    expect(routineNoteId('worship', '2026-12-09')).not.toBe(
      routineEntryId('worship', '2026-12-09')
    )
  })

  it('resolves weekly occurrence days to the configured weekday or Monday for any day', () => {
    expect(occurrenceDay('worship', '2026-12-12', settings())).toBe(
      '2026-12-09'
    )
    expect(
      occurrenceDay('worship', '2026-12-12', settings({ worshipDay: null }))
    ).toBe('2026-12-07')
    expect(occurrenceDay('midweekPrep', '2026-12-14', settings())).toBe(
      '2026-12-16'
    )
    expect(occurrenceDay('weekendPrep', '2026-12-14', settings())).toBe(
      '2026-12-20'
    )
    expect(occurrenceDay('personalStudy', '2026-12-12', settings())).toBe(
      '2026-12-12'
    )
  })

  it('classifies past, current, and upcoming notes for daily and weekly habits', () => {
    const today = '2026-12-12'
    expect(noteTiming('bibleReading', '2026-12-11', today)).toBe('past')
    expect(noteTiming('bibleReading', '2026-12-12', today)).toBe('current')
    expect(noteTiming('bibleReading', '2026-12-13', today)).toBe('upcoming')

    expect(noteTiming('worship', '2026-12-02', today)).toBe('past')
    expect(noteTiming('worship', '2026-12-09', today)).toBe('current')
    expect(noteTiming('worship', '2026-12-16', today)).toBe('upcoming')
  })

  it('partitions habit notes into current, sorted upcoming, and reverse-sorted past', () => {
    const today = '2026-12-12'
    const all = [
      note('worship', '2026-11-18', 'Older'),
      note('worship', '2026-12-02', 'Last week'),
      note('worship', '2026-12-09', 'This week'),
      note('worship', '2026-12-30', 'Later'),
      note('worship', '2026-12-16', 'Next week'),
      note('bibleReading', '2026-12-12', 'Other habit'),
    ]
    const result = partitionHabitNotes('worship', all, today)
    expect(result.current?.note).toBe('This week')
    expect(result.upcoming.map((n) => n.note)).toEqual(['Next week', 'Later'])
    expect(result.past.map((n) => n.note)).toEqual(['Last week', 'Older'])

    const map = notesById(all)
    expect(noteFor(map, 'worship', '2026-12-12')?.note).toBe('This week')
    expect(noteFor(map, 'worship', '2026-12-18')?.note).toBe('Next week')
  })

  it('lists upcoming weekly occurrences including this week when still ahead', () => {
    expect(upcomingOccurrences('worship', settings(), '2026-12-14', 3)).toEqual(
      ['2026-12-16', '2026-12-23', '2026-12-30']
    )

    expect(upcomingOccurrences('worship', settings(), '2026-12-12', 3)).toEqual(
      ['2026-12-16', '2026-12-23', '2026-12-30']
    )

    expect(upcomingOccurrences('worship', settings(), '2026-12-16', 3)).toEqual(
      ['2026-12-23', '2026-12-30', '2027-01-06']
    )

    expect(
      upcomingOccurrences(
        'worship',
        settings({ worshipDay: null }),
        '2026-12-12',
        2
      )
    ).toEqual(['2026-12-14', '2026-12-21'])
  })

  it('lists upcoming and past occurrences for personal study on set days', () => {
    const studyDays = settings({
      personalStudyGoal: { kind: 'days', days: [2, 4] },
    })
    expect(
      upcomingOccurrences('personalStudy', studyDays, '2026-12-12', 4)
    ).toEqual(['2026-12-15', '2026-12-17', '2026-12-22', '2026-12-24'])

    expect(
      pastOccurrences(
        'personalStudy',
        studyDays,
        [entry('personalStudy', '2026-12-11')],
        [note('personalStudy', '2026-12-09')],
        '2026-12-12',
        4
      )
    ).toEqual(['2026-12-11', '2026-12-10', '2026-12-09', '2026-12-08'])
  })

  it('uses checked entry dates for past weekly occurrences when completed on another day', () => {
    expect(
      pastOccurrences(
        'worship',
        settings(),
        [entry('worship', '2026-12-03')],
        [],
        '2026-12-12',
        2
      )
    ).toEqual(['2026-12-03', '2026-11-25'])
  })
})
