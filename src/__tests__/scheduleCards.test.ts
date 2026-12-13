import { describe, expect, it } from 'vitest'
import {
  addScheduleCard,
  defaultScheduleCards,
  describeScheduleCardChange,
  getEffectiveScheduleCards,
  keepUnknownScheduleCards,
  moveScheduleCard,
  removeScheduleCard,
  resizeScheduleCard,
  sameScheduleCards,
  stepScheduleCard,
  type ScheduleCardLayoutItem,
} from '@/lib/scheduleCards'

describe('scheduleCards layout helpers', () => {
  it('returns goal-based defaults when stored layout is null', () => {
    const withGoal = defaultScheduleCards({ hasMonthlyGoal: true })
    expect(withGoal.map((c) => `${c.id}:${c.size}`)).toEqual([
      'schedulePace:small',
      'goalCoverage:small',
      'assistant:wide',
      'calendarKey:wide',
    ])

    const withoutGoal = defaultScheduleCards({ hasMonthlyGoal: false })
    expect(withoutGoal.map((c) => `${c.id}:${c.size}`)).toEqual([
      'schedulePace:wide',
      'calendarKey:wide',
    ])

    const assistantOff = defaultScheduleCards({
      hasMonthlyGoal: true,
      includeAssistant: false,
    })
    expect(assistantOff.map((c) => c.id)).toEqual([
      'schedulePace',
      'goalCoverage',
      'calendarKey',
    ])
  })

  it('normalizes stored layouts, drops duplicates, and preserves unknown ids on write', () => {
    const defaults = defaultScheduleCards({ hasMonthlyGoal: true })
    const stored = [
      { id: 'schedulePace', size: 'wide' },
      { id: 'assistant', size: 'small' },
      { id: 'schedulePace', size: 'small' },
      { id: 'futureCardFromNewerApp', size: 'small' },
    ]
    const effective = getEffectiveScheduleCards(stored, defaults)
    expect(effective).toEqual([
      { id: 'schedulePace', size: 'wide' },
      { id: 'assistant', size: 'wide' },
    ])

    const saved = keepUnknownScheduleCards(stored, effective)
    expect(saved).toEqual([
      { id: 'schedulePace', size: 'wide' },
      { id: 'assistant', size: 'wide' },
      { id: 'futureCardFromNewerApp', size: 'small' },
    ])
  })

  it('adds, removes, resizes, moves, and steps cards cleanly', () => {
    const initial = defaultScheduleCards({ hasMonthlyGoal: true })

    const removed = removeScheduleCard(initial, 'assistant')
    expect(removed.map((c) => c.id)).toEqual([
      'schedulePace',
      'goalCoverage',
      'calendarKey',
    ])

    const readded = addScheduleCard(removed, 'assistant')
    expect(readded[0]).toEqual({ id: 'assistant', size: 'wide' })
    expect(addScheduleCard(readded, 'assistant')).toEqual(readded)

    const resized = resizeScheduleCard(readded, 'schedulePace', 'wide')
    expect(resized.find((c) => c.id === 'schedulePace')?.size).toBe('wide')
    expect(resizeScheduleCard(resized, 'calendarKey', 'small')).toEqual(resized)

    const moved = moveScheduleCard(resized, 'calendarKey', 'assistant')
    expect(moved[0].id).toBe('calendarKey')

    const stepped = stepScheduleCard(
      moved,
      moved.map((c) => c.id),
      'calendarKey',
      1
    )
    expect(stepped[1].id).toBe('calendarKey')
  })

  it('describes layout changes for analytics', () => {
    const before: ScheduleCardLayoutItem[] = [
      { id: 'schedulePace', size: 'small' },
      { id: 'goalCoverage', size: 'small' },
      { id: 'assistant', size: 'wide' },
    ]
    const after: ScheduleCardLayoutItem[] = [
      { id: 'followThrough', size: 'small' },
      { id: 'goalCoverage', size: 'wide' },
      { id: 'schedulePace', size: 'small' },
    ]
    expect(sameScheduleCards(before, before)).toBe(true)
    expect(sameScheduleCards(before, after)).toBe(false)
    expect(describeScheduleCardChange(before, after)).toEqual({
      cards: 'followThrough:small,goalCoverage:wide,schedulePace:small',
      card_count: 3,
      added: 1,
      removed: 1,
      resized: 1,
      moved: true,
    })
  })
})
