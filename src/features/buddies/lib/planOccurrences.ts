import { storedDateToLocalDate } from '@/lib/normalizeDate'
import type { RootStackParamList } from '@/types/rootStack'
import { INVITE_DAYS_AHEAD, occurrencePlan } from './recurringInvites'
import { planEndsAt } from './shares'
import moment from 'moment'
import { dayPlansByDayKey } from '@/lib/dayPlansByDay'
import {
  getPlansIntersectingDay,
  getEffectiveStartTimeInMinutesForRecurringPlan,
  isRecurringPlanAnytimeOnDate,
  resolvePlannedContributionsForDay,
  type PlannedDayContribution,
  type RecurringPlan,
} from '@/lib/recurrence'
import type { DayPlan } from '@/types/timeEntry'

export function plansOnDay(
  dayKey: string,
  dayPlans: DayPlan[],
  recurringPlans: RecurringPlan[]
): PlannedDayContribution[] {
  return resolvePlannedContributionsForDay(
    moment(dayKey, 'YYYY-MM-DD').toDate(),
    dayPlansByDayKey(dayPlans).get(dayKey) ?? [],
    recurringPlans
  )
}

export function contributionAnytime(
  contribution: PlannedDayContribution,
  day: Date
): boolean {
  return contribution.source === 'day'
    ? !!contribution.plan.anytime
    : isRecurringPlanAnytimeOnDate(contribution.plan, day)
}

export function contributionStart(
  contribution: PlannedDayContribution,
  day: Date,
  fallback?: number
): number | undefined {
  if (contributionAnytime(contribution, day)) return undefined
  return contribution.source === 'day'
    ? (contribution.plan.startTimeInMinutes ?? fallback)
    : getEffectiveStartTimeInMinutesForRecurringPlan(contribution.plan, day)
}

export type InviteTarget = DayPlan & { recurringPlanId?: string }

export function canInvite(plan: DayPlan, ids: string[], now: number) {
  return (
    !plan.buddyShare &&
    planEndsAt(plan) > now &&
    ids.some((id) => !plan.buddies?.includes(id))
  )
}

export function nextPlansForBuddy(
  dayPlans: DayPlan[],
  series: RecurringPlan[],
  id: string,
  now: number
) {
  const plans: InviteTarget[] = dayPlans.filter((plan) =>
    canInvite(plan, [id], now)
  )
  const remaining = new Set(series)
  const date = moment(now).startOf('day').hour(12)
  for (
    let i = 0;
    remaining.size && i <= INVITE_DAYS_AHEAD;
    i++, date.add(1, 'day')
  ) {
    const day = date.toDate()
    for (const plan of getPlansIntersectingDay(day, [...remaining])) {
      const instance = occurrencePlan(plan, day)
      if (!canInvite(instance, [id], now)) continue
      plans.push({ ...instance, recurringPlanId: plan.id })
      remaining.delete(plan)
    }
  }
  return plans.sort((a, b) => planEndsAt(a) - planEndsAt(b))
}

export function invitationEditParams(
  plan: InviteTarget,
  inviteBuddyIds: string[]
): RootStackParamList['PlanDay'] {
  const date = storedDateToLocalDate(plan.date).toISOString()
  return plan.recurringPlanId
    ? {
        existingRecurringPlanId: plan.recurringPlanId,
        recurringPlanDate: date,
        date,
        inviteBuddyIds,
      }
    : { existingDayPlanId: plan.id, date, inviteBuddyIds }
}
