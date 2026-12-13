import moment from 'moment'
import { badgeReactionEmoji } from '@/features/buddies/lib/badgeReactions'
import type { AlertWhen, BuddyAlert } from '@/features/buddies/lib/pushAlerts'
import { badgeTitle } from '@/lib/badges/display'
import { formatStartTime, formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import type { SharedBadge } from '@/types/badges'

export const alertWhenText = ({ d, s }: AlertWhen) =>
  [
    formatWeekdayMonthDayCompact(moment(d, 'YYYY-MM-DD')),
    s === undefined ? undefined : formatStartTime(s),
  ]
    .filter(Boolean)
    .join(' · ')

const badgeText = (badge: SharedBadge) => badgeTitle(badge.c, badge.l ?? null)

export function buddyAlertText(alert: BuddyAlert): {
  title: string
  body?: string
} {
  const { name } = alert
  switch (alert.type) {
    case 'claimed':
      return {
        title: i18n.t('buddies_alertClaimed', { name }),
        body: i18n.t('buddies_pushInviteClaimedBody'),
      }
    case 'paired':
      return {
        title: i18n.t('buddies_notifPaired', { name }),
        body: i18n.t('buddies_pushPairConfirmedBody'),
      }
    case 'reconnect':
      return {
        title: i18n.t('buddies_notifReconnect', { name }),
        body: i18n.t('buddies_pushReconnectBody'),
      }
    case 'share': {
      const plan = alert.shareType === 'plan'
      const titles = {
        invite: plan
          ? 'buddies_notifPlanInvite'
          : 'buddies_notifFollowUpInvite',
        update: plan
          ? 'buddies_notifPlanUpdate'
          : 'buddies_notifFollowUpUpdate',
        cancel: plan
          ? 'buddies_notifPlanCancel'
          : 'buddies_notifFollowUpCancel',
      } as const
      const title = titles[alert.action]
      return {
        title: i18n.t(title, { name }),
        ...(alert.when ? { body: alertWhenText(alert.when) } : {}),
      }
    }
    case 'reply':
      return {
        title: i18n.t(
          alert.reply === 'going'
            ? 'buddies_notifReplyGoing'
            : 'buddies_notifReplyDeclined',
          { name }
        ),
        ...(alert.when
          ? {
              body: i18n.t(
                alert.shareType === 'followUp'
                  ? 'buddies_alertYourFollowUp'
                  : 'buddies_alertYourPlan',
                { when: alertWhenText(alert.when) }
              ),
            }
          : {}),
      }
    case 'joinRequest':
      return {
        title: i18n.t('buddies_notifJoinRequest', { name }),
        body: i18n.t('buddies_alertYourPlan', {
          when: alertWhenText(alert.when),
        }),
      }
    case 'badge':
      if (alert.badges.length === 0)
        return { title: i18n.t('buddies_notifBadge', { name }) }
      return {
        title: i18n.t(
          alert.badges.length === 1
            ? 'buddies_alertBadgeEarned'
            : 'buddies_alertBadgesEarned',
          { name }
        ),
        body: alert.badges.map(badgeText).join(' · '),
      }
    case 'badgeReaction':
      return {
        title: i18n.t('buddies_alertBadgeReaction', {
          name,
          emoji: badgeReactionEmoji(alert.reaction),
        }),
        body: badgeText(alert.badge),
      }
    case 'carInvite':
      return {
        title: i18n.t('buddies_alertCarInvite', { name }),
        body: i18n.t('buddies_pushCarInviteBody'),
      }
    case 'carJoined':
      return {
        title: i18n.t('buddies_alertCarJoined', { name }),
        body: i18n.t('buddies_pushCarJoinedBody'),
      }
    case 'territoryInvite':
      return {
        title: alert.handoff
          ? i18n.t('buddies_alertTerritoryHandoff', { name })
          : i18n.t('buddies_alertTerritoryInvite', { name }),
        body: i18n.t('buddies_pushTerritoryBody'),
      }
    case 'territoryJoined':
      return {
        title: i18n.t('buddies_alertTerritoryJoined', { name }),
        body: i18n.t('buddies_pushTerritoryBody'),
      }
    case 'territoryHandoff':
      return {
        title: i18n.t('buddies_alertTerritoryHandoff', { name }),
        body: i18n.t('buddies_pushTerritoryBody'),
      }
    case 'contactInvite':
      return {
        title: i18n.t('sharedContacts.notifContactInvite', { name }),
      }
    case 'contactTransfer':
      return {
        title: i18n.t('sharedContacts.notifContactTransfer', { name }),
      }
    case 'contactTransferReply':
      return {
        title: alert.accepted
          ? i18n.t('sharedContacts.notifContactTransferAccepted', {
              name,
              contact: i18n.t('Contacts'),
            })
          : i18n.t('sharedContacts.notifContactTransferDeclined', {
              name,
              contact: i18n.t('Contacts'),
            }),
      }
    case 'followUpProposal':
      return {
        title: i18n.t('followUpProposals.notifProposed', { name }),
      }
    case 'followUpProposalReply':
      return {
        title: alert.accepted
          ? i18n.t('followUpProposals.notifAccepted', { name })
          : i18n.t('followUpProposals.notifDeclined', { name }),
      }
  }
}
