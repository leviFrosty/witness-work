import { describe, expect, it } from 'vitest'

import {
  allEventsStartDate,
  dayToPlan,
} from '@/features/plans/lib/planDayDates'

const day = (iso: string) => new Date(`${iso}T12:00:00`)

describe('allEventsStartDate', () => {
  it('keeps the series start when the occurrence stays on its day', () => {
    expect(
      allEventsStartDate(
        '2026-01-06T12:00:00.000Z',
        day('2026-10-20'),
        day('2026-10-20')
      )
    ).toEqual(day('2026-01-06'))
  })

  it('moves the series start as far as the occurrence moved', () => {
    expect(
      allEventsStartDate(
        new Date('2026-01-06T12:00:00.000Z'),
        day('2026-10-20'),
        day('2026-10-22')
      )
    ).toEqual(day('2026-01-08'))
    expect(
      allEventsStartDate(
        '2026-01-06T12:00:00.000Z',
        day('2026-10-20'),
        day('2026-10-19')
      )
    ).toEqual(day('2026-01-05'))
  })

  it('crosses a daylight saving change by whole days', () => {
    expect(
      allEventsStartDate(
        '2026-03-01T12:00:00.000Z',
        day('2026-03-07'),
        day('2026-03-09')
      )
    ).toEqual(day('2026-03-03'))
  })
})

describe('dayToPlan', () => {
  it('plans today before 6 PM', () => {
    expect(dayToPlan(new Date(2026, 9, 20, 9, 0)).getDate()).toBe(20)
    expect(dayToPlan(new Date(2026, 9, 20, 17, 59)).getDate()).toBe(20)
  })

  it('plans tomorrow from 6 PM', () => {
    expect(dayToPlan(new Date(2026, 9, 20, 18, 0)).getDate()).toBe(21)
    expect(dayToPlan(new Date(2026, 9, 20, 23, 30)).getDate()).toBe(21)
  })

  it('rolls over the end of the month', () => {
    const planned = dayToPlan(new Date(2026, 9, 31, 21, 0))
    expect([planned.getMonth(), planned.getDate()]).toEqual([10, 1])
  })
})
