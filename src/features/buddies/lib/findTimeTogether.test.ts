import moment from 'moment'
import { describe, expect, it } from 'vitest'
import { buildBuddyCardDays } from '@/features/buddies/lib/card'
import {
  adjustTime,
  layoutSchedule,
  covers,
  scheduleDays,
  suggestedDay,
  comparePlanTimes,
  togetherPlanDraft,
} from '@/features/buddies/lib/findTimeTogether'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { RecurringPlanFrequencies } from '@/lib/recurrence'

const nine = { s: 540, m: 120 }
const ten = { s: 600, m: 120 }
const day = new Date(2026, 9, 8, 15)

describe('comparePlanTimes', () => {
  it('proposes the intersection with everyone before distinct individual plans', () => {
    const halfPast = { s: 570, m: 60 }
    const overlap = { s: 600, m: 30 }
    expect(comparePlanTimes([nine], [[ten], [halfPast, halfPast]])).toEqual({
      overlaps: [overlap],
      times: [overlap, ten, halfPast, nine],
    })
  })

  it('keeps separate windows and merges duplicate coverage without changing the plans', () => {
    const late = { s: 650, m: 30 }
    const early = { s: 540, m: 30 }
    expect(
      comparePlanTimes(
        [ten, nine],
        [
          [late, early],
          [nine, ten],
        ]
      ).overlaps
    ).toEqual([early, late])
    expect(nine.m).toBe(120)
  })

  it('requires positive overlap and a plan from each person', () => {
    expect(comparePlanTimes([nine], [[{ s: 660, m: 30 }]]).overlaps).toEqual([])
    expect(comparePlanTimes([nine], [[ten], []]).overlaps).toEqual([])
    expect(comparePlanTimes([], [[ten]]).overlaps).toEqual([])
    expect(comparePlanTimes([nine], []).overlaps).toEqual([])
  })

  it('never turns an anytime, day-only or approximate plan into an exact time', () => {
    expect(
      comparePlanTimes([{ m: 60 }], [[{ t: 'm', m: 90 }], [{ m: 120 }]])
    ).toEqual({ overlaps: [], times: [] })
    expect(
      comparePlanTimes([nine], [[{ t: 'm', m: 90 }], [ten]]).overlaps
    ).toEqual([])
    expect(comparePlanTimes([nine], [[{ m: 60 }, ten]]).overlaps).toEqual([
      { s: 600, m: 60 },
    ])
  })

  it('includes recurring plans and respects their skipped dates', () => {
    const weekly = {
      id: 'weekly',
      startDate: normalizeDateForStorage('2026-10-01T12:00:00'),
      minutes: 120,
      startTimeInMinutes: 540,
      recurrence: {
        frequency: RecurringPlanFrequencies.WEEKLY,
        interval: 1,
        endDate: null,
      },
    }
    const mine = buildBuddyCardDays([], [weekly], day, 1)[0].p
    const moved = buildBuddyCardDays(
      [],
      [
        {
          ...weekly,
          overrides: [
            {
              date: normalizeDateForStorage(day),
              minutes: 30,
              startTimeInMinutes: 720,
            },
          ],
        },
      ],
      day,
      1
    )[0].p
    expect(comparePlanTimes(moved, [[ten]]).overlaps).toEqual([])
    expect(comparePlanTimes(mine, [[ten]]).overlaps).toEqual([
      { s: 600, m: 60 },
    ])
    expect(
      buildBuddyCardDays(
        [],
        [{ ...weekly, deletedDates: [normalizeDateForStorage(day)] }],
        day,
        1
      )
    ).toEqual([])
  })
})

describe('togetherPlanDraft', () => {
  it('starts a single editable plan with all selected buddies on the local day, including midnight', () => {
    const draft = togetherPlanDraft(day, ['a', 'b'], { s: 0, m: 75 })
    expect(moment(draft.date).format('YYYY-MM-DD')).toBe('2026-10-08')
    expect(draft.prefill).toEqual({
      buddies: ['a', 'b'],
      startTime: new Date(2026, 9, 8).toISOString(),
      minutes: 75,
    })
  })

  it('does not invent a time when no exact plans are shared', () => {
    expect(togetherPlanDraft(day, ['a']).prefill).toEqual({
      buddies: ['a'],
      anytime: true,
    })
  })
})

describe('scheduling assistant', () => {
  it('uses the full width outside overlaps and reuses a lane after a meeting ends', () => {
    const events = layoutSchedule([
      [nine, { s: 660, m: 90 }],
      [{ s: 630, m: 60 }, { m: 30 }],
      [{ s: 760, m: 10 }],
    ])
    expect(events.map(({ column, columns }) => [column, columns])).toEqual([
      [0, 2],
      [1, 2],
      [0, 2],
      [0, 1],
    ])
  })
  it('starts on the next exact group overlap, skipping past and approximate times', () => {
    const today = '2026-10-08'
    const tomorrow = '2026-10-09'
    const later = '2026-10-10'
    const calendar = [today, tomorrow, later].map((d) => ({ d, p: [nine] }))
    const days = scheduleDays(
      today,
      3,
      [
        calendar,
        calendar,
        [
          { d: today, p: [ten] },
          { d: tomorrow, p: [{ t: 'm', m: 120 }] },
          { d: later, p: [ten] },
        ],
      ],
      661
    )
    expect(days[0].match).toBeUndefined()
    expect(days[1].hasBuddyPlan).toBe(true)
    expect(days[1].match).toBeUndefined()
    expect(suggestedDay(days)).toMatchObject({
      key: later,
      proposal: { s: 600, m: 60 },
    })
  })
  it('uses the remaining part of an active overlap and clips overnight plans', () => {
    const d = '2026-10-08'
    const calendar = [{ d, p: [nine, { s: 1410, m: 120 }] }]
    const today = (minute: number) =>
      scheduleDays(d, 1, [calendar, calendar], minute)[0]
    expect(today(601).proposal).toEqual({ s: 615, m: 45 })
    expect(today(690).proposal).toEqual({ s: 1410, m: 30 })
    expect(today(1439).proposal.m).toBeGreaterThan(0)
    expect(today(1439).match).toBeUndefined()
    expect(suggestedDay(scheduleDays(d, 2, [[], []], 1439)).key).toBe(
      '2026-10-09'
    )
  })
  it('requires exact coverage of the whole selection for a checkmark', () => {
    expect(covers([nine, ten], { s: 545, m: 160 })).toBe(true)
    expect(covers([nine], { s: 545, m: 160 })).toBe(false)
    expect(covers([{ m: 120 }], nine)).toBe(false)
    expect(covers([], nine)).toBe(false)
  })
  it('moves and resizes in five-minute steps without collapsing a short plan', () => {
    expect(adjustTime(nine, 'move', 23, 5)).toEqual({ s: 565, m: 120 })
    expect(adjustTime(nine, 'start', -7, 5)).toEqual({ s: 535, m: 125 })
    expect(adjustTime(nine, 'end', 8, 5)).toEqual({ s: 540, m: 130 })
    expect(adjustTime(nine, 'end', -120, 5)).toEqual({ s: 540, m: 15 })
  })
  it('moves in quarter hours and keeps either edge within the day', () => {
    expect(adjustTime(nine, 'move', 26)).toEqual({ s: 570, m: 120 })
    expect(adjustTime(nine, 'move', -599)).toEqual({ s: 0, m: 120 })
    expect(adjustTime(nine, 'move', 1000)).toEqual({ s: 1320, m: 120 })
    expect(adjustTime(nine, 'start', 200)).toEqual({ s: 645, m: 15 })
    expect(adjustTime(nine, 'end', -200)).toEqual({ s: 540, m: 15 })
    expect(adjustTime(nine, 'end', 1000)).toEqual({ s: 540, m: 900 })
    expect(adjustTime({ s: 6, m: 8 }, 'start', 30)).toEqual({ s: 6, m: 8 })
  })
})
