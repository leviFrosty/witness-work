import moment from 'moment'
import { describe, expect, it } from 'vitest'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { RecurringPlanFrequencies, type RecurringPlan } from '@/lib/recurrence'
import type { DayPlan } from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import type { IncomingShare } from '@/features/buddies/lib/state'
import { invitationPreview } from './invitationPreview'
import { invitationConflicts } from '@/features/buddies/lib/invitationConflicts'

const thursday = '2026-10-08'
const nine = { s: 540, m: 120 }

const weeklyPlan = (
  id: string,
  fields: Partial<RecurringPlan> = {}
): RecurringPlan => ({
  id,
  startDate: normalizeDateForStorage('2026-10-01T12:00:00'),
  minutes: 120,
  startTimeInMinutes: 540,
  recurrence: {
    frequency: RecurringPlanFrequencies.WEEKLY,
    interval: 1,
    endDate: null,
  },
  ...fields,
})

const dayPlan = (id: string, fields: Partial<DayPlan> = {}): DayPlan => ({
  id,
  date: normalizeDateForStorage(`${thursday}T12:00:00`),
  minutes: 120,
  startTimeInMinutes: 540,
  ...fields,
})

const invite = (fields: Partial<IncomingShare> = {}): IncomingShare => ({
  from: 'anna',
  shareId: 's1',
  type: 'plan',
  rev: 1,
  details: { d: thursday, ...nine },
  expiresAt: Number.MAX_SAFE_INTEGER,
  receivedAt: 0,
  status: 'pending',
  ...fields,
})

const schedule = {
  dayPlans: [],
  recurringPlans: [],
  visits: [],
  incomingShares: {},
  now: moment(thursday).valueOf(),
  includeShared: true,
}

describe('Plan invitation conflicts', () => {
  it('separates private Plans from linked and invited Plans and respects own hours', () => {
    const linked = invite({ shareId: 'other', status: 'going' })
    const plans = [
      dayPlan('same'),
      dayPlan('overlaps', { startTimeInMinutes: 600, minutes: 60 }),
      dayPlan('before', { startTimeInMinutes: 480, minutes: 60 }),
      dayPlan('after', { startTimeInMinutes: 660 }),
      dayPlan('other day', {
        date: normalizeDateForStorage('2026-10-09T12:00:00'),
      }),
      dayPlan('linked', {
        buddyShare: { from: 'anna', shareId: 'other', ownMinutes: true },
        minutes: 30,
      }),
      dayPlan('invites', { buddies: ['mom'] }),
    ]
    const results = invitationConflicts(invite(), {
      ...schedule,
      dayPlans: plans,
      incomingShares: {
        target: invite(),
        linked,
        pending: invite({ shareId: 'second' }),
        cancelled: invite({ shareId: 'cancelled', status: 'cancelled' }),
        declined: invite({ shareId: 'declined', status: 'declined' }),
      },
    })
    expect(results.map((c) => [c.kind, c.minutes])).toEqual([
      ['private', 120],
      ['linked', 30],
      ['invited', 120],
      ['invitation', 120],
      ['private', 60],
    ])
    expect(
      results.flatMap((c) => (c.replace ? [c.replace.plan.id] : []))
    ).toEqual(['same', 'overlaps'])
    expect(
      invitationConflicts(invite({ details: { d: thursday, s: 600, m: 30 } }), {
        ...schedule,
        dayPlans: [plans[5]],
        incomingShares: { linked },
      })
    ).toEqual([])
  })

  it('never replaces a recurring date with invitations', () => {
    const recurringPlans = [weeklyPlan('group', { seriesBuddies: ['anna'] })]
    const [conflict] = invitationConflicts(invite(), {
      ...schedule,
      recurringPlans,
    })
    expect(conflict.kind).toBe('invited')
    expect(conflict.replace).toBeUndefined()
  })

  it('resolves this recurring occurrence with its actual time, skips and overrides', () => {
    const date = normalizeDateForStorage(`${thursday}T12:00:00`)
    const recurringPlans = [
      weeklyPlan('morning', { startTimeInMinutes: 480 }),
      weeklyPlan('evening', { startTimeInMinutes: 1080, minutes: 60 }),
      weeklyPlan('moved', {
        overrides: [{ date, minutes: 120, startTimeInMinutes: 720 }],
      }),
      weeklyPlan('skipped', { deletedDates: [date] }),
      weeklyPlan('anytime', {
        overrides: [{ date, minutes: 30, anytime: true }],
      }),
    ]
    const results = invitationConflicts(invite(), {
      ...schedule,
      recurringPlans,
    })
    expect(
      results.map((c) => [c.replace?.source, c.replace?.plan.id, c.start])
    ).toEqual([
      ['recurring', 'anytime', undefined],
      ['recurring', 'morning', 480],
    ])
  })

  it('treats anytime as the whole day and never replaces an ended Plan', () => {
    const dayPlans = [
      dayPlan('evening', { startTimeInMinutes: 1140 }),
      dayPlan('anytime', { anytime: true }),
      dayPlan('past'),
    ]
    const now = moment(thursday).hour(12).valueOf()
    expect(
      invitationConflicts(invite({ details: { d: thursday, m: 60 } }), {
        ...schedule,
        dayPlans,
        now,
      }).map((c) => c.replace?.plan.id)
    ).toEqual(['anytime', 'evening'])
    expect(
      invitationConflicts(invite(), {
        ...schedule,
        dayPlans: dayPlans.slice(0, 2),
      }).map((c) => c.replace?.plan.id)
    ).toEqual(['anytime'])
  })

  it('keeps dates distinct when a Plan runs past midnight', () => {
    const next = '2026-10-09'
    const overnight = invite({ details: { d: thursday, s: 1380, m: 120 } })
    const afterMidnight = dayPlan('late', {
      date: normalizeDateForStorage(next + 'T12:00:00'),
      startTimeInMinutes: 30,
    })
    const beforeMidnight = dayPlan('early', {
      startTimeInMinutes: 1380,
      minutes: 120,
    })
    const results = invitationConflicts(overnight, {
      ...schedule,
      dayPlans: [afterMidnight, beforeMidnight],
    })
    expect(results.map((c) => c.day)).toEqual([thursday, next])
    expect(
      invitationConflicts(invite({ details: { d: next, s: 0, m: 30 } }), {
        ...schedule,
        dayPlans: [beforeMidnight],
      })
    ).toMatchObject([{ day: thursday }])
  })

  it('includes open local and accepted buddy Follow-ups in the half-open time range without personal details', () => {
    const visit = (id: string, hour: number, dismissed = false): Visit => ({
      id,
      date: new Date(),
      contact: { id: 'contact' },
      isBibleStudy: false,
      followUp: {
        date: moment(thursday).hour(hour).toDate(),
        notifyMe: false,
        dismissed,
        topic: 'sensitive',
      },
    })
    const follow = invite({
      shareId: 'follow',
      type: 'followUp',
      status: 'going',
      details: { d: thursday, s: 570, firstName: 'sensitive' },
    })
    const result = invitationConflicts(invite(), {
      ...schedule,
      visits: [
        visit('before', 8),
        visit('start', 9),
        visit('dismissed', 10, true),
        visit('end', 11),
      ],
      incomingShares: {
        follow,
        untimed: invite({
          ...follow,
          shareId: 'no-time',
          details: { d: thursday },
        }),
      },
    })
    expect(result).toEqual([
      { kind: 'followUp', day: thursday, key: 'visit:start', start: 540 },
      {
        kind: 'followUp',
        day: thursday,
        key: 'anna|follow',
        from: 'anna',
        start: 570,
      },
    ])
  })
})

describe('Plan invitation preview', () => {
  it('places nearby Plans around the invitation without treating adjacent hours as conflicts', () => {
    const state = {
      ...schedule,
      dayPlans: [
        dayPlan('early', { startTimeInMinutes: 420, minutes: 60 }),
        dayPlan('before', { startTimeInMinutes: 480, minutes: 60 }),
        dayPlan('overlap', { startTimeInMinutes: 600, minutes: 60 }),
        dayPlan('after', { startTimeInMinutes: 660, minutes: 120 }),
      ],
    }
    const { blocks, conflicts } = invitationPreview(invite(), state)
    expect(blocks.map(({ s, m, columns }) => [s, m, columns])).toEqual([
      [0, 60, 1],
      [60, 120, 2],
      [120, 60, 2],
      [180, 60, 1],
    ])
    const last = blocks.at(-1)!
    expect(last.end - last.start).toBe(120 * 60000)
    expect(conflicts).toEqual(invitationConflicts(invite(), state))
    expect(conflicts.map((c) => c.replace?.plan.id)).toEqual(['overlap'])
  })
  it('uses a list without assigning a time to an anytime invitation', () => {
    const anytime = invite({ details: { d: thursday, m: 90 } })
    const { blocks, list } = invitationPreview(anytime, {
      ...schedule,
      dayPlans: [dayPlan('mine')],
      recurringPlans: [weeklyPlan('series', { anytime: true })],
    })
    expect(blocks).toEqual([])
    expect(list.map((item) => item.start)).toEqual([undefined, 540])
  })
  it('keeps the next day visible past midnight and excludes a linked copy', () => {
    const share = invite({ details: { d: thursday, s: 1410, m: 90 } })
    const { blocks, conflicts } = invitationPreview(share, {
      ...schedule,
      dayPlans: [
        dayPlan('linked', {
          startTimeInMinutes: 1410,
          buddyShare: { from: share.from, shareId: share.shareId, rev: 1 },
        }),
        dayPlan('next', {
          date: normalizeDateForStorage('2026-10-09T12:00:00'),
          startTimeInMinutes: 30,
          minutes: 60,
        }),
      ],
    })
    expect(blocks.map(({ s, m }) => [s, m])).toEqual([
      [60, 90],
      [120, 60],
    ])
    expect(conflicts.map((c) => c.day)).toEqual(['2026-10-09'])
  })
})
