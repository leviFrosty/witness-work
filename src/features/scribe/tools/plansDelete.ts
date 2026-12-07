import { z } from 'zod/v4'
import {
  defineWriteTool,
  type ToolContext,
} from '@/features/scribe/tools/types'
import {
  addDays,
  oneLine,
  optionalDay,
  optionalRef,
  parseDay,
} from '@/features/scribe/tools/shared'
import {
  clockText,
  plansOnDay,
  type PlanOnDay,
} from '@/features/scribe/runtime/snapshot'
import {
  DEFAULT_START_TIME_IN_MINUTES,
  storedDayKey,
} from '@/lib/normalizeDate'
import type { CategoryTarget } from '@/features/scribe/proposals/model'

const PAST_DAYS = 31
const FUTURE_DAYS = 365
const MAX_LISTED = 6

const planCategory = (categoryId: string | undefined): CategoryTarget =>
  categoryId ? { type: 'existing', id: categoryId } : { type: 'standard' }

export default defineWriteTool({
  name: 'plans_delete',
  area: 'plans',
  destructive: true,
  description:
    "Propose canceling one Day Plan (p ref) or skipping one date of a Recurring Plan (r ref), only when the User asks to cancel or skip it. Send planRef or onDate (when the context doesn't list it); to move or edit a Day Plan, use plans_update instead.",
  input: z.strictObject({
    planRef: optionalRef,
    onDate: optionalDay,
  }),
  propose: (input, ctx) => {
    if ((input.planRef === null) === (input.onDate === null))
      return {
        ok: false,
        error: 'Send exactly one of planRef or onDate; the other null.',
      }
    const refValue = input.planRef ?? singlePlanRefOnDate(ctx, input.onDate!)
    if (typeof refValue !== 'string') return refValue

    const resolved = ctx.refs.resolve(refValue)
    if (!resolved || (resolved.kind !== 'p' && resolved.kind !== 'r'))
      return {
        ok: false,
        error: `Unknown plan ref ${refValue}. Use a p or r ref from the context or plans_list.`,
      }

    if (resolved.kind === 'r') {
      const recurring = ctx.stores.recurringPlans.find(
        (candidate) => candidate.id === resolved.id
      )
      if (!recurring)
        return {
          ok: false,
          error: `Recurring plan ${refValue} no longer exists. List plans again.`,
        }
      const onDay = plansOnDay(
        ctx.stores,
        ctx.refs,
        parseDay(resolved.date)
      ).find(
        (item): item is Extract<PlanOnDay, { type: 'recurring' }> =>
          item.type === 'recurring' && item.plan.id === recurring.id
      )
      if (!onDay)
        return {
          ok: false,
          error: `Plan ${refValue} is not scheduled on ${resolved.date}.`,
        }
      if (
        ctx.draft.effects.some(
          (effect) =>
            effect.kind === 'plan.delete' &&
            effect.target === 'recurring_date' &&
            effect.planId === recurring.id &&
            effect.planDate === resolved.date
        )
      )
        return {
          ok: false,
          error: 'That recurring plan date is already proposed to be skipped.',
        }
      return {
        ok: true,
        effects: [
          {
            kind: 'plan.delete',
            target: 'recurring_date',
            planId: recurring.id,
            planDate: resolved.date,
            minutes: onDay.minutes,
            startMinutes: onDay.startMinutes,
            anytime: onDay.anytime,
            category: planCategory(onDay.categoryId),
            title: onDay.title ? oneLine(onDay.title, 60) : null,
            expectUpdatedAt: recurring.updatedAt ?? null,
          },
        ],
      }
    }

    const plan = ctx.stores.dayPlans.find(
      (candidate) => candidate.id === resolved.id
    )
    if (!plan)
      return {
        ok: false,
        error: `Plan ${refValue} no longer exists. List plans again.`,
      }
    if (plan.buddyShare)
      return {
        ok: false,
        error:
          "This plan follows a buddy's invitation; the User can leave it in Schedule.",
      }
    if (
      ctx.draft.effects.some(
        (effect) =>
          effect.kind === 'plan.delete' &&
          effect.target === 'day' &&
          effect.planId === plan.id
      )
    )
      return {
        ok: false,
        error: 'That plan is already proposed for deletion.',
      }
    return {
      ok: true,
      effects: [
        {
          kind: 'plan.delete',
          target: 'day',
          planId: plan.id,
          planDate: storedDayKey(plan.date),
          minutes: plan.minutes,
          startMinutes: plan.anytime
            ? null
            : (plan.startTimeInMinutes ?? DEFAULT_START_TIME_IN_MINUTES),
          anytime: !!plan.anytime,
          category: planCategory(plan.categoryId),
          title: plan.title ? oneLine(plan.title, 60) : null,
          expectUpdatedAt: plan.updatedAt ?? null,
        },
      ],
    }
  },
})

function singlePlanRefOnDate(
  ctx: ToolContext,
  date: string
): string | { ok: false; error: string } {
  if (
    date < addDays(ctx.today, -PAST_DAYS) ||
    date > addDays(ctx.today, FUTURE_DAYS)
  )
    return { ok: false, error: 'That date is too far from today for a plan.' }
  const plans = plansOnDay(ctx.stores, ctx.refs, parseDay(date))
  if (plans.length === 1) return plans[0].ref
  if (!plans.length)
    return {
      ok: false,
      error: `There's no plan on ${date}. Check the day with plans_list.`,
    }
  const listed = plans
    .slice(0, MAX_LISTED)
    .map((plan) =>
      [
        plan.ref,
        plan.startMinutes === null ? 'anytime' : clockText(plan.startMinutes),
        `${plan.minutes}m`,
        ...(plan.title ? [JSON.stringify(oneLine(plan.title, 40))] : []),
        ...(plan.type === 'recurring' ? ['(recurring)'] : []),
      ].join(' ')
    )
    .join(', ')
  return {
    ok: false,
    error: `${date} has ${plans.length} plans: ${listed}. Send the planRef of the one the User means, or ask which.`,
  }
}
