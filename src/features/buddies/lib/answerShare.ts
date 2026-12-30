import isEqual from 'lodash/isEqual'
import moment from 'moment'
import { isLabOn } from '@/lib/labs'
import i18n from '@/lib/locales'
import { noteUserAction } from '@/lib/userAction'
import useConversations from '@/stores/conversationStore'
import { useServiceReport } from '@/stores/serviceReport'
import { toast } from '@/stores/toasts'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import {
  invitationConflicts,
  type InvitationConflict,
  type ConflictChoice,
} from '@/features/buddies/lib/invitationConflicts'
import {
  effectiveShareStatus,
  isOpenInvitation,
} from '@/features/buddies/lib/linkedPlans'
import type { ShareReply } from '@/features/buddies/lib/schemas'
import {
  type ShareAnswerSource,
  trackShareAnswer,
  trackConflictReview,
  type ConflictOutcome,
} from '@/features/buddies/lib/shareAnswerAnalytics'
import { replyHoldMs, type IncomingShare } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export type ConflictReview = {
  share: IncomingShare
  conflicts: InvitationConflict[]
}

function currentConflicts(share: IncomingShare) {
  const { dayPlans, recurringPlans } = useServiceReport.getState()
  return invitationConflicts(share, {
    dayPlans,
    recurringPlans,
    visits: useConversations.getState().conversations,
    incomingShares: useBuddies.getState().incomingShares,
    now: Date.now(),
    includeShared: isLabOn('buddyPlanning'),
  })
}

function openShare(key: string) {
  const share = useBuddies.getState().incomingShares[key]
  return isOpenInvitation(share, Date.now()) ? share : undefined
}

function replacePrivatePlans(
  key: string,
  { share, conflicts }: ConflictReview
) {
  const current = openShare(key)
  const report = useServiceReport.getState()
  if (
    current?.status !== 'going' ||
    current.rev !== share.rev ||
    !report.dayPlans.some(
      ({ buddyShare }) =>
        buddyShare?.from === share.from && buddyShare.shareId === share.shareId
    ) ||
    !isEqual(conflicts, currentConflicts(current))
  ) {
    toast.info(i18n.t('buddies_conflictKept'))
    return 'kept' as const
  }
  for (const { replace, day } of conflicts) {
    if (replace?.source === 'day') report.deleteDayPlan(replace.plan.id)
    if (replace?.source === 'recurring')
      report.deleteSingleEventFromRecurringPlan(
        replace.plan.id,
        moment(day, 'YYYY-MM-DD').toDate()
      )
  }
  return 'replaced' as const
}

const answering = new Set<string>()

export async function answerShare(
  source: ShareAnswerSource,
  key: string,
  reply: ShareReply,
  review: (request: ConflictReview) => Promise<ConflictChoice>,
  onCommit?: () => void
) {
  if (answering.has(key)) return
  const share = openShare(key)
  if (!share) {
    toast.info(i18n.t('buddies_noLongerAvailable'))
    return
  }
  if (
    effectiveShareStatus(share, useServiceReport.getState().dayPlans) === reply
  )
    return
  const conflicts =
    reply === 'going' && share.type === 'plan' ? currentConflicts(share) : []
  answering.add(key)
  let choice: ConflictChoice | undefined
  let outcome: ConflictOutcome = 'failed'
  try {
    if (conflicts.length) {
      choice = await review({ share, conflicts })
      if (choice === 'cancel') {
        outcome = 'cancelled'
        return
      }
      const current = openShare(key)
      if (
        !current ||
        current.rev !== share.rev ||
        current.status !== share.status ||
        effectiveShareStatus(current, useServiceReport.getState().dayPlans) ===
          reply ||
        !isEqual(conflicts, currentConflicts(current))
      ) {
        outcome = 'stale'
        toast.info(i18n.t('buddies_conflictChanged'))
        return
      }
    }
    onCommit?.()
    if (reply === 'going') noteUserAction('going')
    await buddiesEngine.replyToShare(key, reply, { holdMs: replyHoldMs(reply) })
    trackShareAnswer(source, share.type, reply, share.planChange?.reconfirm)
    outcome =
      choice === 'replace'
        ? replacePrivatePlans(key, { share, conflicts })
        : 'kept'
  } finally {
    answering.delete(key)
    if (choice) trackConflictReview(source, conflicts, choice, outcome)
  }
}
