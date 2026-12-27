import { describe, expect, it } from 'vitest'

import { allEventsStartDate } from '@/features/plans/lib/planDayDates'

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
