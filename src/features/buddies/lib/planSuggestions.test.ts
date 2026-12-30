import { describe, expect, it } from 'vitest'
import { normalizeDateForStorage, storedDayKey } from '@/lib/normalizeDate'
import type { DayPlan } from '@/types/timeEntry'
import { canSuggest, validSuggestion } from './planSuggestions'
import { planSuggestionSchema, shareReplySchema } from './schemas'
import { buildOutgoingShares } from './shares'
import { pair, setup } from './testing/engineHarness'

const time = { d: '2026-10-10', s: 630 }

async function invited(reconfirm = false) {
  const { user, now, advance, offlineOps } = setup()
  let enabled = true
  const planningEnabled = () => enabled
  const guest = user('Grace', undefined, undefined, { planningEnabled })
  const plan: DayPlan = {
    id: 'service',
    date: normalizeDateForStorage('2026-10-09T12:00:00'),
    startTimeInMinutes: 540,
    minutes: 90,
    buddies: [guest.inboxId],
    title: 'Morning',
    notifyMe: true,
    reminderOffsetMinutes: 30,
    notifications: [{ id: 'reminder', date: new Date('2026-10-09T08:30:00') }],
    updatedAt: now(),
  }
  const dayPlans: DayPlan[] = []
  const owner = user('Ava', { dayPlans, recurringPlans: [] }, undefined, {
    getShares: () =>
      buildOutgoingShares({ dayPlans, visits: [], contacts: [], now: now() }),
    planningEnabled,
    moveDayPlan: (update) =>
      Object.assign(plan, update, {
        updatedAt: plan.updatedAt! + 1,
        buddyRsvpRev: reconfirm ? plan.updatedAt! + 1 : undefined,
      }),
  })
  await pair(owner, guest)
  dayPlans.push(plan)
  await owner.engine.publishShares()
  await guest.engine.sync()
  const key = Object.keys(guest.store.getState().incomingShares)[0]
  const share = () => guest.store.getState().incomingShares[key]
  const suggest = (next = time) =>
    guest.engine.suggestPlanTime(key, share().suggestFor!, next)
  const proposal = () =>
    Object.values(owner.store.getState().planSuggestions)[0]
  return {
    user,
    owner,
    guest,
    key,
    plan,
    proposal,
    share,
    suggest,
    now,
    advance,
    offlineOps,
    disable: () => {
      enabled = false
    },
  }
}

describe('Plan time suggestions', () => {
  it('keeps suggestions separate from RSVPs, including retries, and sends a private decline', async () => {
    const { owner, guest, key, plan, proposal, share, suggest, offlineOps } =
      await invited()
    offlineOps.add('event/put')
    expect(await suggest()).toBe('queued')
    expect(share().status).toBe('pending')
    expect(share().suggestion?.unsent).toBe(true)
    offlineOps.clear()
    await guest.engine.sync()
    expect(share().suggestion?.unsent).toBe(false)
    await owner.engine.sync()
    expect(proposal()).toMatchObject(time)
    expect(owner.store.getState().shareReplies).toEqual({})
    await guest.engine.replyToShare(key, 'going')
    await owner.engine.sync()
    expect(
      owner.store
        .getState()
        .notifications.some((n) => n.suggestion === 'proposed')
    ).toBe(true)
    const before = { ...plan }
    expect(owner.engine.decidePlanTime(proposal(), 'declined')).toBe(true)
    await owner.engine.publishShares()
    await guest.engine.sync()
    expect(plan).toEqual(before)
    expect(share().status).toBe('going')
    expect(share().suggestion?.result).toBe('declined')
    expect(guest.store.getState().notifications[0].suggestion).toBe('declined')
    expect(owner.engine.decidePlanTime(proposal(), 'accepted')).toBe(false)
  })

  it('requires a fresh answer even when the new time was suggested by the guest', async () => {
    const { owner, guest, suggest, proposal, key, share } = await invited(true)
    await guest.engine.replyToShare(key, 'going')
    await owner.engine.sync()
    await suggest()
    await owner.engine.sync()
    expect(owner.engine.decidePlanTime(proposal(), 'accepted')).toBe(true)
    await owner.engine.publishShares()
    await guest.engine.sync()
    expect(share()).toMatchObject({
      status: 'pending',
      details: time,
      suggestion: { result: 'accepted' },
      planChange: { reconfirm: true },
    })
    expect(
      owner.store.getState().shareReplies[share().shareId]?.[guest.inboxId]
    ).toBeUndefined()
    await guest.engine.replyToShare(key, 'going')
    await owner.engine.sync()
    expect(
      owner.store.getState().shareReplies[share().shareId][guest.inboxId].status
    ).toBe('going')
  })

  it('moves only on organizer acceptance, preserves reminder and hours, and tells only the proposer why', async () => {
    const { user, owner, guest, plan, proposal, share, suggest } =
      await invited()
    const other = user('Rose')
    await pair(owner, other)
    plan.buddies!.push(other.inboxId)
    plan.updatedAt!++
    await owner.engine.publishShares()
    await other.engine.sync()
    await guest.engine.sync()
    expect(await suggest()).toBe('sent')
    await owner.engine.sync()
    expect(plan.startTimeInMinutes).toBe(540)
    expect(owner.engine.decidePlanTime(proposal(), 'accepted')).toBe(true)
    expect(storedDayKey(plan.date)).toBe(time.d)
    expect(plan).toMatchObject({
      minutes: 90,
      startTimeInMinutes: 630,
      title: 'Morning',
      notifications: [
        { id: 'reminder', date: new Date('2026-10-10T10:00:00') },
      ],
    })
    await owner.engine.publishShares()
    await guest.engine.sync()
    await other.engine.sync()
    expect(share().suggestion?.result).toBe('accepted')
    expect(share().status).toBe('pending')
    expect(share().details).toMatchObject(time)
    expect(guest.store.getState().notifications[0].suggestion).toBe('accepted')
    expect(
      Object.values(other.store.getState().incomingShares)[0]
    ).toMatchObject({ details: time })
    expect(other.store.getState().notifications.some((n) => n.suggestion)).toBe(
      false
    )
  })

  it('rejects superseded suggestions and stale organizer edits even before the next publish', async () => {
    const { owner, guest, plan, proposal, share, suggest } = await invited()
    await suggest()
    await owner.engine.sync()
    const old = proposal()
    await suggest({ ...time, s: 660 })
    await owner.engine.sync()
    expect(owner.engine.decidePlanTime(old, 'accepted')).toBe(false)
    plan.updatedAt!++
    plan.startTimeInMinutes = 570
    expect(owner.engine.decidePlanTime(proposal(), 'accepted')).toBe(false)
    await owner.engine.publishShares()
    await guest.engine.sync()
    expect(proposal()).toBeUndefined()
    expect(share().suggestion).toBeUndefined()
    expect(share().details.s).toBe(570)
  })

  it('expires at the earlier start, and refuses removed invitations and disabled Labs', async () => {
    const {
      owner,
      guest,
      plan,
      proposal,
      share,
      suggest,
      advance,
      now,
      disable,
    } = await invited()
    await suggest({ d: '2026-10-08', s: 540 })
    await owner.engine.sync()
    const pending = proposal()
    plan.buddies = []
    expect(owner.engine.decidePlanTime(pending, 'accepted')).toBe(false)
    plan.buddies = [guest.inboxId]
    advance(new Date('2026-10-08T09:00:00').getTime() - now())
    expect(owner.engine.decidePlanTime(pending, 'accepted')).toBe(false)
    expect(canSuggest({ ...share(), type: 'followUp' }, now())).toBe(false)
    expect(canSuggest({ ...share(), status: 'cancelled' }, now())).toBe(false)
    expect(canSuggest({ ...share(), suggestFor: undefined }, now())).toBe(false)
    disable()
    expect(await suggest()).toBe('stale')
    await owner.engine.publishShares()
    await guest.engine.sync()
    expect(share().suggestFor).toBeUndefined()
  })

  it('drops queued suggestions on cancellation and does not revive them on reinvitation', async () => {
    const { owner, guest, plan, key, share, suggest, offlineOps, proposal } =
      await invited()
    const base = share().suggestFor!
    offlineOps.add('event/put')
    expect(await suggest()).toBe('queued')
    offlineOps.clear()
    plan.buddies = []
    plan.updatedAt!++
    await owner.engine.publishShares()
    await guest.engine.sync()
    expect(share().status).toBe('cancelled')
    expect(share().suggestion).toBeUndefined()
    plan.buddies = [guest.inboxId]
    plan.updatedAt!++
    await owner.engine.publishShares()
    await guest.engine.sync()
    expect(share().status).toBe('pending')
    expect(await guest.engine.suggestPlanTime(key, base, time)).toBe('stale')
    await owner.engine.sync()
    expect(proposal()).toBeUndefined()
  })

  it('keeps a decline for retry and does not release a held RSVP when the decision arrives', async () => {
    const { owner, guest, key, share, suggest, offlineOps, proposal } =
      await invited()
    await suggest()
    await owner.engine.sync()
    await guest.engine.replyToShare(key, 'declined', { holdMs: 15000 })
    const held = share().replySendAt
    expect(held).toBeDefined()
    offlineOps.add('event/put')
    expect(owner.engine.decidePlanTime(proposal(), 'declined')).toBe(true)
    await owner.engine.publishShares().catch(() => {})
    offlineOps.clear()
    await owner.engine.sync()
    await guest.engine.sync()
    expect(share().suggestion?.result).toBe('declined')
    expect(share().replySendAt).toBe(held)
    await owner.engine.sync()
    expect(owner.store.getState().shareReplies).toEqual({})
  })

  it('rejects nonexistent, unchanged and past times and never parses a suggestion as attendance', () => {
    const now = new Date('2026-10-01').getTime()
    expect(validSuggestion(time, time, now)).toBe(false)
    expect(validSuggestion(time, { ...time, d: '2026-02-30' }, now)).toBe(false)
    expect(validSuggestion(time, { ...time, d: '2026-09-30' }, now)).toBe(false)
    const body = {
      v: 1,
      id: 'a'.repeat(22),
      status: 'suggested',
      rev: 1,
      base: 1,
      ...time,
    }
    expect(shareReplySchema.safeParse(body).success).toBe(false)
    expect(planSuggestionSchema.safeParse({ ...body, s: 1440 }).success).toBe(
      false
    )
    expect(planSuggestionSchema.parse({ ...body, message: 'text' })).toEqual(
      body
    )
  })
})
