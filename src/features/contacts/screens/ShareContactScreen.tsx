import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  ArrowLeftRight as ArrowLeftRightIcon,
  Bell as BellIcon,
  Check as CheckIcon,
  Link as LinkIcon,
  Shield as ShieldIcon,
} from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import { ChevronForwardIcon, LogOutIcon } from '@/components/ui/DirectionalIcon'
import { inputLayout, RowSeparator } from '@/components/ui/inputs/InputLayout'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import Section from '@/components/ui/inputs/Section'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Header from '@/components/ui/layout/Header'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import confirmDestructive from '@/lib/confirmDestructive'
import { formatDate } from '@/lib/dates'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { ContactShareScope } from '@/types/contact'
import type { RootStackParamList } from '@/types/rootStack'
import ContactAccessTreeSection from '@/features/contacts/components/sharing/ContactAccessTreeSection'
import ContactShareScopePicker from '@/features/contacts/components/sharing/ContactShareScopePicker'
import EmptyBuddiesShareCard from '@/features/contacts/components/sharing/EmptyBuddiesShareCard'
import SharedBuddyPickRow from '@/features/contacts/components/sharing/SharedBuddyPickRow'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import SharedSectionTitle from '@/features/contacts/components/sharing/SharedSectionTitle'
import useShareContact from '@/features/contacts/hooks/useShareContact'
import { sharedContactOwnerName } from '@/features/contacts/lib/sharedContactLabels'
import {
  getOpenFollowUp,
  getUpNext,
  sortVisitsNewestFirst,
} from '@/features/contacts/lib/visitTimeline'

type Props = NativeStackScreenProps<RootStackParamList, 'ShareContact'>

export default function ShareContactScreen({ route, navigation }: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { contactId, initialScope, memberId: initialMemberId } = route.params
  const contact = useContacts((s) => s.contacts.find((c) => c.id === contactId))
  const conversations = useConversations((s) => s.conversations)
  const followUpChildSpaces = useSharedContactsStore(
    (s) => s.followUpChildSpaces
  )
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const oneTimeShare = useShareContact(contact)
  const {
    buddies,
    buddiesRunning,
    shareContact,
    stopSharingWith,
    leaveSharedContact,
    dismissSharedFollowUp,
    cancelTransfer,
    updateContactAlerts,
  } = useSharedContacts()

  const contactVisits = sortVisitsNewestFirst(
    conversations.filter((visit) => visit.contact.id === contactId)
  )
  const upNext = getUpNext(contactVisits)
  const openFollowUp = upNext ?? getOpenFollowUp(contactVisits)

  const [scope, setScope] = useState<ContactShareScope>(
    initialScope === 'followUp' && openFollowUp ? 'followUp' : 'contact'
  )
  const [focusedMemberId, setFocusedMemberId] = useState<string | null>(
    initialMemberId ?? null
  )
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [cancelingTransfer, setCancelingTransfer] = useState(false)

  if (!contact) return null

  const shared = contact.shared
  const isOwner = !shared || shared.role === 'owner'
  const isGuest = shared?.role === 'guest'
  const isFollowUpGuest = isGuest && shared?.scope === 'followUp'
  const ownerName = sharedContactOwnerName(contact)

  const effectiveScope: ContactShareScope =
    isOwner && openFollowUp ? scope : 'contact'

  const childFollowUpMeta =
    effectiveScope === 'followUp'
      ? ((shared?.childFollowUpSpaceId
          ? followUpChildSpaces[shared.childFollowUpSpaceId]
          : undefined) ??
        Object.values(followUpChildSpaces).find(
          (meta) =>
            meta.contactId === contactId &&
            meta.completionState !== 'done' &&
            meta.completionState !== 'canceled'
        ))
      : undefined

  const activeMembers =
    effectiveScope === 'followUp'
      ? (childFollowUpMeta?.members ?? []).filter((m) => m.role !== 'owner')
      : isOwner
        ? (shared?.members ?? []).filter((m) => m.role !== 'owner')
        : (shared?.members ?? [])

  const activeInvites =
    effectiveScope === 'followUp'
      ? (childFollowUpMeta?.pendingInvites ?? [])
      : (shared?.pendingInvites ?? [])

  const memberAndInviteInboxIds = new Set<string>([
    ...activeMembers
      .map((m) => m.inboxId)
      .filter((id): id is string => Boolean(id)),
    ...activeInvites.map((inv) => inv.inboxId),
  ])

  const extraFollowUpBuddies =
    effectiveScope === 'followUp' && isOwner
      ? (openFollowUp?.visit.followUp?.buddies ?? [])
          .filter((inboxId) => !memberAndInviteInboxIds.has(inboxId))
          .map((inboxId) => {
            const buddy = buddies.find((b) => b.inboxId === inboxId)
            const sharedMember = shared?.members.find(
              (m) => m.inboxId === inboxId
            )
            const name = buddy?.name ?? sharedMember?.name ?? ''
            return {
              inboxId,
              name,
              color: buddy?.color ?? sharedMember?.color,
              avatar: buddy?.avatar ?? sharedMember?.avatar,
            }
          })
          .filter((item) => Boolean(item.name))
      : []

  const coveredInboxIds = new Set<string>([
    ...memberAndInviteInboxIds,
    ...extraFollowUpBuddies.map((item) => item.inboxId),
  ])

  const availableBuddies = isOwner
    ? buddies.filter((b) => !coveredInboxIds.has(b.inboxId))
    : []

  const toggleBuddy = (inboxId: string) => {
    setSelectedIds((prev) =>
      prev.includes(inboxId)
        ? prev.filter((id) => id !== inboxId)
        : [...prev, inboxId]
    )
  }

  const pickedBuddies = availableBuddies.filter((b) =>
    selectedIds.includes(b.inboxId)
  )

  const handleScopeChange = (next: ContactShareScope) => {
    setScope(next)
    setSelectedIds([])
  }

  const handleShare = async () => {
    if (pickedBuddies.length === 0) return
    setSending(true)
    let ok = false
    try {
      ok = await shareContact(
        contactId,
        pickedBuddies.map((b) => b.inboxId),
        {
          scope: effectiveScope,
          visitId:
            effectiveScope === 'followUp' ? openFollowUp?.visit.id : undefined,
        }
      )
    } finally {
      setSending(false)
    }
    if (ok) {
      setSelectedIds([])
    }
  }

  const handleStopMember = (memberId: string, memberName: string) => {
    confirmDestructive({
      title: i18n.t('sharedContacts.stopTitle', { name: memberName }),
      description: i18n.t('sharedContacts.stopMessage', {
        contact: contact.name,
        name: memberName,
      }),
      confirmLabel: i18n.t('sharedContacts.stopConfirm'),
      onConfirm: () => {
        void stopSharingWith(contactId, {
          memberId,
          scope: effectiveScope,
        })
      },
    })
  }

  const handleStopFollowUpBuddy = (inboxId: string, buddyName: string) => {
    confirmDestructive({
      title: i18n.t('sharedContacts.stopTitle', { name: buddyName }),
      description: i18n.t('sharedContacts.stopMessage', {
        contact: contact.name,
        name: buddyName,
      }),
      confirmLabel: i18n.t('sharedContacts.removePersonAction'),
      onConfirm: () => {
        void stopSharingWith(contactId, {
          inboxId,
          scope: 'followUp',
        })
      },
    })
  }

  const handleLeave = () => {
    confirmDestructive({
      title: i18n.t('sharedContacts.leaveTitle', { contact: contact.name }),
      description: i18n.t('sharedContacts.leaveMessage'),
      confirmLabel: i18n.t('sharedContacts.leaveConfirm'),
      onConfirm: () => {
        void leaveSharedContact(contactId).then((ok) => {
          if (ok) navigation.popToTop()
        })
      },
    })
  }

  const handleDismissFollowUp = async () => {
    const ok = await dismissSharedFollowUp(contactId)
    if (ok) navigation.popToTop()
  }

  const handleCancelTransfer = async () => {
    setCancelingTransfer(true)
    try {
      await cancelTransfer(contactId)
    } finally {
      setCancelingTransfer(false)
    }
  }

  const shareCtaLabel = () => {
    if (effectiveScope === 'followUp') {
      if (pickedBuddies.length === 1) {
        return i18n.t('sharedContacts.shareFollowUpWithOne', {
          name: pickedBuddies[0].name,
        })
      }
      if (pickedBuddies.length === 2) {
        return i18n.t('sharedContacts.shareFollowUpWithTwo', {
          first: pickedBuddies[0].name,
          second: pickedBuddies[1].name,
        })
      }
      return i18n.t('sharedContacts.shareFollowUpWithMany', {
        count: pickedBuddies.length,
      })
    }
    if (pickedBuddies.length === 1) {
      return i18n.t('sharedContacts.shareWithOne', {
        name: pickedBuddies[0].name,
      })
    }
    if (pickedBuddies.length === 2) {
      return i18n.t('sharedContacts.shareWithTwo', {
        first: pickedBuddies[0].name,
        second: pickedBuddies[1].name,
      })
    }
    return i18n.t('sharedContacts.shareWithMany', {
      count: pickedBuddies.length,
    })
  }

  const alertsEnabled = shared?.alertsEnabled ?? true

  const chevron = (
    <LucideIcon
      icon={ChevronForwardIcon}
      size={14}
      color={theme.colors.textAlt}
    />
  )

  const followUpSubtitle = openFollowUp
    ? [
        openFollowUp.date
          ? formatDate(openFollowUp.date, { style: 'medium' })
          : null,
        openFollowUp.topic || i18n.t('sharedContacts.scopeNextFollowUpSub'),
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined

  const handleStopInvite = (inviteId: string, inviteName: string) => {
    confirmDestructive({
      title: i18n.t('sharedContacts.stopTitle', { name: inviteName }),
      description: i18n.t('sharedContacts.stopMessage', {
        contact: contact.name,
        name: inviteName,
      }),
      confirmLabel: i18n.t('sharedContacts.cancelInviteShort'),
      onConfirm: () => {
        void stopSharingWith(contactId, {
          inviteId,
          scope: effectiveScope,
        })
      },
    })
  }

  const totalPeopleRows =
    activeMembers.length +
    activeInvites.length +
    extraFollowUpBuddies.length +
    availableBuddies.length

  const showEmptyBuddies =
    isOwner &&
    (!buddiesRunning || buddies.length === 0) &&
    activeMembers.length === 0 &&
    activeInvites.length === 0

  const showPermissionsTree =
    isOwner &&
    effectiveScope === 'contact' &&
    ((buddiesRunning && buddies.length > 0) || activeMembers.length > 0)

  const canShowTransferRow =
    isOwner &&
    effectiveScope === 'contact' &&
    buddiesRunning &&
    buddies.length > 0 &&
    !shared?.pendingTransfer

  const hasPendingTransfer =
    isOwner && effectiveScope === 'contact' && Boolean(shared?.pendingTransfer)

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Header
        buttonType='back'
        title={i18n.t('sharedContacts.shareTitle', { name: contact.name })}
      />
      <ScrollView>
        <ContentColumn
          style={{
            padding: inputLayout.horizontalPadding,
            paddingBottom: insets.bottom + 32,
            gap: 20,
          }}
        >
          {dataProtectionMode ? (
            <Card
              testID='share-contact-data-protection'
              style={{
                backgroundColor: theme.colors.backgroundLighter,
                padding: 18,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <LucideIcon
                icon={ShieldIcon}
                size={20}
                color={theme.colors.textAlt}
              />
              <Text
                style={{
                  flex: 1,
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('sm'),
                  lineHeight: 19,
                }}
              >
                {i18n.t('sharedContacts.dataProtectionNote')}
              </Text>
            </Card>
          ) : (
            <>
              {isOwner && openFollowUp ? (
                <ContactShareScopePicker
                  scope={effectiveScope}
                  onChange={handleScopeChange}
                  followUpSubtitle={followUpSubtitle}
                />
              ) : null}

              {showEmptyBuddies ? (
                <EmptyBuddiesShareCard navigation={navigation} />
              ) : totalPeopleRows > 0 ? (
                <View style={{ gap: 8 }}>
                  <SharedSectionTitle
                    info={i18n.t('sharedContacts.liveWithBuddiesInfo')}
                  >
                    {i18n.t('sharedContacts.peopleSectionTitle')}
                  </SharedSectionTitle>
                  <Section>
                    {activeMembers.map((member, index) => {
                      const isLast =
                        index === activeMembers.length - 1 &&
                        activeInvites.length === 0 &&
                        extraFollowUpBuddies.length === 0 &&
                        availableBuddies.length === 0
                      const roleLabel =
                        member.role === 'owner'
                          ? i18n.t('sharedContacts.owner')
                          : effectiveScope === 'followUp'
                            ? i18n.t('sharedContacts.scopeNextFollowUp')
                            : member.formerOwner
                              ? i18n.t('sharedContacts.formerOwnerRole')
                              : i18n.t('sharedContacts.sharedRole')
                      const canManage = isOwner && member.role !== 'owner'
                      const contactLevelMember =
                        effectiveScope === 'followUp'
                          ? shared?.members.find(
                              (m) =>
                                m.role !== 'owner' &&
                                ((member.inboxId &&
                                  m.inboxId === member.inboxId) ||
                                  m.memberId === member.memberId)
                            )
                          : member
                      return (
                        <View key={member.memberId}>
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: inputLayout.labelGap,
                              minHeight: inputLayout.rowMinHeight,
                              paddingVertical: 10,
                              paddingHorizontal: inputLayout.horizontalPadding,
                            }}
                          >
                            <SharedPersonAvatar
                              name={member.name}
                              avatar={member.avatar}
                              color={member.color}
                              size={36}
                            />
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text
                                style={{ fontFamily: theme.fonts.semiBold }}
                              >
                                {member.name}
                              </Text>
                              <Text
                                style={{
                                  color: theme.colors.textAlt,
                                  fontSize: theme.fontSize('sm'),
                                }}
                              >
                                {roleLabel}
                              </Text>
                            </View>
                            {canManage ? (
                              <PullDownMenu
                                testID={`share-contact-stop-${member.memberId}`}
                                accessibilityLabel={member.name}
                                style={{
                                  width: MIN_TOUCH_TARGET,
                                  height: MIN_TOUCH_TARGET,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  marginEnd: -10,
                                }}
                                actions={[
                                  contactLevelMember
                                    ? [
                                        {
                                          id: 'permissions',
                                          title: i18n.t(
                                            'sharedContacts.permissionsForPerson',
                                            { name: member.name }
                                          ),
                                          systemImage: 'slider.horizontal.3',
                                          onPress: () => {
                                            if (effectiveScope !== 'contact') {
                                              setScope('contact')
                                            }
                                            setFocusedMemberId(
                                              contactLevelMember.memberId
                                            )
                                          },
                                        },
                                      ]
                                    : null,
                                  [
                                    {
                                      id: 'stop',
                                      title: i18n.t(
                                        'sharedContacts.stopConfirm'
                                      ),
                                      systemImage: 'person.badge.minus',
                                      destructive: true,
                                      onPress: () =>
                                        handleStopMember(
                                          member.memberId,
                                          member.name
                                        ),
                                    },
                                  ],
                                ]}
                              />
                            ) : null}
                          </View>
                          {!isLast ? <RowSeparator /> : null}
                        </View>
                      )
                    })}

                    {activeInvites.map((invite, index) => {
                      const isLast =
                        index === activeInvites.length - 1 &&
                        extraFollowUpBuddies.length === 0 &&
                        availableBuddies.length === 0
                      return (
                        <View key={invite.inviteId}>
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: inputLayout.labelGap,
                              minHeight: inputLayout.rowMinHeight,
                              paddingVertical: 10,
                              paddingHorizontal: inputLayout.horizontalPadding,
                            }}
                          >
                            <SharedPersonAvatar
                              name={invite.name}
                              color={invite.color}
                              size={36}
                            />
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text
                                style={{ fontFamily: theme.fonts.semiBold }}
                              >
                                {invite.name}
                              </Text>
                              <Text
                                style={{
                                  color: theme.colors.textAlt,
                                  fontSize: theme.fontSize('sm'),
                                }}
                              >
                                {i18n.t('sharedContacts.invited')}
                              </Text>
                            </View>
                            {isOwner ? (
                              <PullDownMenu
                                testID={`share-contact-stop-invite-${invite.inviteId}`}
                                accessibilityLabel={invite.name}
                                style={{
                                  width: MIN_TOUCH_TARGET,
                                  height: MIN_TOUCH_TARGET,
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  marginEnd: -10,
                                }}
                                actions={[
                                  [
                                    {
                                      id: 'cancel-invite',
                                      title: i18n.t('buddies_cancelInvite'),
                                      systemImage: 'xmark',
                                      destructive: true,
                                      onPress: () =>
                                        handleStopInvite(
                                          invite.inviteId,
                                          invite.name
                                        ),
                                    },
                                  ],
                                ]}
                              />
                            ) : null}
                          </View>
                          {!isLast ? <RowSeparator /> : null}
                        </View>
                      )
                    })}

                    {extraFollowUpBuddies.map((item, index) => {
                      const isLast =
                        index === extraFollowUpBuddies.length - 1 &&
                        availableBuddies.length === 0
                      return (
                        <View key={`followup-buddy-${item.inboxId}`}>
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: inputLayout.labelGap,
                              minHeight: inputLayout.rowMinHeight,
                              paddingVertical: 10,
                              paddingHorizontal: inputLayout.horizontalPadding,
                            }}
                          >
                            <SharedPersonAvatar
                              name={item.name}
                              avatar={item.avatar}
                              color={item.color}
                              size={36}
                            />
                            <View style={{ flex: 1, gap: 2 }}>
                              <Text
                                style={{ fontFamily: theme.fonts.semiBold }}
                              >
                                {item.name}
                              </Text>
                              <Text
                                style={{
                                  color: theme.colors.textAlt,
                                  fontSize: theme.fontSize('sm'),
                                }}
                              >
                                {i18n.t('sharedContacts.invited')}
                              </Text>
                            </View>
                            <PullDownMenu
                              testID={`share-contact-remove-buddy-${item.inboxId}`}
                              accessibilityLabel={item.name}
                              style={{
                                width: MIN_TOUCH_TARGET,
                                height: MIN_TOUCH_TARGET,
                                alignItems: 'center',
                                justifyContent: 'center',
                                marginEnd: -10,
                              }}
                              actions={[
                                [
                                  {
                                    id: 'stop-followup-buddy',
                                    title: i18n.t('sharedContacts.stopConfirm'),
                                    systemImage: 'person.badge.minus',
                                    destructive: true,
                                    onPress: () =>
                                      handleStopFollowUpBuddy(
                                        item.inboxId,
                                        item.name
                                      ),
                                  },
                                ],
                              ]}
                            />
                          </View>
                          {!isLast ? <RowSeparator /> : null}
                        </View>
                      )
                    })}

                    {availableBuddies.map((buddy, index) => (
                      <SharedBuddyPickRow
                        key={buddy.inboxId}
                        buddy={buddy}
                        picked={selectedIds.includes(buddy.inboxId)}
                        last={index === availableBuddies.length - 1}
                        testID={`share-contact-buddy-${buddy.inboxId}`}
                        onPress={() => toggleBuddy(buddy.inboxId)}
                      />
                    ))}
                  </Section>
                </View>
              ) : null}

              {showPermissionsTree ? (
                <ContactAccessTreeSection
                  contact={contact}
                  focusedMemberId={focusedMemberId}
                  onFocusMemberChange={setFocusedMemberId}
                  onStopMember={handleStopMember}
                />
              ) : null}

              {shared && !isFollowUpGuest && effectiveScope === 'contact' ? (
                <Section>
                  <InputRowSwitch
                    testID='share-contact-notify'
                    leftIcon={BellIcon}
                    label={i18n.t('sharedContacts.notifyMe')}
                    value={alertsEnabled}
                    onValueChange={(value) =>
                      updateContactAlerts(contactId, {
                        alertsEnabled: value,
                        alertOnVisits: value,
                        alertOnFollowUps: value,
                      })
                    }
                    lastInSection
                  />
                </Section>
              ) : null}

              {isGuest ? (
                <Section>
                  {isFollowUpGuest && shared?.completionState === 'done' ? (
                    <InputRowButton
                      testID='share-contact-dismiss-followup'
                      leftIcon={CheckIcon}
                      label={i18n.t('sharedContacts.dismissAction')}
                      onPress={() => void handleDismissFollowUp()}
                      lastInSection
                    />
                  ) : (
                    <InputRowButton
                      testID='share-contact-leave'
                      leftIcon={LogOutIcon}
                      leftIconColor={theme.colors.error}
                      label={
                        isFollowUpGuest
                          ? i18n.t('sharedContacts.leaveFollowUp')
                          : i18n.t('sharedContacts.leave')
                      }
                      sublabel={
                        isFollowUpGuest
                          ? undefined
                          : i18n.t('sharedContacts.leaveSub', {
                              owner: ownerName,
                            })
                      }
                      onPress={handleLeave}
                      lastInSection
                    />
                  )}
                </Section>
              ) : null}
            </>
          )}

          <View style={{ gap: 8 }}>
            <SharedSectionTitle>
              {i18n.t('sharedContacts.otherWaysTitle')}
            </SharedSectionTitle>
            <Section>
              <InputRowButton
                testID='share-contact-one-time'
                leftIcon={LinkIcon}
                label={i18n.t('sharedContacts.oneTimeCopy')}
                disabled={!oneTimeShare}
                onPress={() => void oneTimeShare?.()}
                lastInSection={!canShowTransferRow && !hasPendingTransfer}
              >
                {chevron}
              </InputRowButton>

              {canShowTransferRow ? (
                <InputRowButton
                  testID='share-contact-transfer'
                  leftIcon={ArrowLeftRightIcon}
                  label={i18n.t('sharedContacts.transferTitle')}
                  onPress={() =>
                    navigation.navigate('TransferContact', { contactId })
                  }
                  lastInSection
                >
                  {chevron}
                </InputRowButton>
              ) : null}

              {hasPendingTransfer && shared?.pendingTransfer ? (
                <View
                  testID='share-contact-pending-transfer'
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: inputLayout.labelGap,
                    minHeight: inputLayout.rowMinHeight,
                    paddingVertical: 10,
                    paddingHorizontal: inputLayout.horizontalPadding,
                  }}
                >
                  <LucideIcon
                    icon={ArrowLeftRightIcon}
                    size={inputLayout.iconSize}
                    color={theme.colors.textAlt}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontFamily: theme.fonts.medium }}>
                      {i18n.t('sharedContacts.transferPendingTitle', {
                        name: shared.pendingTransfer.targetName ?? '',
                      })}
                    </Text>
                    <Text
                      style={{
                        color: theme.colors.textAlt,
                        fontSize: theme.fontSize('sm'),
                      }}
                    >
                      {i18n.t('sharedContacts.transferPendingSub', {
                        name: shared.pendingTransfer.targetName ?? '',
                      })}
                    </Text>
                  </View>
                  <Button
                    variant='outline'
                    testID='share-contact-cancel-transfer'
                    loading={cancelingTransfer}
                    onPress={() => void handleCancelTransfer()}
                    style={{
                      minHeight: MIN_TOUCH_TARGET,
                      paddingHorizontal: 14,
                      borderRadius: 999,
                      justifyContent: 'center',
                      backgroundColor: theme.colors.background,
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: theme.fonts.semiBold,
                        fontSize: theme.fontSize('sm'),
                      }}
                    >
                      {i18n.t('sharedContacts.cancelOffer')}
                    </Text>
                  </Button>
                </View>
              ) : null}
            </Section>
          </View>
        </ContentColumn>
      </ScrollView>
      {pickedBuddies.length > 0 ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            backgroundColor: theme.colors.background,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, 16),
            paddingHorizontal: inputLayout.horizontalPadding,
          }}
        >
          <ContentColumn>
            <ActionButton
              testID='share-contact-submit'
              disabled={sending}
              loading={sending}
              submitShortcut={false}
              onPress={() => void handleShare()}
            >
              {shareCtaLabel()}
            </ActionButton>
          </ContentColumn>
        </View>
      ) : null}
    </View>
  )
}
