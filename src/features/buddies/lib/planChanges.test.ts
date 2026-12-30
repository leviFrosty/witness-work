import { describe, expect, it, vi } from 'vitest'
import { setLab } from '@/lib/labs'
import useServiceReport from '@/stores/serviceReport'
import type { DayPlan } from '@/types/timeEntry'
import {
  effectiveShareStatus,
  reconcileLinkedPlans,
  sharesJustAccepted,
} from '@/features/buddies/lib/linkedPlans'
import {
  buildOutgoingShares,
  planShareKey,
} from '@/features/buddies/lib/shares'
import { awaitsAnswer, incomingShareKey } from '@/features/buddies/lib/state'
import { pair, setup } from '@/features/buddies/lib/testing/engineHarness'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)

async function invited(lab = true) {
  const env = setup()
  setLab('buddyPlanning', lab)
  useServiceReport.setState({ dayPlans: [], deletedDayPlans: [] })
  const report = useServiceReport.getState()
  const plans = { dayPlans: [] as DayPlan[], recurringPlans: [] }
  const anna = env.user('Anna', plans)
  const sam = env.user('Sam')
  const getShares = () =>
    buildOutgoingShares({
      dayPlans: useServiceReport.getState().dayPlans,
      visits: [],
      contacts: [],
      now: env.now(),
    })
  const levi = env.user('Levi', undefined, undefined, { getShares })
  await pair(levi, anna)
  await pair(levi, sam)
  const tablet = env.user('Anna', undefined, anna.seed)
  await tablet.engine.sync()
  report.addDayPlan({
    id: 'sat',
    date: new Date(2026, 8, 26, 12),
    startTimeInMinutes: 540,
    minutes: 90,
    buddies: [anna.inboxId, sam.inboxId],
  })
  const id = levi.engine.shareIdForKey(planShareKey('sat'))
  const key = incomingShareKey(levi.inboxId, id)
  const share = (device = anna) => device.store.getState().incomingShares[key]
  const reply = (device = levi) =>
    device.store.getState().shareReplies[id]?.[anna.inboxId]
  const change = async (edit: Partial<DayPlan>) => {
    env.advance(60_000)
    report.updateDayPlan({ id: 'sat', ...edit })
    await levi.engine.publishShares()
    await anna.engine.sync()
  }
  await levi.engine.publishShares()
  await anna.engine.sync()
  await tablet.engine.sync()
  await sam.engine.sync()
  await anna.engine.replyToShare(key, 'going')
  await levi.engine.sync()
  await sam.engine.sync()
  expect(share(sam).people).toHaveLength(1)
  expect(reply()?.status).toBe('going')
  const [linked] = reconcileLinkedPlans([], [share()], { now: env.now() }).add
  plans.dayPlans.push({
    ...linked,
    buddyShare: { ...linked.buddyShare!, ownMinutes: true },
    minutes: 45,
    categoryId: 'custom',
    notifyMe: true,
    reminderOffsetMinutes: 30,
  })
  return {
    env,
    anna,
    sam,
    tablet,
    levi,
    id,
    key,
    share,
    reply,
    change,
    plans,
    getShares,
  }
}

describe('Plan reconfirmation', () => {
  it('removes Going, shows the previous start, and restores one linked Plan with personal settings', async () => {
    const { env, anna, sam, levi, id, key, share, reply, change, plans } =
      await invited()
    await change({ startTimeInMinutes: 600 })
    await sam.engine.sync()
    expect(reply()).toBeUndefined()
    expect(
      levi.store.getState().notifications.some((entry) => entry.shareKey === id)
    ).toBe(false)
    expect(share(sam).people).toBeUndefined()
    expect(share()).toMatchObject({
      status: 'pending',
      details: { s: 600 },
      planChange: { before: { s: 540 }, reconfirm: true },
    })
    const state = anna.store.getState()
    const notices = state.notifications.filter(
      (entry) => entry.shareKey === key
    )
    expect(notices.map((entry) => entry.kind)).toEqual(['shareUpdate'])
    expect(awaitsAnswer(notices[0], state, env.now())).toBe(true)
    const [old] = plans.dayPlans
    expect(effectiveShareStatus(share(), plans.dayPlans)).toBe('pending')
    for (const updatesOnly of [true, false]) {
      expect(
        reconcileLinkedPlans(plans.dayPlans, [share()], {
          now: env.now(),
          updatesOnly,
        })
      ).toEqual({
        add: [],
        update: [],
        remove: [old.id],
      })
    }
    plans.dayPlans = []
    await change({ title: 'Cart', minutes: 120 })
    expect(share().planChange?.before.s).toBe(540)
    const waiting = share()
    const before = anna.store.getState().incomingShares
    await anna.engine.replyToShare(key, 'going')
    await levi.engine.sync()
    expect(reply()?.status).toBe('going')
    expect(share().planChange).toBeUndefined()
    const accepted = sharesJustAccepted(
      before,
      anna.store.getState().incomingShares
    )
    const options = {
      now: env.now(),
      answered: accepted,
      deletedPlanIds: new Set([old.id]),
    }
    const { add } = reconcileLinkedPlans([], [share()], options)
    expect(add).toHaveLength(1)
    expect(add[0]).toMatchObject({
      id: old.id,
      startTimeInMinutes: 600,
      minutes: 45,
      title: 'Cart',
      categoryId: 'custom',
      notifyMe: true,
      reminderOffsetMinutes: 30,
      buddyShare: { ownMinutes: true },
    })
    expect(
      reconcileLinkedPlans(add, [waiting], {
        now: env.now(),
        updatesOnly: true,
      }).remove
    ).toEqual([])
    expect(reconcileLinkedPlans(add, [share()], options)).toEqual({
      add: [],
      update: [],
      remove: [],
    })
  })

  it('ignores an old device answering late and accepts a current decline on all devices', async () => {
    const { env, anna, tablet, levi, key, share, reply, change, getShares } =
      await invited()
    await change({ date: new Date(2026, 8, 27, 12) })
    env.advance(1000)
    await tablet.engine.replyToShare(key, 'going')
    await levi.engine.sync()
    expect(reply()).toBeUndefined()
    const organizerTablet = env.user('Levi', undefined, levi.seed, {
      getShares,
    })
    await organizerTablet.engine.sync()
    expect(reply(organizerTablet)).toBeUndefined()
    await tablet.engine.sync()
    expect(share(tablet).status).toBe('pending')
    env.advance(1000)
    await anna.engine.replyToShare(key, 'declined')
    for (const timer of anna.timers.splice(0)) timer.run()
    await vi.waitFor(async () => {
      await tablet.engine.sync()
      expect(share(tablet).status).toBe('declined')
    })
    await levi.engine.sync()
    expect(reply()?.status).toBe('declined')
    const stale = {
      id: 'old',
      date: new Date(),
      minutes: 60,
      buddyShare: { from: levi.inboxId, shareId: share().shareId },
    }
    expect(
      reconcileLinkedPlans([stale], [share()], {
        now: env.now(),
        updatesOnly: true,
      }).remove
    ).toEqual(['old'])
    expect(reconcileLinkedPlans([], [share()], { now: env.now() }).add).toEqual(
      []
    )
  })

  it('keeps a later Going across minor edits, but drops a queued answer when the time changes back', async () => {
    const { env, anna, levi, key, share, reply, change } = await invited()
    await change({
      title: 'Cart',
      note: 'Meet upstairs',
      location: { name: 'Library' },
      minutes: 120,
    })
    expect(share().status).toBe('going')
    expect(share().planChange).toMatchObject({
      noteChanged: true,
      before: { m: 90 },
      reconfirm: false,
    })
    expect(reply()?.status).toBe('going')
    await change({ anytime: true })
    expect(share().status).toBe('pending')
    await anna.engine.replyToShare(key, 'going')
    await levi.engine.sync()
    await change({ startTimeInMinutes: 630, title: 'Afternoon' })
    expect(share().status).toBe('going')
    expect(reply()?.status).toBe('going')
    env.offlineOps.add('event/put')
    await anna.engine.replyToShare(key, 'going')
    expect(share().unsentReplyRev).toBeDefined()
    env.offlineOps.delete('event/put')
    await change({ anytime: false, startTimeInMinutes: 540 })
    await levi.engine.sync()
    expect(share().status).toBe('pending')
    expect(share().unsentReplyRev).toBeUndefined()
    expect(reply()).toBeUndefined()
  })

  it('accepts Going from another device only for the current schedule, even after a move back', async () => {
    const { env, anna, tablet, key, change, share, plans } = await invited()
    await change({ startTimeInMinutes: 630 })
    await tablet.engine.sync()
    const before = anna.store.getState().incomingShares
    await tablet.engine.replyToShare(key, 'going')
    for (const timer of tablet.timers.splice(0)) timer.run()
    await vi.waitFor(async () => {
      await anna.engine.sync()
      expect(share().status).toBe('going')
    })
    const accepted = sharesJustAccepted(
      before,
      anna.store.getState().incomingShares
    )
    expect(accepted.has(key)).toBe(true)
    expect(
      reconcileLinkedPlans([], [share()], {
        now: env.now(),
        deletedPlanIds: new Set([plans.dayPlans[0].id]),
        answered: accepted,
      }).add
    ).toHaveLength(1)
    await change({ startTimeInMinutes: 540 })
    await anna.engine.sync()
    expect(share().status).toBe('pending')
    const fresh = env.user('Anna', undefined, anna.seed)
    await fresh.engine.sync()
    expect(share(fresh).status).toBe('pending')
  })

  it('keeps legacy invitations and the lab-off organizer behavior', async () => {
    const { change, share, reply } = await invited(false)
    await change({ startTimeInMinutes: 600 })
    expect(share().rsvpRev).toBeUndefined()
    expect(share().status).toBe('going')
    expect(reply()?.status).toBe('going')
  })
})
