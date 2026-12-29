import { storedDayKey } from '@/lib/normalizeDate'
import { useLab } from '@/lib/labs'
import { matchesPlan } from '../lib/planSuggestions'
import {
  invitedOn,
  recurringInvitations,
} from '@/features/buddies/lib/recurringInvites'
import { useNavigation } from '@react-navigation/native'
import useNow from '@/hooks/useNow'
import moment from 'moment'
import { analytics } from '@/lib/analytics'
import { logger } from '@/lib/logger'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import type { PlannedDayContribution } from '@/lib/recurrence'
import { useServiceReport } from '@/stores/serviceReport'
import type { NotificationItem } from '@/types/notifications'
import type { RootStackNavigation } from '@/types/rootStack'
import BuddyNewsRow from '@/features/buddies/components/BuddyNewsRow'
import BuddyNotificationRow from '@/features/buddies/components/BuddyNotificationRow'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { buddyNews, isBuddyNews } from '@/features/buddies/lib/badgeNews'
import { buddiesFailureReason } from '@/features/buddies/lib/buddiesErrors'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import {
  findJoinRequestPlan,
  joinRequestInvite,
} from '@/features/buddies/lib/joinRequests'
import sendJoinRequestInvite from '@/features/buddies/lib/sendJoinRequestInvite'
import {
  effectiveShareStatus,
  isOpenFollowUpInvitation,
  isShownPlanShare,
} from '@/features/buddies/lib/linkedPlans'
import { holdsBadge, sharedBadgeKey } from '@/features/buddies/lib/sharedBadges'
import {
  followUpShareDetails,
  followUpShareKey,
  planShareDetails,
  planShareKey,
} from '@/features/buddies/lib/shares'
import {
  awaitsAnswer,
  incomingShareKey,
  type BuddyNotification,
  isCarNotification,
  isTerritoryNotification,
  listedNotifications,
} from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddyTraySync } from '@/features/buddies/stores/buddyTraySync'

export type BuddyTraySyncTrigger = 'open' | 'retry' | 'poll'

export async function syncBuddyNotifications(
  trigger: BuddyTraySyncTrigger = 'open',
  minSeq?: number
): Promise<void> {
  if (useBuddies.getState().registeredInboxId === null) return
  const startedAt = Date.now()
  if (trigger !== 'poll') useBuddyTraySync.setState({ syncing: true })
  try {
    const outcome = await buddiesEngine.sync({
      automatic: trigger === 'poll',
      minSeq,
    })

    useBuddyTraySync.setState(
      outcome === 'skipped'
        ? { syncing: false }
        : { syncing: false, failedAt: null }
    )
  } catch (error) {
    if (useBuddies.getState().lastSyncAt >= startedAt) {
      useBuddyTraySync.setState({ syncing: false, failedAt: null })
      return
    }
    logger.warn('[buddies] notifications sync', error)
    useBuddyTraySync.setState({ syncing: false, failedAt: Date.now() })
    if (trigger !== 'poll')
      analytics.capture('buddies_tray_sync_failed', {
        trigger,
        reason: buddiesFailureReason(error),
      })
  }
}

export function useBuddyTraySyncStatus() {
  const enabled = useBuddiesEnabled()
  const started = useBuddies((state) => state.registeredInboxId !== null)
  const lastSyncAt = useBuddies((state) => state.lastSyncAt)
  const syncing = useBuddyTraySync((state) => state.syncing)
  const failedAt = useBuddyTraySync((state) => state.failedAt)
  const retry = () => {
    void syncBuddyNotifications('retry')
  }
  if (!enabled || !started) return { state: 'idle' as const, retry }
  const state = syncing
    ? ('syncing' as const)
    : failedAt !== null && lastSyncAt < failedAt
      ? ('failed' as const)
      : ('idle' as const)
  return { state, retry }
}

export function openBadgePush(
  seq: number | undefined
): { id: string; inboxId: string } | null {
  if (seq === undefined || !usePreferences.getState().showBadges) return null
  const { notifications, buddies } = useBuddies.getState()
  const entry = notifications.find((n) => n.seq === seq && n.kind === 'badge')
  const inboxId = entry?.from
  if (!entry || !inboxId || !buddies.some((b) => b.inboxId === inboxId))
    return null
  buddiesEngine.markNotificationRead(entry.id)
  return { id: entry.id, inboxId }
}

export function openBadgeReactionPush(
  seq: number | undefined
): { id: string; badgeKey: string } | null {
  if (seq === undefined || !usePreferences.getState().showBadges) return null
  const entry = useBuddies
    .getState()
    .notifications.find((n) => n.seq === seq && n.kind === 'badgeReaction')
  const badge = entry?.badges?.[0]
  if (!entry || !badge) return null
  buddiesEngine.markNotificationRead(entry.id)
  return { id: entry.id, badgeKey: sharedBadgeKey(badge) }
}

export default function useBuddyNotifications(): NotificationItem[] {
  const navigation = useNavigation<RootStackNavigation>()
  const enabled = useBuddiesEnabled()
  const started = useBuddies((state) => state.registeredInboxId !== null)
  const suggestionsEnabled = useLab('buddyPlanning')
  const suggestions = useBuddies((state) => state.planSuggestions)
  const queue = useBuddies((state) => state.notifications)
  const showBadges = usePreferences((state) => state.showBadges)
  const buddies = useBuddies((state) => state.buddies)
  const incomingClaims = useBuddies((state) => state.incomingClaims)
  const incomingShares = useBuddies((state) => state.incomingShares)
  const joinRequests = useBuddies((state) => state.joinRequests)
  const reconnectOffers = useBuddies((state) => state.reconnectOffers)
  const dayPlans = useServiceReport((state) => state.dayPlans)
  const recurringPlans = useServiceReport((state) => state.recurringPlans)
  const visits = useConversations((state) => state.conversations)
  const contacts = useContacts((state) => state.contacts)
  const { now } = useNow()
  if (!enabled || !started) return []

  const occurrences = recurringInvitations(recurringPlans, now, 30)
  const replySubject = (shareId: string) => {
    const plan = dayPlans.find(
      (candidate) =>
        candidate.buddies?.length &&
        buddiesEngine.shareIdForKey(planShareKey(candidate.id)) === shareId
    )
    if (plan)
      return {
        about: {
          details: { ...planShareDetails(plan), note: undefined },
          isFollowUp: false,
        },
        open: () => navigation.navigate('Plan Details', { dayPlanId: plan.id }),
      }
    const occurrence = occurrences.find(
      (p) => buddiesEngine.shareIdForKey(planShareKey(p.id)) === shareId
    )
    if (occurrence)
      return {
        about: {
          details: { ...planShareDetails(occurrence), note: undefined },
          isFollowUp: false,
        },
        open: () =>
          navigation.navigate('Plan Details', {
            recurringPlanId: occurrence.recurringPlanId,
            date: moment(storedDayKey(occurrence.date), 'YYYY-MM-DD')
              .hour(12)
              .toISOString(),
          }),
      }
    const visit = visits.find(
      (candidate) =>
        candidate.followUp?.buddies?.length &&
        buddiesEngine.shareIdForKey(followUpShareKey(candidate.id)) === shareId
    )
    if (visit?.followUp)
      return {
        about: {
          details: followUpShareDetails(
            visit.followUp,
            contacts.find((contact) => contact.id === visit.contact.id)
          ),
          isFollowUp: true,
        },
        open: () => navigation.navigate('Visit Details', { visitId: visit.id }),
      }
    return undefined
  }

  const planTarget = (match: PlannedDayContribution, d: string) =>
    match.source === 'day'
      ? () => navigation.navigate('Plan Details', { dayPlanId: match.plan.id })
      : () =>
          navigation.navigate('Plan Details', {
            recurringPlanId: match.plan.id,
            date: moment(d, 'YYYY-MM-DD').hour(12).toISOString(),
          })

  const invitationTarget = (shareKey: string) => {
    const share = incomingShares[shareKey]
    if (isShownPlanShare(share, now)) {
      const { from, shareId } = share
      return () =>
        navigation.navigate('Plan Details', { share: { from, shareId } })
    }
    if (isOpenFollowUpInvitation(share, now)) {
      const { from, shareId } = share
      return () =>
        navigation.navigate('Follow-Up Invitation', { from, shareId })
    }
    return undefined
  }

  const buddyTarget = (inboxId: string) =>
    buddies.some((b) => b.inboxId === inboxId)
      ? () => navigation.navigate('Buddy', { inboxId })
      : undefined

  const buddyName = (entry: BuddyNotification) => {
    const buddy =
      buddies.find((b) => b.inboxId === entry.from) ??
      (entry.reconnect ? reconnectOffers[entry.reconnect] : undefined)
    return buddy ? buddyDisplayName(buddy) : entry.name
  }

  const listed = listedNotifications(queue, { showBadges }).filter((entry) => {
    if (entry.suggestion === 'proposed') {
      const item = suggestions[incomingShareKey(entry.from!, entry.shareKey!)]
      return (
        suggestionsEnabled &&
        item &&
        !item.decision &&
        dayPlans.some((plan) => matchesPlan(plan, item, now))
      )
    }
    return !isCarNotification(entry) && !isTerritoryNotification(entry)
  })

  const news = buddyNews(listed).flatMap(
    ({ entry, ids }): NotificationItem[] => {
      const buddy = buddies.find(
        (b) => b.inboxId === entry.from && b.status === 'active'
      )
      const [lead] = entry.badges ?? []
      if (!buddy || !lead) return []
      const theirs = entry.kind === 'badge'
      return [
        {
          id: entry.id,
          kind: 'buddies',
          at: entry.at,
          title: buddyName(entry),
          social: true,
          onView: () => {
            for (const id of ids) buddiesEngine.markNotificationRead(id)
          },
          onDismiss: () => {
            for (const id of ids) buddiesEngine.dismissNotification(id)
          },
          render: ({ unread, dismiss, closeThen }) => (
            <BuddyNewsRow
              entry={entry}
              unread={unread}
              now={now}
              onDismiss={dismiss}
              onOpen={(origin) =>
                closeThen(() =>
                  navigation.navigate('BadgeView', {
                    badgeKey: sharedBadgeKey(lead),
                    owner: theirs ? { inboxId: buddy.inboxId } : 'me',

                    origin: origin && { ...origin, returns: false },
                    isNew: theirs && unread,
                  })
                )
              }
              encourage={
                theirs && holdsBadge(buddy.badges, lead)
                  ? { inboxId: buddy.inboxId, badge: lead }
                  : undefined
              }
            />
          ),
        },
      ]
    }
  )

  const logisticsEntries = listed.filter((entry) => !isBuddyNews(entry))
  const logistics = logisticsEntries.map((original): NotificationItem => {
    const entry =
      !suggestionsEnabled && original.suggestion
        ? { ...original, suggestion: undefined }
        : original
    const proposal =
      entry.suggestion === 'proposed' && entry.from && entry.shareKey
        ? suggestions[incomingShareKey(entry.from, entry.shareKey)]
        : undefined
    const joinRequest =
      entry.kind === 'joinRequest' && entry.shareKey
        ? joinRequests[entry.shareKey]
        : undefined
    const ownPlan = joinRequest
      ? findJoinRequestPlan(joinRequest, dayPlans, recurringPlans)
      : undefined
    const reply =
      entry.kind === 'shareReply' && entry.shareKey
        ? replySubject(entry.shareKey)
        : undefined
    const target =
      entry.kind === 'shareReply'
        ? reply?.open
        : entry.kind === 'paired' && entry.from
          ? buddyTarget(entry.from)
          : joinRequest && ownPlan
            ? planTarget(ownPlan, joinRequest.d)
            : (entry.kind === 'shareInvite' || entry.kind === 'shareUpdate') &&
                entry.shareKey
              ? invitationTarget(entry.shareKey)
              : undefined
    const share =
      entry.kind !== 'shareReply' && entry.shareKey
        ? incomingShares[entry.shareKey]
        : undefined

    const answered =
      !!share && effectiveShareStatus(share, dayPlans) !== 'pending'
    const needsAnswer =
      awaitsAnswer(entry, { incomingClaims, incomingShares }, now) && !answered
    const invite = joinRequest
      ? joinRequestInvite(joinRequest, dayPlans, recurringPlans)
      : undefined

    const invited =
      !!joinRequest &&
      (ownPlan?.source === 'recurring'
        ? invitedOn(ownPlan.plan, joinRequest.d).includes(joinRequest.from)
        : !!ownPlan?.plan.buddies?.includes(joinRequest.from))
    return {
      id: entry.id,
      kind: 'buddies',
      at: entry.at,
      title: buddyName(entry),
      sticky: needsAnswer,
      onView: () => buddiesEngine.markNotificationRead(entry.id),
      onDismiss: () => {
        if (invite?.kind === 'invite' && !invited)
          analytics.capture('buddy_join_request_answered', {
            action: 'not_now',
          })
        buddiesEngine.dismissNotification(entry.id)
      },
      render: ({ unread, dismiss, closeThen }) => (
        <BuddyNotificationRow
          entry={entry}
          unread={unread}
          onDismiss={needsAnswer ? undefined : dismiss}
          onPress={target ? () => closeThen(target) : undefined}
          ownPlan={ownPlan?.plan}
          replyTo={
            reply && proposal
              ? {
                  ...reply.about,
                  details: {
                    ...reply.about.details,
                    d: proposal.d,
                    s: proposal.s,
                  },
                }
              : reply?.about
          }
          invited={invited}
          cantInvite={
            invite?.kind === 'linked'
              ? {
                  reason: 'linked',
                  organizer: buddies.find((b) => b.inboxId === invite.organizer)
                    ?.name,
                }
              : invite?.kind === 'changed'
                ? { reason: 'changed' }
                : undefined
          }
          onInvite={
            invite?.kind === 'invite'
              ? () => sendJoinRequestInvite(invite)
              : undefined
          }
        />
      ),
    }
  })

  return [...logistics, ...news]
}
