import { badgeTitle } from '@/lib/badges/display'
import i18n, { type TranslationKey } from '@/lib/locales'
import { badgeReactionEmoji } from '@/features/buddies/lib/badgeReactions'
import type { BuddyNotification } from '@/features/buddies/lib/state'

export function notificationHeadline(
  entry: BuddyNotification,
  { car, territory }: { car?: string; territory?: string } = {}
): string {
  const name = { name: entry.name }
  if (entry.suggestion === 'proposed')
    return i18n.t('planSuggestion_from', name)
  if (entry.suggestion === 'accepted')
    return i18n.t('planSuggestion_notifAccepted', name)
  if (entry.suggestion === 'declined')
    return i18n.t('planSuggestion_notifDeclined', name)
  const followUp = entry.shareType === 'followUp'
  switch (entry.kind) {
    case 'claim':
      return i18n.t('buddies_requestTitle', name)
    case 'paired':
      return i18n.t('buddies_notifPaired', name)
    case 'reconnect':
      return i18n.t('buddies_notifReconnect', name)
    case 'shareInvite':
      return followUp
        ? i18n.t('buddies_notifFollowUpInvite', name)
        : i18n.t('buddies_notifPlanInvite', name)
    case 'shareUpdate':
      return followUp
        ? i18n.t('buddies_notifFollowUpUpdate', name)
        : i18n.t('buddies_notifPlanUpdate', name)
    case 'shareCancel':
      return followUp
        ? i18n.t('buddies_notifFollowUpCancel', name)
        : i18n.t('buddies_notifPlanCancel', name)
    case 'shareReply':
      return entry.reply === 'going'
        ? i18n.t('buddies_notifReplyGoing', name)
        : i18n.t('buddies_notifReplyDeclined', name)
    case 'joinRequest':
      return i18n.t('buddies_notifJoinRequest', name)
    case 'badge': {
      const count = entry.badges?.length ?? 0
      return count > 1
        ? i18n.t('buddies_notifBadges' as TranslationKey, { ...name, count })
        : i18n.t('buddies_notifBadge', name)
    }
    case 'badgeReaction': {
      const [badge] = entry.badges ?? []
      return i18n.t('buddies_notifBadgeReaction', {
        ...name,
        emoji: entry.reaction ? badgeReactionEmoji(entry.reaction) : '',
        badge: badge ? badgeTitle(badge.c, badge.l ?? null) : '',
      })
    }
    case 'carInvite':
      return car
        ? i18n.t('buddies_notifCarInvite', { ...name, car })
        : i18n.t('buddies_alertCarInvite', name)
    case 'carJoined':
      return car
        ? i18n.t('buddies_notifCarJoined', { ...name, car })
        : i18n.t('buddies_alertCarJoined', name)
    case 'territoryInvite':
      return territory
        ? i18n.t('buddies_notifTerritoryInvite', { ...name, territory })
        : i18n.t('buddies_alertTerritoryInvite', name)
    case 'territoryJoined':
      return territory
        ? i18n.t('buddies_notifTerritoryJoined', { ...name, territory })
        : i18n.t('buddies_alertTerritoryJoined', name)
    case 'territoryHandoff':
      return entry.street || territory
        ? i18n.t('buddies_notifTerritoryHandoff', {
            ...name,
            street: entry.street || territory,
          })
        : i18n.t('buddies_alertTerritoryHandoff', name)
  }
}

export function badgeNewsLine(entry: BuddyNotification): string | undefined {
  const [top, ...rest] = entry.badges ?? []
  if (entry.kind !== 'badge' || !top) return undefined
  const badge = badgeTitle(top.c, top.l ?? null)
  if (rest.length === 0) return badge
  return i18n.t('buddies_notifBadgeMore' as TranslationKey, {
    badge,
    count: rest.length,
  })
}
