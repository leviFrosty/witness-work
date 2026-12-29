import { invitedOn } from '@/features/buddies/lib/recurringInvites'
import moment from 'moment'
import {
  atMinutesOfDay,
  DEFAULT_START_TIME_IN_MINUTES,
} from '@/lib/normalizeDate'
import {
  type PlannedDayContribution,
  type RecurringPlan,
} from '@/lib/recurrence'
import type { DayPlan } from '@/types/timeEntry'
import {
  contributionAnytime,
  contributionStart,
  plansOnDay,
} from '@/features/buddies/lib/planOccurrences'
import {
  TIME_OF_DAY_START,
  matchesSharedSlot,
  sameCardSlot,
  timeOfDayFor,
} from '@/features/buddies/lib/card'
import type { BuddyCardDay } from '@/features/buddies/lib/schemas'
import {
  JOIN_REQUEST_LEAD_MS,
  MAX_OPEN_JOIN_REQUESTS,
  type BuddiesState,
  type IncomingJoinRequest,
  type OutgoingJoinRequest,
} from '@/features/buddies/lib/state'

type CardPlan = BuddyCardDay['p'][number]

export function joinRequestExpiry(d: string, s: number | undefined): number {
  return atMinutesOfDay(
    moment(d, 'YYYY-MM-DD'),
    s ?? DEFAULT_START_TIME_IN_MINUTES
  ).valueOf()
}

export type JoinRequestStatus =
  | { kind: 'canAsk'; expiresAt: number }
  | { kind: 'asked'; request: OutgoingJoinRequest; unsent: boolean }
  | { kind: 'none' }

export function joinRequestUnsent(
  request: Pick<OutgoingJoinRequest, 'rev' | 'sentRev'>
): boolean {
  return request.sentRev !== request.rev
}

export function joinRequestStatus(
  state: Pick<BuddiesState, 'askedToJoin' | 'incomingShares'>,
  to: string,
  d: string,
  plan: CardPlan,
  now: number
): JoinRequestStatus {
  const invited = Object.values(state.incomingShares).some(
    (share) =>
      share.from === to &&
      share.type === 'plan' &&
      share.details.d === d &&
      share.status !== 'cancelled' &&
      matchesSharedSlot(plan, share.details)
  )
  if (invited) return { kind: 'none' }

  const live = Object.values(state.askedToJoin).filter(
    (candidate) => !candidate.withdrawn && candidate.expiresAt > now
  )
  const request = live.find(
    (candidate) =>
      candidate.to === to && candidate.d === d && sameCardSlot(candidate, plan)
  )
  if (request)
    return { kind: 'asked', request, unsent: joinRequestUnsent(request) }
  const expiresAt = joinRequestExpiry(
    d,
    plan.s ?? (plan.t ? TIME_OF_DAY_START[plan.t] : undefined)
  )
  if (expiresAt - now < JOIN_REQUEST_LEAD_MS) return { kind: 'none' }
  const open = live.filter((candidate) => candidate.to === to)
  if (open.length >= MAX_OPEN_JOIN_REQUESTS) return { kind: 'none' }
  return { kind: 'canAsk', expiresAt }
}

export function findJoinRequestPlan(
  request: Pick<IncomingJoinRequest, 'd' | 's' | 't' | 'm'>,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
): PlannedDayContribution | undefined {
  const day = moment(request.d, 'YYYY-MM-DD').toDate()
  const contributions = plansOnDay(request.d, dayPlans, recurringPlans)
  if (request.t) {
    const matching = contributions.filter((contribution) => {
      const start = contributionStart(contribution, day)
      return (
        start !== undefined &&
        timeOfDayFor(start) === request.t &&
        Math.round(contribution.minutes) === request.m
      )
    })
    return matching.length === 1 ? matching[0] : undefined
  }
  const sameLength =
    request.s === undefined
      ? contributions.filter(
          (contribution) => Math.round(contribution.minutes) === request.m
        )
      : []
  return (
    (request.s !== undefined || request.m === undefined
      ? contributions.find(
          (contribution) => contributionStart(contribution, day) === request.s
        )
      : undefined) ??
    (contributions.length === 1 ? contributions[0] : undefined) ??
    (sameLength.length === 1 ? sameLength[0] : undefined)
  )
}

export function openJoinRequestsForPlan(
  plan: DayPlan | RecurringPlan,
  dayKey: string,
  requests: IncomingJoinRequest[],
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[],
  now: number
): IncomingJoinRequest[] {
  return requests.filter(
    (request) =>
      !request.dismissed &&
      !request.withdrawn &&
      request.expiresAt > now &&
      request.d === dayKey &&
      !(
        'recurrence' in plan ? invitedOn(plan, dayKey) : plan.buddies
      )?.includes(request.from) &&
      findJoinRequestPlan(request, dayPlans, recurringPlans)?.plan.id ===
        plan.id
  )
}

export type JoinRequestInvite =
  | { kind: 'invite'; update: Pick<DayPlan, 'id' | 'buddies'> }
  | {
      kind: 'invite'
      add: Omit<DayPlan, 'id' | 'notifyMe'>

      skipRecurringPlanId?: string
    }
  | { kind: 'linked'; organizer: string }
  | { kind: 'changed' }

export function joinRequestInvite(
  request: Pick<IncomingJoinRequest, 'from' | 'd' | 's' | 't' | 'm'>,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
): JoinRequestInvite {
  const match = findJoinRequestPlan(request, dayPlans, recurringPlans)
  if (match?.source === 'day' && match.plan.buddyShare)
    return { kind: 'linked', organizer: match.plan.buddyShare.from }
  if (match?.source === 'day') {
    const buddies = match.plan.buddies ?? []
    return {
      kind: 'invite',
      update: {
        id: match.plan.id,
        buddies: buddies.includes(request.from)
          ? buddies
          : [...buddies, request.from],
      },
    }
  }
  if (!match && plansOnDay(request.d, dayPlans, recurringPlans).length > 0)
    return { kind: 'changed' }
  const day = moment(request.d, 'YYYY-MM-DD')

  const anytime = match
    ? contributionAnytime(match, day.toDate())
    : request.s === undefined
  return {
    kind: 'invite',
    ...(match ? { skipRecurringPlanId: match.plan.id } : {}),
    add: {
      date: day.toDate(),
      startTimeInMinutes: anytime
        ? DEFAULT_START_TIME_IN_MINUTES
        : match
          ? contributionStart(match, day.toDate())
          : request.s,
      ...(anytime ? { anytime } : {}),
      minutes: match?.minutes ?? request.m ?? 60,
      title: match?.plan.title,
      location: match?.plan.location,
      categoryId: match?.plan.categoryId,
      buddies: [request.from],
      notifications: [],
    },
  }
}
