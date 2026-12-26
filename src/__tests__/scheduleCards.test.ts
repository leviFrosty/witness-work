import { describe, expect, it } from 'vitest'
import {
  defaultScheduleCards,
  getEffectiveScheduleCards,
  keepUnknownScheduleCards,
} from '@/lib/scheduleCards'

describe('scheduleCards layout helpers', () => {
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
})
