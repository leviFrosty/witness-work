import { localDayKey } from '@/lib/normalizeDate'
import { isLabOn } from '@/lib/labs'
import {
  changeInvitations,
  hasRecurringInvitations,
  invitedOn,
} from '@/features/buddies/lib/recurringInvites'
import * as Crypto from 'expo-crypto'
import { usePreferences } from '@/stores/preferences'
import { useServiceReport } from '@/stores/serviceReport'
import type { JoinRequestInvite } from '@/features/buddies/lib/joinRequests'

export default function sendJoinRequestInvite(
  invite: Extract<JoinRequestInvite, { kind: 'invite' }>
): string | undefined {
  const report = useServiceReport.getState()
  if ('update' in invite) {
    report.updateDayPlan(invite.update)
    return invite.update.id
  }
  if (invite.skipRecurringPlanId) {
    const plan = report.recurringPlans.find(
      (p) => p.id === invite.skipRecurringPlanId
    )
    if (!plan) return
    if (isLabOn('buddyPlanning') || hasRecurringInvitations(plan)) {
      const day = localDayKey(invite.add.date)
      const selected = [
        ...new Set([...invitedOn(plan, day), ...(invite.add.buddies ?? [])]),
      ]
      report.updateRecurringPlan({
        id: plan.id,
        ...changeInvitations(plan, day, selected, 'instance'),
      })
      return
    }
  }
  const id = Crypto.randomUUID()
  report.addDayPlan({
    ...invite.add,
    id,
    notifyMe: usePreferences.getState().planAlwaysNotify,
  })
  if (invite.skipRecurringPlanId)
    report.deleteSingleEventFromRecurringPlan(
      invite.skipRecurringPlanId,
      invite.add.date
    )
  return id
}
