import { describe, expect, it } from 'vitest'
import moment from 'moment'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import {
  RecurringPlanFrequencies,
  resolvePlannedContributionsForDay,
  type RecurringPlan,
} from '@/lib/recurrence'
import {
  changeInvitations,
  firstOccurrence,
  forgetRecurringBuddies,
  invitedOn,
  occurrenceId,
  recurringInvitations,
} from './recurringInvites'
import {
  buildOutgoingShares,
  planShareKey,
  shareEndsAt,
  shareWithdrawnAt,
} from './shares'
import { invitationEditParams, nextPlansForBuddy } from './planOccurrences'
import { reconcileLinkedPlans } from './linkedPlans'
import { pair, setup } from './testing/engineHarness'
import { incomingShareKey } from './state'

const date = (day: string) => moment(day, 'YYYY-MM-DD').hour(12).toDate()
const stored = (day: string) => normalizeDateForStorage(date(day))
const first = '2026-09-26'
const second = '2026-10-03'
const now = date('2026-09-23').getTime()
const weekly: RecurringPlan = {
  id: 'weekly',
  startDate: stored(first),
  minutes: 60,
  startTimeInMinutes: 540,
  recurrence: {
    frequency: RecurringPlanFrequencies.WEEKLY,
    interval: 1,
    endDate: null,
  },
  seriesBuddies: ['a'],
  updatedAt: now,
}

function specs(plan: RecurringPlan, at = now) {
  return buildOutgoingShares({
    dayPlans: [],
    recurringPlans: [plan],
    visits: [],
    contacts: [],
    now: at,
  })
}

describe('recurring Plan invitations', () => {
  it('offers the next eligible date per series for an existing invitation and leaves linked Plans alone', () => {
    const dayPlan = {
      id: 'one',
      date: stored(first),
      minutes: 90,
      startTimeInMinutes: 570,
    }
    const eligible = nextPlansForBuddy(
      [
        dayPlan,
        { ...dayPlan, id: 'invited', buddies: ['guest'] },
        {
          ...dayPlan,
          id: 'linked',
          buddyShare: { from: 'guest', shareId: 'share' },
        },
        { ...dayPlan, id: 'past', date: stored('2026-09-22') },
      ],
      [
        { ...weekly, buddyDates: { [first]: ['guest'] } },
        { ...weekly, id: 'already', seriesBuddies: ['guest'] },
      ],
      'guest',
      now
    )
    expect(eligible.map((p) => p.id)).toEqual([
      'one',
      occurrenceId(weekly, second),
    ])
    expect(invitationEditParams(eligible[0], ['guest'])).toMatchObject({
      existingDayPlanId: 'one',
      inviteBuddyIds: ['guest'],
    })
    const edit = invitationEditParams(eligible[1], ['guest'])
    expect(edit).toMatchObject({
      existingRecurringPlanId: 'weekly',
      inviteBuddyIds: ['guest'],
    })
    expect(moment(edit?.recurringPlanDate).format('YYYY-MM-DD')).toBe(second)
  })

  it('changes only the selected buddies across the series, keeping exceptions private', () => {
    const plan = {
      ...weekly,
      buddyDates: { [first]: ['a', 'guest'], [second]: [] },
    }
    const edited = changeInvitations(plan, first, ['guest', 'new'], 'all')
    expect(edited.seriesBuddies).toEqual(['new'])
    expect(invitedOn(edited, first)).toEqual(['guest', 'new'])
    expect(invitedOn(edited, second)).toEqual(['new'])
    const forgotten = forgetRecurringBuddies(plan, new Set(['guest', 'a']))!
    expect(invitedOn(forgotten, first)).toEqual([])
    expect(invitedOn(forgotten, second)).toEqual([])
    expect(invitedOn(forgotten, '2026-10-10')).toEqual([])
  })

  it('invites or removes on just one date without creating a time override or another contribution', () => {
    const plan = {
      ...weekly,
      seriesBuddies: undefined,
      ...changeInvitations({}, second, ['a'], 'instance'),
    }
    expect(specs(plan).map((s) => s.details.d)).toEqual([second])
    expect(plan.overrides).toBeUndefined()
    expect(
      resolvePlannedContributionsForDay(date(second), [], [plan])
    ).toHaveLength(1)
    expect(
      specs({ ...plan, ...changeInvitations(plan, second, [], 'instance') })
    ).toEqual([])
    const skip = {
      ...weekly,
      ...changeInvitations(weekly, first, [], 'instance'),
    }
    expect(specs(skip)[0].details.d).toBe(second)
  })

  it('rolls four weeks forward, respects skipped dates, end dates and effective details', () => {
    const upcoming = recurringInvitations([weekly], now)
    expect(upcoming).toHaveLength(4)
    expect(
      recurringInvitations([weekly], date('2026-09-30').getTime())[0].id
    ).toBe(upcoming[1].id)
    const plan = {
      ...weekly,
      note: 'series',
      deletedDates: [stored(first)],
      overrides: [
        { date: stored(second), minutes: 80, anytime: true, note: 'exception' },
      ],
      recurrence: { ...weekly.recurrence, endDate: stored(second) },
    }
    const projected = specs(plan)
    expect(projected).toHaveLength(1)
    expect(projected[0].details).toEqual({
      d: second,
      m: 80,
      note: 'exception',
    })
    const key = planShareKey(occurrenceId(plan, second))
    expect(projected[0].key).toBe(key)
    expect(
      shareEndsAt(key, { dayPlans: [], recurringPlans: [plan], visits: [] })
    ).toEqual(projected[0].endsAt)
    expect(
      shareWithdrawnAt(key, {
        dayPlans: [],
        deletedDayPlans: [],
        deletedRecurringPlans: [{ id: plan.id, deletedAt: now }],
        visits: [],
        deletedVisits: [],
      })
    ).toBe(now)
    expect(specs({ ...plan, id: 'split', buddySeriesId: plan.id })[0].key).toBe(
      key
    )
  })

  it('keeps a distant invitation local until its date enters the window', () => {
    const plan = { ...weekly, startDate: stored('2026-10-24') }
    expect(specs(plan)).toEqual([])
    expect(
      specs(plan, date('2026-09-26').getTime()).map((s) => s.details.d)
    ).toEqual(['2026-10-24'])
  })

  it('uses the actual first matching date for monthly weekday schedules', () => {
    const plan = {
      ...weekly,
      recurrence: {
        ...weekly.recurrence,
        frequency: RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY,
        monthlyByWeekdayConfig: { weekday: 6, weekOfMonth: 1 },
      },
    }
    expect(firstOccurrence(plan)).toEqual(date(second))
    expect(specs(plan).map((s) => s.details.d)).toEqual([second])
  })

  it('asks only the guests whose occurrence moved to confirm again, without advertising one-time proposals', async () => {
    const env = setup({ start: now })
    const host = env.user('Host', undefined, undefined, {
      planningEnabled: () => true,
    })
    const guest = env.user('Guest')
    await pair(host, guest)
    const plan = { ...weekly, seriesBuddies: [guest.inboxId] }
    const send = async (series: RecurringPlan) => {
      env.advance(1000)
      host.setShares(specs({ ...series, updatedAt: env.now() }))
      await host.engine.publishShares()
      await guest.engine.sync()
    }
    const key = (day: string) =>
      incomingShareKey(
        host.inboxId,
        host.engine.shareIdForKey(planShareKey(occurrenceId(plan, day)))
      )
    const share = (day: string) =>
      guest.store.getState().incomingShares[key(day)]
    await send(plan)
    expect(share(first).suggestFor).toBeUndefined()
    await guest.engine.replyToShare(key(first), 'going')
    await guest.engine.replyToShare(key(second), 'going')
    await host.engine.sync()
    const moved = {
      ...plan,
      overrides: [
        { date: stored(first), minutes: 60, startTimeInMinutes: 630 },
      ],
    }
    await send(moved)
    expect(share(first)).toMatchObject({
      status: 'pending',
      planChange: { reconfirm: true },
    })
    expect(share(second).status).toBe('going')
    await guest.engine.replyToShare(key(first), 'going')
    await host.engine.sync()
    await send({ ...moved, title: 'Updated' })
    expect(share(first)).toMatchObject({
      status: 'going',
      details: { title: 'Updated' },
    })
  })

  it('delivers ordinary invitations with one push per batch and independent answers, updates and cancellations', async () => {
    const env = setup({ start: now })
    const host = env.user('Host')
    const guest = env.user('Guest')
    await pair(host, guest)
    const plan = { ...weekly, seriesBuddies: [guest.inboxId] }
    const send = async (series?: RecurringPlan) => {
      env.advance(1000)
      host.setShares(series ? specs({ ...series, updatedAt: env.now() }) : [])
      await host.engine.publishShares()
      await guest.engine.sync()
    }
    const pushes = () =>
      env.fake.pushes.filter(
        (p) => p.inboxId === guest.inboxId && p.kind.startsWith('plan.')
      )
    const key = (day: string) =>
      incomingShareKey(
        host.inboxId,
        host.engine.shareIdForKey(planShareKey(occurrenceId(plan, day)))
      )
    const shares = () => guest.store.getState().incomingShares
    await send(plan)
    expect(Object.keys(shares())).toHaveLength(4)
    expect(pushes()).toHaveLength(1)
    await guest.engine.replyToShare(key(first), 'going')
    await guest.engine.replyToShare(key(second), 'declined')
    await host.engine.sync()
    const linked = reconcileLinkedPlans([], Object.values(shares()), {
      now,
    }).add
    expect(linked).toHaveLength(1)
    await send({ ...plan, title: 'Updated' })
    expect(pushes()).toHaveLength(1)
    expect(shares()[key(first)].status).toBe('going')
    expect(shares()[key(second)].status).toBe('declined')
    expect(
      reconcileLinkedPlans(linked, Object.values(shares()), { now }).update[0]
    ).toMatchObject({ id: linked[0].id, title: 'Updated' })
    await send({ ...plan, deletedDates: [stored(first)] })
    expect(shares()[key(first)].status).toBe('cancelled')
    expect(
      host.store.getState().shareReplies[shares()[key(first)].shareId]?.[
        guest.inboxId
      ]
    ).toBeUndefined()
    expect(shares()[key(second)].status).toBe('declined')
    expect(
      reconcileLinkedPlans(linked, Object.values(shares()), { now }).remove
    ).toEqual([linked[0].id])
    await send({
      ...plan,
      deletedDates: [stored(first)],
      startTimeInMinutes: 630,
    })
    expect(pushes()).toHaveLength(3)
    await send()
    expect(pushes()).toHaveLength(4)
    expect(Object.values(shares()).every((s) => s.status === 'cancelled')).toBe(
      true
    )
  })
})
