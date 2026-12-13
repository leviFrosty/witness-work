import {
  ArrowLeftRight as ArrowLeftRightIcon,
  Bell as BellIcon,
  CalendarClock as CalendarClockIcon,
  CalendarDays as CalendarDaysIcon,
  CalendarPlus as CalendarPlusIcon,
  Check as CheckIcon,
  CircleCheck as CircleCheckIcon,
  DoorClosed as DoorClosedIcon,
  Plus as PlusIcon,
  RefreshCw as RefreshCwIcon,
  TriangleAlert as TriangleAlertIcon,
  UserPlus as UserPlusIcon,
  X as XIcon,
} from 'lucide-react-native'
import moment from 'moment'
import { useState } from 'react'
import { View } from 'react-native'
import {
  ActionChip,
  ActionChipIcon,
  CHIP_HEIGHT,
} from '@/components/ui/ActionChip'
import { AvatarBadge } from '@/components/ui/Avatar'
import AvatarGroup, { AvatarGroupCount } from '@/components/ui/AvatarGroup'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import StatusCaption from '@/components/ui/StatusCaption'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import { actionForeground } from '@/hooks/useContactActionColor'
import useLogNotAtHome from '@/hooks/useLogNotAtHome'
import { isAutoReschedulePaused } from '@/lib/autoRescheduleFollowUps'
import { formatMonthDayCompact, formatRelative, formatTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { relativeDayLabel, visitDayLabel } from '@/lib/visitDates'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import type { Contact, SharedContactMeta } from '@/types/contact'
import type { FollowUpProposal } from '@/types/visit'
import FollowUpProposalCallout from '@/features/contacts/components/sharing/FollowUpProposalCallout'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import { UpNext } from '@/features/contacts/lib/visitTimeline'

const EDGE = 16

export type ContactVisitPlan = UpNext & {
  status: 'upcoming' | 'missed' | 'attempted'
  triedAt?: Date
}

export type ContactFollowUpBuddy = {
  id: string
  name: string
  color?: string
  avatar?: string
  status?: 'going' | 'declined' | 'pending'
}

type Props = {
  contact: Pick<Contact, 'id' | 'name'>
  plan: ContactVisitPlan | null
  actionColor: string
  overlap: number
  lastNote?: string
  onOpenLast: () => void
  onLastNoteLayout?: (height: number) => void
  onEdit: () => void
  onDismiss: () => void
  onLogVisit: () => void
  onPlan?: () => void
  onInviteBuddy?: () => void
  onManageBuddies?: () => void
  onSuggestFollowUpChange?: () => void
  onDismissSharedFollowUp?: () => void
  proposerColorFor?: (inboxId: string) => string | undefined
  sharedMeta?: SharedContactMeta
  followUpBuddies?: ContactFollowUpBuddy[]
  leadName?: string
  pendingProposals?: FollowUpProposal[]
  onAcceptProposal?: (proposal: FollowUpProposal) => void
  onDeclineProposal?: (proposal: FollowUpProposal) => void
  onCounterProposal?: (proposal: FollowUpProposal) => void
  onCancelTransfer?: () => void
  onOpenDisposition?: () => void
}

const ContactVisitCard = ({
  contact,
  plan,
  actionColor,
  overlap,
  lastNote,
  onOpenLast,
  onLastNoteLayout,
  onEdit,
  onDismiss,
  onLogVisit,
  onPlan,
  onInviteBuddy,
  onManageBuddies,
  onSuggestFollowUpChange,
  onDismissSharedFollowUp,
  proposerColorFor,
  sharedMeta,
  followUpBuddies,
  leadName,
  pendingProposals,
  onAcceptProposal,
  onDeclineProposal,
  onCounterProposal,
  onCancelTransfer,
  onOpenDisposition,
}: Props) => {
  const theme = useTheme()
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const autoRescheduleEnabled = usePreferences(
    (s) => s.autoRescheduleMissedFollowUps
  )
  const autoRescheduleMaxCount = usePreferences((s) => s.autoRescheduleMaxCount)
  const notAtHome = useLogNotAtHome()
  const triedToday = useConversations((s) =>
    s.conversations.some(
      (visit) =>
        visit.contact.id === contact.id &&
        !!visit.notAtHome &&
        moment(visit.date).isSame(moment(), 'day')
    )
  )

  const [buddiesRowWidth, setBuddiesRowWidth] = useState(0)
  const largeText = useAccessibilityTextSize()
  const wrap = largeText ? 'wrap' : 'nowrap'
  const onAction = actionForeground(actionColor)
  const captionStyle = {
    fontSize: theme.fontSize('xs') + 1,
    fontFamily: theme.fonts.semiBold,
    color: theme.colors.textAlt,
  }
  const buttonStyle = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: 14,
    borderRadius: MIN_TOUCH_TARGET / 2,
    backgroundColor: theme.colors.backgroundLighter,
  }

  const isFollowUpShareGuest =
    sharedMeta?.scope === 'followUp' && sharedMeta.role !== 'owner'
  const followUpShareDone =
    isFollowUpShareGuest && sharedMeta?.completionState !== 'open'
  const canEditFollowUpDirectly =
    !sharedMeta ||
    sharedMeta.role === 'owner' ||
    sharedMeta.myEffectiveAccess?.followUpChanges === 'edit'
  const canSuggestFollowUp =
    Boolean(sharedMeta) &&
    sharedMeta?.role !== 'owner' &&
    sharedMeta?.myEffectiveAccess?.followUpChanges === 'suggest'
  const canLogVisits =
    !sharedMeta ||
    sharedMeta.role === 'owner' ||
    sharedMeta.myEffectiveAccess?.logVisits !== false

  const hasBuddiesRow = Boolean(
    plan && ((followUpBuddies && followUpBuddies.length > 0) || leadName)
  )

  const upcoming = plan?.status === 'upcoming'
  const header = (() => {
    if (followUpShareDone) {
      return (
        <StatusCaption
          text={i18n.t('sharedContacts.sharedFollowUpCompletedCaption')}
          icon={CircleCheckIcon}
          color={theme.colors.accent}
        />
      )
    }
    if (plan) {
      const missed = !upcoming && !isFollowUpShareGuest
      const warn = plan.status === 'missed' && !isFollowUpShareGuest
      const tone = warn ? theme.colors.warnText : theme.colors.textAlt
      const dayIsRelative =
        relativeDayLabel(plan.date) !== visitDayLabel(plan.date)
      const caption = isFollowUpShareGuest
        ? i18n.t('sharedContacts.sharedFollowUpBadge')
        : missed
          ? i18n.t('contactDetails.missed', {
              countdown: formatRelative(plan.date),
            })
          : dayIsRelative
            ? i18n.t('contactDetails.upNextSoon')
            : i18n.t('contactDetails.upNext', {
                countdown: formatRelative(plan.date),
              })
      const inlineInviteChip =
        !hasBuddiesRow && onInviteBuddy ? (
          <ActionChip
            icon={UserPlusIcon}
            label={i18n.t('sharedContacts.inviteToVisitShort')}
            onPress={onInviteBuddy}
            testID='contact-visit-invite-buddy'
          />
        ) : null
      return (
        <>
          <StatusCaption
            text={caption}
            icon={warn ? TriangleAlertIcon : undefined}
            color={tone}
            numberOfLines={largeText || !upcoming ? undefined : 1}
          />
          {canEditFollowUpDirectly ? (
            upcoming ? (
              <ActionChip
                icon={CalendarDaysIcon}
                label={i18n.t('editFollowUp_title')}
                onPress={onEdit}
                testID='contact-visit-edit-follow-up'
              />
            ) : (
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
              >
                <ActionChip
                  icon={CalendarClockIcon}
                  label={i18n.t('reschedule')}
                  onPress={onEdit}
                  testID='contact-visit-edit-follow-up'
                />
                <ActionChipIcon
                  icon={XIcon}
                  accessibilityLabel={i18n.t('dismissFollowUpAction')}
                  onPress={onDismiss}
                  testID='contact-visit-dismiss-follow-up'
                />
              </View>
            )
          ) : canSuggestFollowUp && onSuggestFollowUpChange ? (
            <ActionChip
              icon={CalendarClockIcon}
              label={i18n.t('sharedContacts.suggestTimeShort')}
              onPress={onSuggestFollowUpChange}
              testID='contact-visit-suggest-time'
            />
          ) : (
            inlineInviteChip
          )}
        </>
      )
    }
    if (!onPlan)
      return (
        <Text style={{ flexShrink: 1, color: theme.colors.textAlt }}>
          {i18n.t('contactDetails.firstVisitHint')}
        </Text>
      )
    return (
      <>
        <Text style={{ flexShrink: 1, color: theme.colors.textAlt }}>
          {i18n.t('contactDetails.noFollowUp')}
        </Text>
        {canEditFollowUpDirectly ? (
          <ActionChip
            icon={CalendarPlusIcon}
            label={i18n.t('contactDetails.planFollowUp')}
            onPress={onPlan}
            testID='contact-visit-plan-follow-up'
          />
        ) : null}
      </>
    )
  })()

  const showDispositionBanner = Boolean(sharedMeta?.needsTransferDisposition)
  const showPendingTransferBanner = Boolean(
    !showDispositionBanner &&
      sharedMeta?.pendingTransfer &&
      sharedMeta.role === 'owner'
  )

  const maxVisibleAvatars = 3
  const totalFollowUpBuddies = followUpBuddies?.length ?? 0
  const visibleFollowUpBuddies =
    followUpBuddies && totalFollowUpBuddies > maxVisibleAvatars
      ? followUpBuddies.slice(0, maxVisibleAvatars)
      : (followUpBuddies ?? [])
  const extraFollowUpBuddies = Math.max(
    0,
    totalFollowUpBuddies - visibleFollowUpBuddies.length
  )

  const dropBuddiesText =
    (buddiesRowWidth > 0 && buddiesRowWidth < 250) ||
    (largeText && buddiesRowWidth > 0 && buddiesRowWidth < 320)

  const buddiesSummary = (() => {
    if (dropBuddiesText) return ''
    if (followUpBuddies && followUpBuddies.length > 0) {
      if (followUpBuddies.length === 1 && !leadName) {
        const single = followUpBuddies[0]
        const displayName =
          buddiesRowWidth > 0 && buddiesRowWidth < 310
            ? single.name.trim().split(/\s+/)[0]
            : single.name
        return single.status === 'pending'
          ? `${displayName} · ${i18n.t('sharedContacts.invited').toLowerCase()}`
          : displayName
      }
      const goingCount = followUpBuddies.filter(
        (b) => b.status === 'going'
      ).length
      if (goingCount === followUpBuddies.length) {
        return i18n.t('sharedContacts.peopleGoingCount', {
          count: followUpBuddies.length,
        })
      }
      if (goingCount === 0) {
        return i18n.t('sharedContacts.peopleInvitedCount', {
          count: followUpBuddies.length,
        })
      }
      return i18n.t('sharedContacts.peopleAddedCount', {
        count: followUpBuddies.length,
      })
    }
    if (leadName) {
      return i18n.t('sharedContacts.leadLabel', { name: leadName })
    }
    return ''
  })()

  const manageBuddiesTarget = onManageBuddies ?? onInviteBuddy

  return (
    <View
      style={{
        marginTop: -overlap,
        backgroundColor: theme.colors.card,
        borderRadius: theme.numbers.borderRadiusLg,
        paddingTop: EDGE,
        paddingBottom: EDGE,
        shadowColor: '#000',
        shadowOpacity: 0.14,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 4 },
      }}
    >
      {showDispositionBanner && sharedMeta ? (
        <View
          testID='contact-disposition-banner'
          style={{
            marginHorizontal: EDGE,
            marginBottom: 12,
            padding: 12,
            borderRadius: 14,
            backgroundColor: theme.colors.backgroundLighter,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <LucideIcon
            icon={ArrowLeftRightIcon}
            size={18}
            color={theme.colors.textAlt}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm') + 1,
              }}
            >
              {i18n.t('sharedContacts.dispositionBannerTitle', {
                owner: sharedMeta.newOwnerName ?? '',
                name: contact.name,
              })}
            </Text>
            <Text
              style={{
                fontSize: theme.fontSize('xs') + 1,
                color: theme.colors.textAlt,
              }}
            >
              {i18n.t('sharedContacts.dispositionBannerSub')}
            </Text>
          </View>
          <Button
            testID='contact-disposition-choose'
            onPress={onOpenDisposition}
            style={{
              minHeight: MIN_TOUCH_TARGET,
              paddingHorizontal: 14,
              borderRadius: 999,
              backgroundColor: theme.colors.accentTranslucent,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                color: theme.colors.accent,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {i18n.t('sharedContacts.dispositionChooseAction')}
            </Text>
          </Button>
        </View>
      ) : null}

      {showPendingTransferBanner && sharedMeta?.pendingTransfer ? (
        <View
          testID='contact-pending-transfer-banner'
          style={{
            marginHorizontal: EDGE,
            marginBottom: 12,
            padding: 12,
            borderRadius: 14,
            backgroundColor: theme.colors.backgroundLighter,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <LucideIcon
            icon={ArrowLeftRightIcon}
            size={18}
            color={theme.colors.textAlt}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm') + 1,
              }}
            >
              {i18n.t('sharedContacts.transferPendingTitle', {
                name: sharedMeta.pendingTransfer.targetName ?? '',
              })}
            </Text>
            <Text
              style={{
                fontSize: theme.fontSize('xs') + 1,
                color: theme.colors.textAlt,
              }}
            >
              {i18n.t('sharedContacts.transferPendingSub', {
                name: sharedMeta.pendingTransfer.targetName ?? '',
              })}
            </Text>
          </View>
          <Button
            testID='contact-pending-transfer-cancel'
            onPress={onCancelTransfer}
            style={{
              minHeight: MIN_TOUCH_TARGET,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 999,
              backgroundColor: theme.colors.card,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('xs') + 1,
                color: theme.colors.textAlt,
              }}
            >
              {i18n.t('sharedContacts.cancelOffer')}
            </Text>
          </Button>
        </View>
      ) : null}

      {header && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: wrap,
            columnGap: 10,
            rowGap: 6,
            minHeight: CHIP_HEIGHT,
            paddingStart: EDGE + 2,
            paddingEnd: EDGE,
          }}
        >
          {header}
        </View>
      )}
      {(plan || lastNote || followUpShareDone) && (
        <View
          style={{
            paddingTop: plan || followUpShareDone ? 8 : 4,
            paddingHorizontal: EDGE + 2,
            gap: 6,
          }}
        >
          {followUpShareDone ? (
            <Text
              accessibilityRole='header'
              style={{
                fontSize: theme.fontSize('lg'),
                fontFamily: theme.fonts.bold,
              }}
            >
              {i18n.t('sharedContacts.loggedByBanner', {
                name:
                  sharedMeta?.completedByName ??
                  sharedMeta?.members.find((m) => m.role === 'owner')?.name ??
                  '',
              })}
            </Text>
          ) : plan ? (
            <Text
              accessibilityRole='header'
              style={
                upcoming || isFollowUpShareGuest
                  ? {
                      fontSize: theme.fontSize('xl'),
                      fontFamily: theme.fonts.bold,
                    }
                  : {
                      fontSize: theme.fontSize('lg'),
                      fontFamily: theme.fonts.semiBold,
                    }
              }
            >
              {upcoming || isFollowUpShareGuest
                ? i18n.t('contactDetails.upNextWhen', {
                    day: relativeDayLabel(plan.date),
                    time: formatTime(plan.date),
                  })
                : i18n.t('contactDetails.plannedFor', {
                    day: visitDayLabel(plan.date),
                    time: formatTime(plan.date),
                  })}
            </Text>
          ) : null}
          {plan?.topic && (
            <Text
              numberOfLines={2}
              style={{ fontSize: theme.fontSize('sm') + 1, lineHeight: 19 }}
            >
              {plan.topic}
            </Text>
          )}
          {upcoming && plan?.autoRescheduledFrom && (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <LucideIcon
                icon={RefreshCwIcon}
                size={12}
                color={theme.colors.accent}
              />
              <Text
                style={{
                  ...captionStyle,
                  color: theme.colors.accent,
                  flexShrink: 1,
                }}
              >
                {autoRescheduleMaxCount !== null && plan.autoRescheduleCount
                  ? i18n.t('autoRescheduledFromCount', {
                      date: formatMonthDayCompact(
                        moment(plan.autoRescheduledFrom)
                      ),
                      count: plan.autoRescheduleCount,
                      max: autoRescheduleMaxCount,
                    })
                  : i18n.t('autoRescheduledFrom', {
                      date: formatMonthDayCompact(
                        moment(plan.autoRescheduledFrom)
                      ),
                    })}
              </Text>
            </View>
          )}
          {plan?.status === 'missed' &&
            !isFollowUpShareGuest &&
            autoRescheduleEnabled &&
            isAutoReschedulePaused(plan.visit, autoRescheduleMaxCount) && (
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
              >
                <LucideIcon
                  icon={RefreshCwIcon}
                  size={12}
                  color={theme.colors.warnText}
                />
                <Text
                  style={{
                    ...captionStyle,
                    color: theme.colors.warnText,
                    flexShrink: 1,
                  }}
                >
                  {i18n.t('autoReschedulePausedNote', {
                    count: plan.visit.followUp?.autoRescheduleCount ?? 0,
                  })}
                </Text>
              </View>
            )}
          {upcoming && plan?.notifyMe && (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <LucideIcon
                icon={BellIcon}
                size={12}
                color={theme.colors.textAlt}
              />
              <Text style={{ ...captionStyle, flexShrink: 1 }}>
                {i18n.t('contactDetails.reminderOn')}
              </Text>
            </View>
          )}
          {plan?.status === 'attempted' && plan.triedAt && (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <LucideIcon
                icon={DoorClosedIcon}
                size={12}
                color={theme.colors.textAlt}
              />
              <Text style={{ ...captionStyle, flexShrink: 1 }}>
                {i18n.t('contactDetails.attempted', {
                  when: formatRelative(plan.triedAt),
                })}
              </Text>
            </View>
          )}
          {hasBuddiesRow ? (
            <View
              testID='contact-visit-buddies-row'
              onLayout={(e) => setBuddiesRowWidth(e.nativeEvent.layout.width)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                paddingTop: 2,
              }}
            >
              <Button
                testID='contact-visit-manage-buddies'
                onPress={manageBuddiesTarget}
                disabled={!manageBuddiesTarget}
                hitSlop={0}
                style={{
                  flex: 1,
                  flexShrink: 1,
                  minHeight: MIN_TOUCH_TARGET,
                  marginVertical: -5,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 7,
                }}
              >
                {visibleFollowUpBuddies.length > 0 ? (
                  <AvatarGroup size={24} ringColor={theme.colors.card}>
                    {visibleFollowUpBuddies.map((buddy) => (
                      <SharedPersonAvatar
                        key={buddy.id}
                        name={buddy.name}
                        avatar={buddy.avatar}
                        color={buddy.color}
                        size={24}
                      >
                        {buddy.status === 'going' ? (
                          <AvatarBadge
                            color={theme.colors.accent}
                            icon={CheckIcon}
                            ringColor={theme.colors.card}
                          />
                        ) : buddy.status === 'declined' ? (
                          <AvatarBadge
                            color={theme.colors.error}
                            icon={XIcon}
                            ringColor={theme.colors.card}
                          />
                        ) : null}
                      </SharedPersonAvatar>
                    ))}
                    {extraFollowUpBuddies > 0 ? (
                      <AvatarGroupCount count={extraFollowUpBuddies} />
                    ) : null}
                  </AvatarGroup>
                ) : null}
                {buddiesSummary ? (
                  <Text
                    numberOfLines={1}
                    ellipsizeMode='tail'
                    style={{
                      flexShrink: 1,
                      fontSize: theme.fontSize('sm'),
                      fontFamily: theme.fonts.medium,
                      color: theme.colors.textAlt,
                    }}
                  >
                    {buddiesSummary}
                  </Text>
                ) : null}
                {manageBuddiesTarget ? (
                  <LucideIcon
                    icon={ChevronForwardIcon}
                    size={15}
                    color={theme.colors.textAlt}
                  />
                ) : null}
              </Button>
              {onInviteBuddy ? (
                <ActionChip
                  testID='contact-visit-invite-buddy'
                  icon={UserPlusIcon}
                  label={i18n.t('sharedContacts.inviteToVisitShort')}
                  onPress={onInviteBuddy}
                />
              ) : null}
            </View>
          ) : null}
          {plan && pendingProposals && pendingProposals.length > 0
            ? pendingProposals.map((proposal) => (
                <FollowUpProposalCallout
                  key={proposal.id}
                  proposal={proposal}
                  currentDate={plan.date}
                  currentTopic={plan.topic}
                  proposerColor={proposerColorFor?.(proposal.fromInboxId)}
                  onAccept={onAcceptProposal}
                  onDecline={onDeclineProposal}
                  onCounter={onCounterProposal}
                />
              ))
            : null}
          {lastNote && !isFollowUpShareGuest && (
            <Button
              onPress={onOpenLast}
              testID='contact-visit-last-conversation'
              onLayout={(e) => onLastNoteLayout?.(e.nativeEvent.layout.height)}
              hitSlop={0}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                minHeight: MIN_TOUCH_TARGET,
                marginVertical: -3,
              }}
            >
              <Text
                numberOfLines={largeText ? 4 : 2}
                style={{
                  flex: 1,
                  fontSize: theme.fontSize('sm') + 1,
                  lineHeight: 19,
                }}
              >
                <Text
                  style={{
                    fontSize: theme.fontSize('sm') + 1,
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.textAlt,
                  }}
                >
                  {i18n.t('contactDetails.lastConversation')}
                </Text>
                {` ${lastNote}`}
              </Text>
              <LucideIcon
                icon={ChevronForwardIcon}
                size={16}
                color={theme.colors.textAlt}
              />
            </Button>
          )}
        </View>
      )}
      {isFollowUpShareGuest ? (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: wrap,
            gap: 12,
            paddingTop: 14,
            paddingHorizontal: EDGE,
          }}
        >
          {followUpShareDone ? (
            <Button
              testID='contact-visit-dismiss-shared-followup'
              onPress={onDismissSharedFollowUp}
              style={{
                ...buttonStyle,
                flex: 1,
                backgroundColor: actionColor,
              }}
            >
              <LucideIcon icon={CheckIcon} size={16} color={onAction} />
              <Text
                style={{
                  flexShrink: 1,
                  fontFamily: theme.fonts.semiBold,
                  color: onAction,
                }}
              >
                {i18n.t('sharedContacts.dismissAction')}
              </Text>
            </Button>
          ) : (
            <>
              {onSuggestFollowUpChange ? (
                <Button
                  testID='contact-visit-propose-followup'
                  onPress={onSuggestFollowUpChange}
                  style={{
                    ...buttonStyle,
                    flex: 1,
                  }}
                >
                  <LucideIcon
                    icon={CalendarClockIcon}
                    size={16}
                    color={theme.colors.text}
                  />
                  <Text
                    style={{
                      flexShrink: 1,
                      fontFamily: theme.fonts.semiBold,
                      color: theme.colors.text,
                    }}
                  >
                    {i18n.t('followUpProposals.proposeChanges')}
                  </Text>
                </Button>
              ) : null}
              {onDismissSharedFollowUp ? (
                <Button
                  testID='contact-visit-dismiss-shared-followup'
                  onPress={onDismissSharedFollowUp}
                  style={buttonStyle}
                >
                  <Text
                    style={{
                      fontFamily: theme.fonts.semiBold,
                      color: theme.colors.textAlt,
                    }}
                  >
                    {i18n.t('sharedContacts.dismissAction')}
                  </Text>
                </Button>
              ) : null}
            </>
          )}
        </View>
      ) : canLogVisits ? (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: wrap,
            gap: 12,
            paddingTop: header || lastNote ? 14 : 0,
            paddingHorizontal: EDGE,
          }}
        >
          <Button
            onPress={onLogVisit}
            testID='contact-visit-log'
            style={{
              ...buttonStyle,
              ...(largeText ? { flexBasis: '100%' } : { flex: 1 }),
              backgroundColor: actionColor,
            }}
          >
            <LucideIcon icon={PlusIcon} size={16} color={onAction} />
            <Text
              style={{
                flexShrink: 1,
                fontFamily: theme.fonts.semiBold,
                color: onAction,
              }}
            >
              {i18n.t('logVisitAction')}
            </Text>
          </Button>
          {!dataProtectionMode && (
            <Button
              disabled={triedToday}
              onPress={() =>
                notAtHome.logWithUndo(contact, { source: 'contact_details' })
              }
              testID='contact-visit-not-at-home'
              style={{
                ...buttonStyle,
                ...(largeText ? { flex: 1 } : null),
              }}
            >
              <LucideIcon
                icon={triedToday ? CheckIcon : DoorClosedIcon}
                size={16}
                color={triedToday ? theme.colors.textAlt : theme.colors.text}
              />
              <Text
                style={{
                  flexShrink: 1,
                  fontFamily: theme.fonts.semiBold,
                  color: triedToday ? theme.colors.textAlt : theme.colors.text,
                }}
              >
                {i18n.t('notAtHome')}
              </Text>
            </Button>
          )}
        </View>
      ) : null}
    </View>
  )
}

export default ContactVisitCard
