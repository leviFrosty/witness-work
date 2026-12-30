import { describe, expect, it } from 'vitest'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { type RecurringPlan, RecurringPlanFrequencies } from '@/lib/recurrence'
import type { IncomingShare } from '@/features/buddies/lib/state'
import { DEFAULT_CONTACT_ACCESS, type SharedContactMeta } from '@/types/contact'
import type { Visit } from '@/types/visit'
import { buildScheduleDayIndex } from './scheduleDayIndex'
import { calendarEntries, layoutDay } from './calendarEntries'

const date = new Date(2026, 11, 31, 12)
const stored = normalizeDateForStorage(date)
const plan = { id: 'cart', date: stored, startTimeInMinutes: 540, minutes: 120 }
const series: RecurringPlan = {
  id: 'weekly',
  startDate: stored,
  recurrence: {
    frequency: RecurringPlanFrequencies.WEEKLY,
    interval: 1,
    endDate: null,
  },
  minutes: 120,
  startTimeInMinutes: 720,
}
const source = {
  index: buildScheduleDayIndex({}, [plan]),
  recurringPlans: [],
  visits: [],
  contacts: [],
  shares: [],
  now: new Date(2026, 11, 30).getTime(),
}
const share: IncomingShare = {
  from: 'amy',
  shareId: 'morning',
  type: 'plan',
  status: 'pending',
  receivedAt: 0,
  expiresAt: Number.MAX_SAFE_INTEGER,
  rev: 1,
  details: { d: '2026-12-31', s: 570, m: 60 },
}
describe('Calendar Day', () => {
  it('places the actual occurrence beside overlapping plans, keeping skipped and untimed slots off the clock', () => {
    const entries = calendarEntries(date, {
      ...source,
      recurringPlans: [
        {
          ...series,
          overrides: [{ date: stored, minutes: 45, startTimeInMinutes: 630 }],
        },
        { ...series, id: 'skip', deletedDates: [stored] },
        {
          ...series,
          id: 'any',
          overrides: [{ date: stored, anytime: true, minutes: 30 }],
        },
      ],
    })
    const { blocks, anytime } = layoutDay(entries, 30)
    expect(blocks).toMatchObject([
      { s: 540, m: 120, columns: 2, column: 0 },
      {
        s: 630,
        m: 45,
        column: 1,
        columns: 2,
        entry: { target: { kind: 'recurring', id: 'weekly', date } },
      },
    ])
    expect(anytime).toMatchObject([{ minutes: 30, target: { id: 'any' } }])
  })
  it('keeps time reports and Anytime plans off the clock, including stored noon dates', () => {
    const index = buildScheduleDayIndex(
      { 2026: { 11: [{ id: 'logged', date: stored, hours: 1, minutes: 30 }] } },
      [{ ...plan, anytime: true }]
    )
    const result = layoutDay(calendarEntries(date, { ...source, index }), 30)
    expect(result.blocks).toEqual([])
    expect(result.anytime).toMatchObject([
      { target: { kind: 'day' } },
      { target: { kind: 'report' }, minutes: 90 },
    ])
  })
  it('keeps true times and avoids obscuring a short entry or an overnight plan', () => {
    const index = buildScheduleDayIndex({}, [
      { ...plan, startTimeInMinutes: 1430, minutes: 45 },
    ])
    const today = layoutDay(calendarEntries(date, { ...source, index }), 30)
    expect(today.blocks).toMatchObject([
      { s: 1430, m: 30, entry: { minutes: 45 } },
    ])
    const next = layoutDay(
      calendarEntries(new Date(2027, 0, 1), { ...source, index }),
      30
    )
    expect(next.blocks).toMatchObject([
      { s: 0, m: 35, entry: { start: -10, minutes: 45 } },
    ])
  })
  it('uses personal linked minutes once and excludes declined or expired invitations', () => {
    const index = buildScheduleDayIndex({}, [
      {
        ...plan,
        buddyShare: { from: 'amy', shareId: 'morning', ownMinutes: true },
      },
    ])
    const shares = [
      { ...share, status: 'going' as const },
      { ...share, shareId: 'no', status: 'declined' as const },
      { ...share, shareId: 'old', expiresAt: 0 },
      { ...share, shareId: 'new' },
    ]
    expect(calendarEntries(date, { ...source, index, shares })).toMatchObject([
      { minutes: 120, target: { kind: 'day' } },
      { minutes: 60, target: { kind: 'share' } },
    ])
  })
  it('shows an open follow-up as a point in time, excluding dismissed, answered and orphan visits', () => {
    const contact = { id: 'a', name: 'Ada', createdAt: date }
    const visit: Visit = {
      isBibleStudy: false,
      id: 'v',
      contact: { id: 'a' },
      date: new Date(2026, 11, 28),
      followUp: { date, notifyMe: true },
    }
    const due = (visits: Visit[]) =>
      calendarEntries(date, { ...source, contacts: [contact], visits }).filter(
        (e) => e.target.kind === 'followUp'
      )
    const shared: SharedContactMeta = {
      scope: 'followUp',
      role: 'guest',
      spaceId: share.shareId,
      myMemberId: 'me',
      ownerMemberId: 'owner',
      pendingInvites: [],
      members: [
        {
          inboxId: share.from,
          name: 'Amy',
          role: 'owner',
          memberId: 'owner',
          joinedAt: 0,
        },
      ],
    }
    const sharedItems = (changes: Partial<SharedContactMeta>) =>
      calendarEntries(date, {
        ...source,
        index: buildScheduleDayIndex({}, []),
        contacts: [{ ...contact, shared: { ...shared, ...changes } }],
        visits: [visit],
        shares: [{ ...share, type: 'followUp', status: 'going' }],
      })
    expect(sharedItems({})).toMatchObject([{ target: { kind: 'followUp' } }])
    expect(sharedItems({ guestDismissedAt: 1 })).toEqual([])
    expect(sharedItems({ completionState: 'done' })).toEqual([])
    expect(
      sharedItems({
        myEffectiveAccess: { ...DEFAULT_CONTACT_ACCESS, followUps: false },
      })
    ).toEqual([])
    expect(due([visit])).toMatchObject([{ start: 720 }])
    expect(
      due([{ ...visit, followUp: { ...visit.followUp!, dismissed: true } }])
    ).toEqual([])
    expect(
      due([visit, { ...visit, id: 'reply', date, followUp: undefined }])
    ).toEqual([])
    expect(due([{ ...visit, contact: { id: 'gone' } }])).toEqual([])
  })
})
