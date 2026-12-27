import { isDayKey, monthOfDayKey } from '@/lib/dayKeys'
import type {
  DayPlan,
  RecurringPlan,
  TimeEntriesByYear,
} from '@/types/timeEntry'
import type { Visit } from '@/types/visit'
import { petDaysOut } from '@/features/pet/lib/currency'

export type PetActivityRecords = {
  serviceReports: TimeEntriesByYear
  visits: Pick<Visit, 'date' | 'receivedAt'>[]
  dayPlans: Pick<DayPlan, 'savedOn'>[]
  recurringPlans: Pick<RecurringPlan, 'savedOn'>[]
}

export function petActiveDays({
  serviceReports,
  visits,
  dayPlans,
  recurringPlans,
}: PetActivityRecords): Set<string> {
  const days = new Set(petDaysOut({ serviceReports, visits }).days)
  for (const plan of dayPlans)
    if (isDayKey(plan.savedOn)) days.add(plan.savedOn)
  for (const plan of recurringPlans)
    if (isDayKey(plan.savedOn)) days.add(plan.savedOn)
  return days
}

export function activeMonths(
  days: Iterable<string>,
  sinceKey: string,
  untilKey?: string
): number {
  const months = new Set<string>()
  for (const day of days) {
    if (day < sinceKey || (untilKey !== undefined && day > untilKey)) continue
    months.add(monthOfDayKey(day))
  }
  return months.size
}
