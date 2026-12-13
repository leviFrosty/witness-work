import { useState } from 'react'
import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import {
  Check as CheckIcon,
  UserPlus as UserPlusIcon,
  X as XIcon,
} from 'lucide-react-native'
import { ActionChip } from '@/components/ui/ActionChip'
import Avatar, { AvatarBadge } from '@/components/ui/Avatar'
import AvatarGroup, { AvatarGroupCount } from '@/components/ui/AvatarGroup'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import { withAlpha } from '@/lib/color'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { RootStackNavigation } from '@/types/rootStack'
import type { Visit } from '@/types/visit'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import useShareReplies from '@/features/buddies/hooks/useShareReplies'
import { buddyColor } from '@/features/buddies/lib/buddyColors'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { followUpShareKey } from '@/features/buddies/lib/shares'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

const AVATAR = 26
const MAX_VISIBLE_AVATARS = 3

type MergedPerson = {
  key: string
  name: string
  color?: string
  status: 'going' | 'declined' | 'pending'
}

export default function FollowUpDetailsBuddies({
  visit,
  now,
  onInvited,
  surface,
}: {
  visit: Visit
  now: number
  onInvited: () => void
  surface: string
}) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const largeText = useAccessibilityTextSize()
  const [rowWidth, setRowWidth] = useState(0)
  const enabled = useBuddiesEnabled()
  const sharedContactsLab = useLab('sharedContacts')
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const buddies = useBuddies((state) => state.buddies)
  const contact = useContacts((state) =>
    state.contacts.find((c) => c.id === visit.contact.id)
  )
  const followUpChildSpaces = useSharedContactsStore(
    (s) => s.followUpChildSpaces
  )
  const updateConversation = useConversations((s) => s.updateConversation)

  const followUp = visit.followUp
  const invitedIds = followUp?.buddies ?? []
  const replies = useShareReplies(
    invitedIds.length > 0 ? followUpShareKey(visit.id) : undefined
  )

  if (!followUp || followUp.dismissed) return null

  const childSpace = Object.values(followUpChildSpaces).find(
    (m) =>
      m.contactId === visit.contact.id &&
      m.visitId === visit.id &&
      m.completionState !== 'canceled'
  )

  const canManageViaShareScreen =
    sharedContactsLab &&
    !dataProtectionMode &&
    Boolean(contact) &&
    (!contact?.shared || contact.shared.role === 'owner')

  if (!enabled && !childSpace && !contact?.shared) return null

  const leadName = (() => {
    if (
      followUp.leadMemberId &&
      followUp.leadMemberId === contact?.shared?.myMemberId
    ) {
      return i18n.t('sharedContacts.visitedByYou')
    }
    return followUp.leadName || null
  })()

  const peopleById = new Map<string, MergedPerson>()

  for (const m of childSpace?.members ?? []) {
    if (m.role === 'owner') continue
    const key = m.inboxId ?? m.memberId
    const matchedBuddy = m.inboxId
      ? buddies.find((b) => b.inboxId === m.inboxId)
      : undefined
    const name =
      (matchedBuddy ? buddyDisplayName(matchedBuddy) : '') || m.name.trim()
    if (!name) continue
    peopleById.set(key, {
      key,
      name,
      color:
        m.color ?? (matchedBuddy ? buddyColor(theme, matchedBuddy) : undefined),
      status: 'going',
    })
  }

  for (const inv of childSpace?.pendingInvites ?? []) {
    if (peopleById.has(inv.inboxId)) continue
    const matchedBuddy = buddies.find((b) => b.inboxId === inv.inboxId)
    const name =
      (matchedBuddy ? buddyDisplayName(matchedBuddy) : '') || inv.name.trim()
    if (!name) continue
    peopleById.set(inv.inboxId, {
      key: inv.inboxId,
      name,
      color:
        inv.color ??
        (matchedBuddy ? buddyColor(theme, matchedBuddy) : undefined),
      status: 'pending',
    })
  }

  for (const inboxId of invitedIds) {
    if (peopleById.has(inboxId)) continue
    const matchedBuddy = buddies.find((b) => b.inboxId === inboxId)
    const sharedMember = contact?.shared?.members.find(
      (m) => m.inboxId === inboxId
    )
    const name =
      (matchedBuddy ? buddyDisplayName(matchedBuddy) : '') ||
      sharedMember?.name?.trim() ||
      ''
    if (!name) continue
    const replyStatus = replies?.[inboxId]?.status
    peopleById.set(inboxId, {
      key: inboxId,
      name,
      color:
        sharedMember?.color ??
        (matchedBuddy ? buddyColor(theme, matchedBuddy) : undefined),
      status:
        replyStatus === 'going' || Boolean(sharedMember)
          ? 'going'
          : replyStatus === 'declined'
            ? 'declined'
            : 'pending',
    })
  }

  const people = [...peopleById.values()]
  const coveredIds = new Set(people.map((p) => p.key))

  const uninvited =
    new Date(followUp.date).getTime() > now
      ? buddies.filter(
          (buddy) => buddy.status === 'active' && !coveredIds.has(buddy.inboxId)
        )
      : []

  if (
    people.length === 0 &&
    uninvited.length === 0 &&
    !leadName &&
    !canManageViaShareScreen
  )
    return null

  const invite = (inboxId: string) => {
    const latest = useConversations
      .getState()
      .conversations.find((c) => c.id === visit.id)
    if (!latest?.followUp) return
    updateConversation({
      ...latest,
      followUp: {
        ...latest.followUp,
        buddies: [...(latest.followUp.buddies ?? []), inboxId],
      },
    })
    onInvited()
  }

  const openManageShare = canManageViaShareScreen
    ? () =>
        navigation.navigate('ShareContact', {
          contactId: visit.contact.id,
          initialScope: 'followUp',
        })
    : undefined

  const visible =
    people.length > MAX_VISIBLE_AVATARS
      ? people.slice(0, MAX_VISIBLE_AVATARS)
      : people
  const overflow = Math.max(0, people.length - visible.length)

  const dropText =
    (rowWidth > 0 && rowWidth < 250) ||
    (largeText && rowWidth > 0 && rowWidth < 320)

  const summaryLabel = (() => {
    if (dropText) return ''
    if (people.length === 1 && !leadName) {
      const single = people[0]
      const displayName =
        rowWidth > 0 && rowWidth < 310
          ? single.name.trim().split(/\s+/)[0]
          : single.name
      return single.status === 'pending'
        ? `${displayName} · ${i18n.t('sharedContacts.invited').toLowerCase()}`
        : displayName
    }
    if (people.length >= 2) {
      const goingCount = people.filter((p) => p.status === 'going').length
      if (goingCount === people.length) {
        return i18n.t('sharedContacts.peopleGoingCount', {
          count: people.length,
        })
      }
      if (goingCount === 0) {
        return i18n.t('sharedContacts.peopleInvitedCount', {
          count: people.length,
        })
      }
      return i18n.t('sharedContacts.peopleAddedCount', {
        count: people.length,
      })
    }
    if (leadName) {
      return i18n.t('sharedContacts.leadLabel', { name: leadName })
    }
    return ''
  })()

  if (people.length === 0 && !leadName) {
    if (openManageShare) {
      return (
        <View
          style={{
            paddingTop: 10,
            borderTopWidth: 1,
            borderTopColor: withAlpha(theme.colors.text, 0x14),
            flexDirection: 'row',
            alignItems: 'center',
          }}
        >
          <ActionChip
            testID='visit-details-invite-buddy'
            icon={UserPlusIcon}
            label={i18n.t('sharedContacts.inviteToVisitShort')}
            onPress={openManageShare}
          />
        </View>
      )
    }
    if (uninvited.length === 0) return null
  }

  return (
    <View
      onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}
      style={{
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: withAlpha(theme.colors.text, 0x14),
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      }}
    >
      <Button
        testID='visit-details-manage-buddies'
        onPress={openManageShare}
        disabled={!openManageShare}
        hitSlop={0}
        style={{
          flex: 1,
          flexShrink: 1,
          minHeight: MIN_TOUCH_TARGET,
          marginVertical: -6,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {visible.length > 0 ? (
          <AvatarGroup size={AVATAR} ringColor={surface}>
            {visible.map((person) => (
              <Avatar
                key={person.key}
                avatar={{ type: 'none', value: '' }}
                name={person.name}
                size={AVATAR}
                background={person.color}
              >
                {person.status === 'going' ? (
                  <AvatarBadge
                    color={theme.colors.accent}
                    icon={CheckIcon}
                    ringColor={surface}
                  />
                ) : person.status === 'declined' ? (
                  <AvatarBadge
                    color={theme.colors.error}
                    icon={XIcon}
                    ringColor={surface}
                  />
                ) : null}
              </Avatar>
            ))}
            {overflow > 0 ? <AvatarGroupCount count={overflow} /> : null}
          </AvatarGroup>
        ) : null}

        {summaryLabel ? (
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
            {summaryLabel}
          </Text>
        ) : null}

        {openManageShare && visible.length > 0 ? (
          <LucideIcon
            icon={ChevronForwardIcon}
            size={15}
            color={theme.colors.textAlt}
          />
        ) : null}
      </Button>

      {openManageShare ? (
        <ActionChip
          testID='visit-details-invite-buddy'
          icon={UserPlusIcon}
          label={i18n.t('sharedContacts.inviteToVisitShort')}
          onPress={openManageShare}
        />
      ) : uninvited.length > 0 ? (
        <PullDownMenu
          accessibilityLabel={i18n.t('buddies_inviteBuddies')}
          pointerEffect='highlight'
          actions={uninvited.map((buddy) => ({
            id: buddy.inboxId,
            title: buddyDisplayName(buddy),
            systemImage: 'person.crop.circle',
            onPress: () => invite(buddy.inboxId),
          }))}
        >
          <View
            style={{
              minHeight: MIN_TOUCH_TARGET,
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.text,
              }}
            >
              {i18n.t('sharedContacts.inviteToVisitShort')}
            </Text>
          </View>
        </PullDownMenu>
      ) : null}
    </View>
  )
}
