import { navigationRef } from '@/features/contacts/lib/linking'
import {
  answerShare,
  type ConflictReview,
} from '@/features/buddies/lib/answerShare'
import { effectiveShareStatus } from '@/features/buddies/lib/linkedPlans'
import type { ConflictChoice } from '@/features/buddies/lib/invitationConflicts'
import { hasSharedEventEnded } from '@/features/buddies/lib/shareTiming'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { useBuddiesSession } from '@/features/buddies/stores/buddiesSession'
import {
  dismissNotifications,
  markSeen,
} from '@/features/notifications/stores/notificationsTray'
import { toggleHabit } from '@/features/routine/lib/checkHabit'
import { startIdleTimer } from '@/features/service-reports/hooks/useStopWatch'
import { navigateTo } from '@/lib/address'
import { isLocalOnly } from '@/lib/appUpdate/localOnly'
import i18n from '@/lib/locales'
import type { BuddiesPushData, ReminderData } from '@/lib/notificationData'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { toast } from '@/stores/toasts'
import {
  canNavigate,
  canStartTimer,
  type NotificationAction,
} from './actionCategories'
import { currentReminder, reminderSources } from './reminderSources'
import { openReminderTarget } from './reminderTargets'
import { snoozeReminder } from './snoozes'
import { reminderTrayId } from './reminderValidity'

type Outcome = 'completed' | 'opened' | 'queued' | 'stale' | 'failed'

export async function answerInvitation(
  push: BuddiesPushData,
  answer: 'going' | 'declined',
  reviewConflicts: (request: ConflictReview) => Promise<ConflictChoice>
): Promise<Outcome> {
  const state = useBuddies.getState()
  if (
    !state.registeredInboxId ||
    !state.notificationsEnabled ||
    isLocalOnly() ||
    useBuddiesSession.getState().relayDisabled ||
    !push.seq ||
    !push.eventId ||
    push.passive
  )
    return 'stale'
  const entry = state.notifications.find(
    (n) =>
      n.kind === 'shareInvite' && n.seq === push.seq && n.id === push.eventId
  )
  if (!entry?.shareKey) return 'stale'
  const share = state.incomingShares[entry.shareKey]
  if (
    !share ||
    share.from !== entry.from ||
    share.alertSeqs?.at(-1) !== push.seq ||
    push.kind !== (share.type === 'plan' ? 'plan.invite' : 'followup.invite') ||
    !state.buddies.some(
      (b) => b.inboxId === share.from && b.status === 'active'
    ) ||
    effectiveShareStatus(share, useServiceReport.getState().dayPlans) !==
      'pending' ||
    share.expiresAt <= Date.now() ||
    hasSharedEventEnded(share, Date.now())
  )
    return 'stale'

  const key = entry.shareKey
  let committed = false
  await answerShare('notifications', key, answer, reviewConflicts, () => {
    committed = true
    markSeen([entry.id])
  })
  if (!committed) return 'opened'
  return useBuddies.getState().incomingShares[key]?.unsentReplyRev !== undefined
    ? 'queued'
    : 'completed'
}

export async function performReminderAction(
  action: NotificationAction,
  target: ReminderData,
  anchor: unknown
): Promise<Outcome> {
  const sources = reminderSources()
  const reminder = currentReminder(target, anchor, sources)
  if (!reminder) return 'stale'
  const prefs = usePreferences.getState()
  const open = () => (openReminderTarget(target) ? 'opened' : 'stale')
  const ids = [reminderTrayId(reminder)]
  switch (action) {
    case 'start': {
      if (
        target.kind !== 'plan' ||
        !canStartTimer(reminder, prefs, new Date(sources.now))
      )
        return 'stale'
      const result = startIdleTimer()
      open()
      if (!result) return 'opened'
      return (await result)?.isRunning ? 'completed' : 'failed'
    }
    case 'navigate':
    case 'reschedule': {
      if (target.kind !== 'visit') return 'stale'
      const contact = sources.contacts.find((c) => c.id === reminder.contactId)
      if (!contact) return 'stale'
      if (action === 'navigate') {
        if (!canNavigate(contact, prefs)) return open()
        navigateTo(contact, prefs.defaultNavigationMapProvider)
      } else
        navigationRef.navigate('RescheduleVisit', {
          visitId: target.id,
          contactId: contact.id,
        })
      return 'opened'
    }
    case 'log':
      return target.kind === 'unloggedDay' ? open() : 'stale'
    case 'dismiss':
      if (target.kind !== 'unloggedDay') return 'stale'
      dismissNotifications(ids)
      return 'completed'
    case 'review':
      return target.kind === 'monthReport' ? open() : 'stale'
    case 'choose':
    case 'complete': {
      if (target.kind !== 'routine' || !reminder.day) return 'stale'
      if (action === 'choose' || target.habits?.length !== 1) {
        navigationRef.navigate('Routine' as never)
        return 'opened'
      }
      toggleHabit({
        habit: target.habits[0],
        day: reminder.day,
        today: reminder.day,
        done: false,
      })
      return 'completed'
    }
    case 'remind':
    case 'later':
    case 'tomorrow':
      if (
        target.kind !==
        (
          { remind: 'plan', later: 'routine', tomorrow: 'monthReport' } as const
        )[action]
      )
        return 'stale'
      if (!snoozeReminder(reminder, sources)) return 'failed'
      toast.success(
        i18n.t(
          action === 'tomorrow' ? 'notificationTomorrow' : 'notificationSnoozed'
        )
      )
      return 'queued'
    default:
      return 'stale'
  }
}
