import { useMemo } from 'react'
import moment from 'moment'
import { useShallow } from 'zustand/react/shallow'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import useProjectedTotal from '@/hooks/useProjectedTotal'
import {
  generateRecommendation,
  proposedPlanLocalDay,
  type Recommendation,
} from '@/lib/assistantRecommendation'
import { entryMinutes } from '@/lib/entryMinutes'
import {
  applyDayEdits,
  collectExistingMonthPlans,
  collectPastDays,
  otherWeekdays,
  type PlannedMonthDay,
} from '@/lib/monthPlanner'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import { momentStoredDate, normalizeDateForStorage } from '@/lib/normalizeDate'
import {
  projectStandardAddition,
  type ProjectedTotalResult,
} from '@/lib/projectedTotal'
import { getMonthsReports } from '@/lib/serviceReport'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'

export type MonthPlanModel = {
  goalMinutes: number
  loggedMinutes: number
  existingPlannedMinutes: number
  proposedMinutes: number
  plannedMinutes: number
  projectedMinutes: number
  remainingGapMinutes: number
  reachesGoal: boolean
  alreadyOnTrack: boolean
  projection: ProjectedTotalResult
  today: Date
  recommendation: Recommendation | null
  plans: PlannedMonthDay[]
  proposedByDay: Map<number, number>
  existingByDay: Map<number, number>
  loggedDays: Set<number>
  pastDays: Set<number>
  meetingDays: readonly number[]
}

export type UseMonthPlanOptions = {
  target: CalendarMonth
  serviceDays: readonly number[]
  meetingDays?: readonly number[]
  edits?: ReadonlyMap<number, number>
  includePastDays?: boolean
}

const EMPTY_EDITS: ReadonlyMap<number, number> = new Map()

const useMonthPlan = ({
  target,
  serviceDays,
  meetingDays: meetingDaysProp,
  edits = EMPTY_EDITS,
  includePastDays = false,
}: UseMonthPlanOptions): MonthPlanModel => {
  const { year, month } = target
  const stableTarget = useMemo(() => ({ year, month }), [year, month])
  const { effectiveGoalHours } = useMonthlyGoal(stableTarget)
  const monthStart = useMemo(
    () => (includePastDays ? new Date(year, month, 1) : undefined),
    [includePastDays, year, month]
  )
  const { projection, today, loggedDayKeys } = useProjectedTotal(
    { kind: 'month', year, month },
    effectiveGoalHours * 60,
    monthStart
  )
  const { serviceReports, dayPlans, recurringPlans } = useServiceReport(
    useShallow((s) => ({
      serviceReports: s.serviceReports,
      dayPlans: s.dayPlans,
      recurringPlans: s.recurringPlans,
    }))
  )
  const conversations = useConversations((s) => s.conversations)
  const { storedMeetingDays, assistantHistory } = usePreferences(
    useShallow((s) => ({
      storedMeetingDays: s.meetingDays,
      assistantHistory: s.assistantHistory,
    }))
  )
  const meetingDays = meetingDaysProp ?? storedMeetingDays

  const minutesLoggedInPriorDays = useMemo(() => {
    if (includePastDays) return 0
    const start = momentStoredDate(normalizeDateForStorage(today))
      .clone()
      .subtract(3, 'day')
    const end = momentStoredDate(normalizeDateForStorage(today))
      .clone()
      .subtract(1, 'day')
    const reports = getMonthsReports(serviceReports, month, year)
    return reports.reduce((sum, r) => {
      const d = momentStoredDate(r.date)
      if (d.isSameOrAfter(start, 'day') && d.isSameOrBefore(end, 'day')) {
        return sum + entryMinutes(r)
      }
      return sum
    }, 0)
  }, [includePastDays, today, serviceReports, month, year])

  const recommendation = useMemo(
    () =>
      serviceDays.length === 0
        ? null
        : generateRecommendation({
            year,
            month,
            today,
            monthlyGoalHours: effectiveGoalHours,
            standardGapMinutes: projection.standardGapMinutes,
            dayPlans,
            recurringPlans,
            conversations,
            offDays: otherWeekdays(serviceDays),
            meetingDays: [...meetingDays],
            assistantHistory,
            minutesLoggedInPriorDays,
            spreadEvenly: true,
            skipDayKeys: loggedDayKeys,
          }),
    [
      serviceDays,
      year,
      month,
      today,
      effectiveGoalHours,
      projection.standardGapMinutes,
      dayPlans,
      recurringPlans,
      conversations,
      meetingDays,
      assistantHistory,
      minutesLoggedInPriorDays,
      loggedDayKeys,
    ]
  )

  const pastDays = useMemo(
    () =>
      includePastDays
        ? new Set<number>()
        : collectPastDays(stableTarget, today),
    [includePastDays, stableTarget, today]
  )

  const loggedDays = useMemo(() => {
    const days = new Set<number>()
    for (const key of loggedDayKeys) {
      const date = moment(key, 'YYYY-MM-DD')
      if (date.year() === year && date.month() === month) {
        days.add(date.date())
      }
    }
    return days
  }, [loggedDayKeys, year, month])

  const existingByDay = useMemo(
    () =>
      collectExistingMonthPlans({
        target: stableTarget,
        dayPlans,
        recurringPlans,
        pastDays,
        loggedDays,
      }),
    [stableTarget, dayPlans, recurringPlans, pastDays, loggedDays]
  )

  const plans = useMemo(
    () =>
      applyDayEdits(
        (recommendation?.plans ?? []).map((plan) => ({
          day: proposedPlanLocalDay(plan).getDate(),
          minutes: plan.minutes,
        })),
        edits
      ),
    [recommendation, edits]
  )

  const { proposedByDay, proposedMinutes } = useMemo(() => {
    const map = new Map<number, number>()
    let total = 0
    for (const plan of plans) {
      map.set(plan.day, plan.minutes)
      total += plan.minutes
    }
    return { proposedByDay: map, proposedMinutes: total }
  }, [plans])

  const projectedMinutes = projectStandardAddition(projection, proposedMinutes)

  return {
    goalMinutes: projection.goalMinutes,
    loggedMinutes: projection.loggedMinutes,
    existingPlannedMinutes: projection.plannedMinutes,
    proposedMinutes,
    plannedMinutes: projection.plannedMinutes + proposedMinutes,
    projectedMinutes,
    remainingGapMinutes: projection.standardGapMinutes,
    reachesGoal: projectedMinutes >= projection.goalMinutes,
    alreadyOnTrack: projection.standardGapMinutes <= 0,
    projection,
    today,
    recommendation,
    plans,
    proposedByDay,
    existingByDay,
    loggedDays,
    pastDays,
    meetingDays,
  }
}

export default useMonthPlan
