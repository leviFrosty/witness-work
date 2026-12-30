import moment from 'moment'
import { atMinutesOfDay, combineDateAndStartTime } from '@/lib/normalizeDate'
import { savedReminderOffsetMinutes } from '@/lib/reminderSchedule'
import { reminderFireDate } from '@/lib/notificationOffset'
import type { DayPlan } from '@/types/timeEntry'
import type { BuddiesEngineDeps } from './engine'
import type { PlanSuggestion, ShareDetails, ShareInvite } from './schemas'
import { planShareDetails, planShareKey } from './shares'
import {
  type Buddy,
  type BuddyNotification,
  type IncomingShare,
  incomingShareKey,
  type ReceivedSuggestion,
} from './state'

type Time = Pick<PlanSuggestion, 'd' | 's'>
type Decision = NonNullable<ShareInvite['decision']>['result']

const day = (d: string) => moment(d, 'YYYY-MM-DD', true)
const starts = ({ d, s }: Pick<ShareDetails, 'd' | 's'>) =>
  atMinutesOfDay(day(d), s ?? 1440)

export function validSuggestion(
  details: ShareDetails,
  time: Time,
  now: number
) {
  if (!day(time.d).isValid()) return false
  const date = starts(time)
  return (
    date.format('YYYY-MM-DD') === time.d &&
    date.hours() * 60 + date.minutes() === time.s &&
    date.valueOf() > now &&
    starts(details).valueOf() > now &&
    (time.d !== details.d || time.s !== details.s)
  )
}

export function canSuggest(share: IncomingShare, now: number) {
  return (
    share.type === 'plan' &&
    share.status !== 'cancelled' &&
    share.suggestFor !== undefined &&
    share.expiresAt > now &&
    starts(share.details).valueOf() > now
  )
}

export function matchesPlan(
  plan: DayPlan,
  item: ReceivedSuggestion,
  now: number
) {
  return (
    !plan.buddyShare &&
    plan.id === item.planId &&
    !!plan.buddies?.includes(item.from) &&
    (plan.updatedAt ?? 0) === item.base &&
    item.expiresAt > now
  )
}

function move(plan: DayPlan, time: Time): Partial<DayPlan> {
  const date = starts(time).toDate()
  const offset = plan.anytime
    ? undefined
    : savedReminderOffsetMinutes(
        combineDateAndStartTime(plan.date, plan.startTimeInMinutes),
        plan
      )
  return {
    id: plan.id,
    date,
    startTimeInMinutes: time.s,
    anytime: undefined,
    ...(plan.notifications?.length
      ? {
          reminderOffsetMinutes: offset,
          notifications:
            offset === undefined
              ? []
              : plan.notifications.map((n) => ({
                  ...n,
                  date: reminderFireDate(date, offset),
                })),
        }
      : {}),
  }
}

export function suggestionOnUpdate(
  existing: IncomingShare | undefined,
  invite: ShareInvite
) {
  if (invite.type !== 'plan' || invite.suggestFor === undefined) return {}
  const capability = { suggestFor: invite.suggestFor }
  const prior = existing?.suggestion
  if (!prior || existing.status === 'cancelled') return capability
  const result =
    invite.decision?.rev === prior.rev ? invite.decision.result : undefined
  if (result === 'accepted') {
    if (invite.details.d !== prior.d || invite.details.s !== prior.s)
      return capability
  } else if (invite.suggestFor !== existing.suggestFor) return capability
  return {
    ...capability,
    suggestion: result ? { ...prior, result, unsent: false } : prior,
  }
}

export function createPlanSuggestions(
  deps: BuddiesEngineDeps,
  notify: (entry: Omit<BuddyNotification, 'read' | 'at'>) => void,
  shareIdForKey: (key: string) => string,
  deliver: () => Promise<void>,
  publish: () => Promise<void>
) {
  const { store, now } = deps
  const active = (id: string) =>
    store
      .getState()
      .buddies.find((b) => b.inboxId === id && b.status === 'active')
  const enabledFor = (buddy?: Pick<Buddy, 'local'>) =>
    Boolean(deps.planningEnabled?.()) &&
    ((deps.isEnabled?.() ?? true) || buddy?.local === true)
  const planFor = (id: string) =>
    deps.getPlans().dayPlans.find((p) => p.id === id)

  async function suggest(key: string, base: number, time: Time) {
    const share = store.getState().incomingShares[key]
    const buddy = share ? active(share.from) : undefined
    if (
      !enabledFor(buddy) ||
      !share ||
      !buddy ||
      !canSuggest(share, now()) ||
      share.suggestFor !== base ||
      !validSuggestion(share.details, time, now())
    )
      return 'stale' as const
    const rev = Math.max(now(), (share.suggestion?.rev ?? 0) + 1)
    store.setState((state) => ({
      incomingShares: {
        ...state.incomingShares,
        [key]: {
          ...share,
          suggestion: {
            v: 1,
            id: share.shareId,
            status: 'suggested',
            rev,
            base,
            d: time.d,
            s: time.s,
            unsent: true,
          },
        },
      },
    }))
    await deliver().catch(() => {})
    const latest = store.getState().incomingShares[key]?.suggestion
    if (latest?.rev !== rev) return 'stale' as const
    return latest.unsent ? ('queued' as const) : ('sent' as const)
  }

  async function sendPending(
    send: (buddy: Buddy, body: PlanSuggestion) => Promise<boolean>
  ) {
    if (!deps.planningEnabled?.()) return
    for (const key of Object.keys(store.getState().incomingShares)) {
      const share = store.getState().incomingShares[key]
      if (!share?.suggestion?.unsent || !canSuggest(share, now())) continue
      const buddy = active(share.from)
      if (!enabledFor(buddy)) continue
      const { unsent: _unsent, result: _result, ...body } = share.suggestion
      if (!buddy || !validSuggestion(share.details, body, now())) continue
      if (!(await send(buddy, body))) continue
      const latest = store.getState().incomingShares[key]
      const pending = latest?.suggestion
      if (pending?.rev !== body.rev) continue
      store.setState((state) => ({
        incomingShares: {
          ...state.incomingShares,
          [key]: {
            ...latest,
            suggestion: { ...pending, unsent: false },
          },
        },
      }))
    }
  }

  function receive(
    buddy: Buddy,
    source: { id: string; seq: number },
    body: PlanSuggestion
  ) {
    if (!deps.planningEnabled?.()) return
    const state = store.getState()
    const key = incomingShareKey(buddy.inboxId, body.id)
    if ((state.planSuggestions[key]?.rev ?? 0) >= body.rev) return
    const plan = deps
      .getPlans()
      .dayPlans.find(
        (p) =>
          p.buddies?.includes(buddy.inboxId) &&
          shareIdForKey(planShareKey(p.id)) === body.id
      )
    if (!plan || plan.buddyShare || (plan.updatedAt ?? 0) !== body.base) return
    const details = planShareDetails(plan)
    if (!validSuggestion(details, body, now())) return
    const item: ReceivedSuggestion = {
      ...body,
      from: buddy.inboxId,
      planId: plan.id,
      expiresAt: Math.min(starts(details).valueOf(), starts(body).valueOf()),
    }
    store.setState({
      planSuggestions: { ...state.planSuggestions, [key]: item },
      notifications: state.notifications.filter((n) => !about(n, item)),
    })
    notify({
      ...source,
      kind: 'shareReply',
      suggestion: 'proposed',
      from: buddy.inboxId,
      name: buddy.name,
      shareKey: body.id,
      shareType: 'plan',
    })
  }

  function about(n: BuddyNotification, item: ReceivedSuggestion) {
    return (
      n.suggestion === 'proposed' &&
      n.from === item.from &&
      n.shareKey === item.id
    )
  }

  function decide(item: ReceivedSuggestion, result: Decision) {
    const key = incomingShareKey(item.from, item.id)
    const current = store.getState().planSuggestions[key]
    const plan = planFor(item.planId)
    const buddy = active(item.from)
    if (
      !enabledFor(buddy) ||
      !buddy ||
      !current ||
      current.rev !== item.rev ||
      current.decision ||
      !plan ||
      !matchesPlan(plan, current, now()) ||
      !validSuggestion(planShareDetails(plan), current, now())
    )
      return false
    if (result === 'accepted') {
      if (!deps.moveDayPlan) return false
      deps.moveDayPlan(move(plan, current))
    }
    const updated = planFor(plan.id)
    if (!updated) return false
    store.setState((state) => ({
      planSuggestions: {
        ...state.planSuggestions,
        [key]: {
          ...current,
          base: updated.updatedAt ?? 0,
          decision: { rev: current.rev, result },
          expiresAt: starts(planShareDetails(updated)).valueOf(),
        },
      },
      notifications: state.notifications.filter((n) => !about(n, current)),
    }))
    void publish().catch(() => {})
    return true
  }

  function prune() {
    const state = store.getState()
    const stale = Object.entries(state.planSuggestions).filter(([, item]) => {
      const plan = planFor(item.planId)
      return !plan || !active(item.from) || !matchesPlan(plan, item, now())
    })
    if (!stale.length) return
    const kept = { ...state.planSuggestions }
    for (const [key] of stale) delete kept[key]
    store.setState({
      planSuggestions: kept,
      notifications: state.notifications.filter(
        (n) => !stale.some(([, item]) => about(n, item))
      ),
    })
  }

  return { suggest, sendPending, receive, decide, prune }
}
