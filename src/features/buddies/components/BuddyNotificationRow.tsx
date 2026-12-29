import { useState } from 'react'
import { View } from 'react-native'
import { Check as CheckIcon } from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import ContextMenu from '@/components/ui/ContextMenu'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import { analytics } from '@/lib/analytics'
import Haptics from '@/lib/haptics'
import { formatRelative } from '@/lib/dates'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import { useServiceReport } from '@/stores/serviceReport'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import {
  NotificationDismissButton,
  NotificationUnreadDot,
} from '@/features/buddies/components/NotificationRowChrome'
import PlanChangeSummary from '@/features/buddies/components/PlanChangeSummary'
import SharedEventSummary, {
  sharedEventText,
} from '@/features/buddies/components/SharedEventSummary'
import ShareAnswerButtons from '@/features/buddies/components/ShareAnswerButtons'
import useReconnect from '@/features/buddies/hooks/useReconnect'
import useReplyDelivery from '@/features/buddies/hooks/useReplyDelivery'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { alertBuddiesError } from '@/features/buddies/lib/buddiesErrorAlert'
import {
  confirmBuddyClaim,
  promptRejectBuddyClaim,
} from '@/features/buddies/lib/claimActions'
import useAnswerShare from '@/features/buddies/hooks/useAnswerShare'
import {
  effectiveShareStatus,
  isOpenInvitation,
} from '@/features/buddies/lib/linkedPlans'
import { notificationHeadline } from '@/features/buddies/lib/notificationText'
import type { ShareDetails, ShareReply } from '@/features/buddies/lib/schemas'
import {
  buddyAlertSettings,
  type BuddyNotification,
} from '@/features/buddies/lib/state'
import type { DayPlan } from '@/types/timeEntry'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'

export default function BuddyNotificationRow({
  entry,
  unread,
  onPress,
  onDismiss,
  onInvite,
  ownPlan,
  replyTo,
  invited,
  cantInvite,
}: {
  entry: BuddyNotification
  unread: boolean

  onPress?: () => void

  onDismiss?: () => void

  onInvite?: () => void

  ownPlan?: Pick<DayPlan, 'title' | 'location'>

  replyTo?: { details: ShareDetails; isFollowUp: boolean }

  invited?: boolean

  cantInvite?: { reason: 'linked'; organizer?: string } | { reason: 'changed' }
}) {
  const theme = useTheme()
  const [busy, setBusy] = useState(false)
  const answering = useAnswerShare('notifications')
  const [changing, setChanging] = useState(false)
  const isJoinRequest = entry.kind === 'joinRequest'
  const share = useBuddies((state) =>
    entry.kind !== 'shareReply' && !isJoinRequest && entry.shareKey
      ? state.incomingShares[entry.shareKey]
      : undefined
  )
  const joinRequest = useBuddies((state) =>
    isJoinRequest && entry.shareKey
      ? state.joinRequests[entry.shareKey]
      : undefined
  )
  const claim = useBuddies((state) =>
    entry.inviteId
      ? state.incomingClaims.find((c) => c.inviteId === entry.inviteId)
      : undefined
  )
  const buddy = useBuddies((state) =>
    entry.from ? state.buddies.find((b) => b.inboxId === entry.from) : undefined
  )

  const reconnectFrom = entry.reconnect
  const reconnect = useBuddies((state) =>
    reconnectFrom ? state.reconnectOffers[reconnectFrom] : undefined
  )

  const asked = useReconnect(reconnectFrom ?? '')
  const dayPlans = useServiceReport((state) => state.dayPlans)
  const timeDisplayFormat = usePreferences((state) => state.timeDisplayFormat)
  const dataProtectionMode = usePreferences((state) => state.dataProtectionMode)
  const status = share ? effectiveShareStatus(share, dayPlans) : undefined

  const { now } = useNow()
  const canReply = isOpenInvitation(share, now)
  const replyDelivery = useReplyDelivery(
    share ? entry.shareKey : undefined
  ).label

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      alertBuddiesError(i18n.t('buddies_errorTitle'), error)
    } finally {
      setBusy(false)
    }
  }
  const askerName = buddy
    ? buddyDisplayName(buddy)
    : reconnect
      ? buddyDisplayName(reconnect)
      : entry.name

  const mutedJoinRequests = useBuddies((state) =>
    state.notificationsEnabled && entry.from
      ? !buddyAlertSettings(state, entry.from).settings.joinRequests
      : true
  )
  const reply = (answer: ShareReply) => {
    if (!entry.shareKey) return
    if (answer === status) return setChanging(false)
    void answering.answer(entry.shareKey, answer, () => setChanging(false))
  }
  const invite = () => {
    analytics.capture('buddy_join_request_answered', { action: 'invited' })
    void Haptics.success()
    onInvite?.()
  }

  const muteJoinRequests = () => {
    const from = entry.from
    if (!from) return
    analytics.capture('buddy_join_request_notifications_changed', {
      scope: 'buddy',
      enabled: false,
    })
    buddiesEngine.setBuddyAlert(from, 'joinRequests', false)
  }
  const open = onPress
    ? () => {
        onPress()
      }
    : undefined

  const canAnswer = canReply && (status === 'pending' || changing)

  const title = notificationHeadline({ ...entry, name: askerName })

  const summary = joinRequest
    ? {
        details: {
          d: joinRequest.d,
          s: joinRequest.s,
          t: joinRequest.t,
          m: joinRequest.m,
          title: ownPlan?.title,
          location: ownPlan?.location,
        },
        isFollowUp: false,
      }
    : entry.kind === 'shareReply'
      ? replyTo
      : share
        ? { details: share.details, isFollowUp: share.type === 'followUp' }
        : undefined
  const summaryText = summary
    ? sharedEventText(summary.details, summary.isFollowUp, {
        timeDisplayFormat,
        dataProtectionMode,
      })
    : undefined

  return (
    <View style={{ gap: 10, paddingVertical: 12, paddingHorizontal: 14 }}>
      <XView style={{ gap: 10, alignItems: 'flex-start' }}>
        <ContextMenu
          style={{ flex: 1 }}
          onPress={open}
          accessibilityLabel={[
            title,
            summaryText?.title,
            summaryText?.when,
            summaryText?.place,
          ]
            .filter(Boolean)
            .join(', ')}
          hoverRadius={theme.numbers.borderRadiusSm}
          actions={[
            open && {
              id: 'open',
              title: i18n.t('open'),
              systemImage: 'arrow.up.forward.app',
              onPress: open,
            },
            onDismiss && {
              id: 'dismiss',
              title: i18n.t('dismiss'),
              systemImage: 'xmark',
              onPress: onDismiss,
            },
            joinRequest &&
              !mutedJoinRequests && {
                id: 'mute_join_requests',
                title: i18n.t('buddies_turnOffAskToJoinAlerts', {
                  name: askerName,
                }),
                systemImage: 'bell.slash',
                onPress: muteJoinRequests,
              },
          ]}
        >
          <View style={{ gap: 10 }}>
            <XView style={{ gap: 10, alignItems: 'center' }}>
              <View>
                <BuddyAvatar
                  avatar={buddy?.avatar ?? claim?.avatar ?? reconnect?.avatar}
                  name={askerName}
                  color={buddy ?? reconnect}
                  size={36}
                />
                <NotificationUnreadDot unread={unread} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontFamily: theme.fonts.semiBold }}>
                  {title}
                </Text>
                <Text
                  style={{
                    color: theme.colors.textAlt,
                    fontSize: theme.fontSize('sm'),
                  }}
                >
                  {formatRelative(entry.at)}
                </Text>
              </View>
            </XView>

            {summary ? (
              <View style={{ opacity: status === 'cancelled' ? 0.5 : 1 }}>
                <SharedEventSummary
                  details={summary.details}
                  isFollowUp={summary.isFollowUp}
                  nested
                />
              </View>
            ) : entry.shareKey &&
              entry.kind !== 'shareReply' &&
              !isJoinRequest ? (
              <Text style={{ color: theme.colors.textAlt }}>
                {i18n.t('buddies_noLongerAvailable')}
              </Text>
            ) : null}
          </View>
        </ContextMenu>
        {onDismiss ? <NotificationDismissButton onPress={onDismiss} /> : null}
      </XView>

      {share?.planChange && canReply && status !== 'cancelled' ? (
        <PlanChangeSummary change={share.planChange} details={share.details} />
      ) : null}
      {canAnswer ? (
        <ShareAnswerButtons
          disabled={answering.busy}
          onAnswer={reply}
          plan={share?.type === 'plan'}
        />
      ) : share && (status === 'going' || status === 'declined') ? (
        <XView style={{ gap: 10, justifyContent: 'space-between' }}>
          <Text
            numberOfLines={1}
            style={{ flexShrink: 1, color: theme.colors.textAlt }}
          >
            {i18n.t(
              status === 'going'
                ? 'buddies_answeredGoing'
                : 'buddies_answeredDeclined'
            )}
            {replyDelivery ? ` · ${replyDelivery}` : null}
          </Text>
          {!canReply ? null : (
            <Button
              onPress={() => {
                setChanging(true)
              }}
            >
              <Text style={{ color: theme.colors.accent }}>
                {i18n.t('buddies_changeAnswer')}
              </Text>
            </Button>
          )}
        </XView>
      ) : null}

      {joinRequest ? (
        <View style={{ gap: 10 }}>
          {cantInvite && !invited ? (
            <Text style={{ color: theme.colors.textAlt }}>
              {cantInvite.reason === 'changed'
                ? i18n.t('buddies_joinRequestChanged', { name: askerName })
                : cantInvite.organizer
                  ? i18n.t('buddies_joinRequestLinked', {
                      organizer: cantInvite.organizer,
                      name: askerName,
                    })
                  : i18n.t('buddies_joinRequestLinkedUnknown', {
                      name: askerName,
                    })}
            </Text>
          ) : null}
          <XView style={{ gap: 10 }}>
            {invited ? (
              <View
                accessible
                accessibilityLabel={i18n.t('buddies_joinRequestInvited', {
                  name: askerName,
                })}
                style={{
                  flex: 1,
                  alignItems: 'center',
                  paddingVertical: 12,
                  borderRadius: theme.numbers.borderRadiusSm,
                  backgroundColor: theme.colors.accentTranslucent,
                }}
              >
                <LucideIcon
                  icon={CheckIcon}
                  size={20}
                  strokeWidth={2.75}
                  color={theme.colors.accent}
                />
              </View>
            ) : onInvite ? (
              <View style={{ flex: 1 }}>
                <ActionButton onPress={invite}>
                  {i18n.t('buddies_joinRequestInvite')}
                </ActionButton>
              </View>
            ) : null}
            {onDismiss && !invited ? (
              <Button
                style={{ paddingVertical: 10, paddingHorizontal: 12 }}
                onPress={onDismiss}
              >
                <Text style={{ color: theme.colors.textAlt }}>
                  {i18n.t('buddies_joinRequestNotNow')}
                </Text>
              </Button>
            ) : null}
          </XView>
        </View>
      ) : null}

      {entry.kind === 'reconnect' && reconnectFrom && reconnect ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.textAlt }}>
            {i18n.t('buddies_reconnectBody', { name: askerName })}
          </Text>
          <ActionButton
            disabled={busy || asked.busy}
            onPress={() => void asked.reconnect()}
          >
            {i18n.t('buddies_reconnect')}
          </ActionButton>
        </View>
      ) : null}

      {entry.kind === 'claim' && claim ? (
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.textAlt }}>
            {i18n.t('buddies_requestBody', { name: entry.name })}
          </Text>
          <ActionButton
            disabled={busy}
            onPress={() => {
              void run(() => confirmBuddyClaim(claim.inviteId))
            }}
          >
            {i18n.t('buddies_confirm')}
          </ActionButton>
          <Button
            disabled={busy}
            style={{ alignSelf: 'center', paddingVertical: 6 }}
            onPress={() =>
              promptRejectBuddyClaim({
                inviteId: claim.inviteId,
                name: entry.name,
                run,
              })
            }
          >
            <Text style={{ color: theme.colors.error }}>
              {i18n.t('buddies_notWhoIInvited')}
            </Text>
          </Button>
        </View>
      ) : null}
      {answering.conflictSheet}
    </View>
  )
}
