import moment from 'moment'
import { localDayKey } from '@/lib/dayKeys'
import {
  visitReminderEndsAt,
  planStillRelevant,
  visitedSince,
} from './reminderValidity'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import {
  usePreferences,
  DEFAULT_PLAN_NOTIFICATION_OFFSET,
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET,
} from '@/stores/preferences'
import {
  reminderOccurrences,
  reminderRequestId,
  type LocalReminder,
} from '@/lib/reminderSchedule'

import type { ReminderData } from '@/lib/notificationData'
import { unloggedDaySources } from '@/lib/unloggedDayReminders'
import { monthReportDue, monthReportSources } from '@/lib/monthReportReminders'
import { weekPlanSources } from '@/lib/weekPlanReminders'
import { routineReminderSources } from '@/lib/routine/reminderSchedule'
import useRoutine from '@/stores/routine'
import { currentServiceStreak } from '@/lib/currentServiceStreak'
import { streakRemindersOn } from '@/lib/serviceStreak'

export function reminderSources(now = Date.now()) {
  const prefs = usePreferences.getState()
  const records = useServiceReport.getState()
  return {
    contacts: useContacts.getState().contacts,
    visits: useConversations.getState().conversations,
    plans: records.dayPlans,
    recurringPlans: records.recurringPlans,
    unloggedDays: unloggedDaySources(records, prefs),
    streak: streakRemindersOn(prefs) ? currentServiceStreak() : undefined,
    monthReport: monthReportSources(records, prefs),
    weekPlan: weekPlanSources(records, prefs),
    routine: routineReminderSources(
      useRoutine.getState().routineEntries,
      prefs
    ),
    autoReschedule: prefs.autoRescheduleMissedFollowUps
      ? {
          enabled: true,
          offset: prefs.autoRescheduleOffset,
          grace: prefs.autoRescheduleGrace,
          maxCount: prefs.autoRescheduleMaxCount,
          enabledAt: prefs.autoRescheduleEnabledAt,
        }
      : undefined,
    visitOffset: {
      ...DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET,
      ...prefs.returnVisitNotificationOffset,
    },
    planOffset: {
      ...DEFAULT_PLAN_NOTIFICATION_OFFSET,
      ...prefs.planNotificationOffset,
    },
    now,
  }
}

export type Sources = ReturnType<typeof reminderSources>

export function currentReminder(
  target: ReminderData,
  anchor: unknown,
  sources: Sources,
  occurrences: LocalReminder[] = reminderOccurrences(sources)
): LocalReminder | undefined {
  if (typeof anchor !== 'number' || !Number.isFinite(anchor)) return
  if (target.kind === 'monthReport') {
    if (
      !sources.monthReport ||
      !monthReportDue(target.id, sources.monthReport) ||
      target.id !==
        moment(sources.now).subtract(1, 'month').format('YYYY-MM') ||
      moment(anchor).format('YYYY-MM-DD') !==
        moment(sources.now).startOf('month').format('YYYY-MM-DD') ||
      anchor > sources.now
    )
      return
    return {
      kind: target.kind,
      id: reminderRequestId(target.kind, target.id),
      targetId: target.id,
      date: new Date(anchor),
      anchor: new Date(anchor),
    }
  }
  const match = occurrences.find(
    (r) =>
      !r.contingent &&
      r.kind === target.kind &&
      r.targetId === target.id &&
      r.day === target.day &&
      r.anchor.getTime() === anchor &&
      r.date.getTime() <= sources.now
  )
  if (!match) return
  if (
    match.kind === 'visit' &&
    (target.contactId !== match.contactId ||
      sources.now >= visitReminderEndsAt(match) ||
      visitedSince(match, sources.visits))
  )
    return
  if (match.kind === 'plan' && !planStillRelevant(match, sources.now)) return
  if (match.kind === 'routine') {
    const habits = match.habits?.filter((h) => target.habits?.includes(h))
    if (!habits?.length || match.day !== localDayKey(sources.now)) return
    return { ...match, habits }
  }
  return match
}
