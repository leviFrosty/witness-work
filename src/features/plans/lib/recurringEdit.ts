import {
  localDayKey,
  storedDayKey,
  storedDateToLocalDate,
} from '@/lib/normalizeDate'
import { occurrencePlan } from '@/features/buddies/lib/recurringInvites'
import type { RecurringPlan } from '@/types/timeEntry'

type Fields = Pick<
  RecurringPlan,
  'minutes' | 'anytime' | 'startTimeInMinutes' | 'note' | 'noteDoc'
>

export function recurringFieldChanges(
  plan: RecurringPlan,
  day: Date,
  edited: Fields
) {
  const before = occurrencePlan(plan, day)
  const duration = edited.minutes !== before.minutes
  const time =
    !!edited.anytime !== !!before.anytime ||
    (!edited.anytime && edited.startTimeInMinutes !== before.startTimeInMinutes)
  const note =
    edited.note !== before.note ||
    JSON.stringify(edited.noteDoc) !== JSON.stringify(before.noteDoc)
  return {
    changed: duration || time || note,
    series: {
      minutes: duration ? edited.minutes : plan.minutes,
      startTimeInMinutes: time
        ? edited.startTimeInMinutes
        : plan.startTimeInMinutes,
      anytime: time ? edited.anytime : plan.anytime,
      note: note ? edited.note : plan.note,
      noteDoc: note ? edited.noteDoc : plan.noteDoc,
    },
  }
}

export function seriesExceptions(
  plan: RecurringPlan,
  day: Date,
  part: 'before' | 'from',
  replaceEditedDate = false
) {
  const boundary = localDayKey(day)
  const keep = (key: string) =>
    part === 'before' ? key < boundary : key >= boundary
  const dates = Object.entries(plan.buddyDates ?? {}).filter(([key]) =>
    keep(key)
  )
  return {
    buddyDates: dates.length ? Object.fromEntries(dates) : undefined,
    overrides: plan.overrides
      ?.filter((o) => {
        const key = storedDayKey(o.date)
        return keep(key) && !(replaceEditedDate && key === boundary)
      })
      .map((o) => ({ ...o, date: storedDateToLocalDate(o.date) })),
    deletedDates: plan.deletedDates
      ?.filter((d) => keep(storedDayKey(d)))
      .map(storedDateToLocalDate),
  }
}
