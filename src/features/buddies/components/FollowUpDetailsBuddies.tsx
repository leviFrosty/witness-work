import ShareReplyBadge from '@/components/ShareReplyBadge'
import {
  attendanceText,
  attendanceDescription,
} from '@/lib/buddyAttendanceText'
import { useSharedContacts } from '@/contexts/sharedContacts'
import { followUpPeople } from '@/lib/followUpPeople'
import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import { UserPlus as UserPlusIcon } from 'lucide-react-native'
import { ActionChip } from '@/components/ui/ActionChip'
import Avatar from '@/components/ui/Avatar'
import AvatarGroup, { AvatarGroupCount } from '@/components/ui/AvatarGroup'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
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
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

const AVATAR = 26
const MAX_VISIBLE_AVATARS = 3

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
  const sharedContacts = useSharedContacts()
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

  const people = followUpPeople(
    visit,
    contact?.shared,
    followUpChildSpaces,
    sharedContacts
  )
  const coveredIds = new Set(people.map((p) => p.id))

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

  const summaryLabel = people.length
    ? attendanceText(people)
    : leadName
      ? i18n.t('sharedContacts.leadLabel', { name: leadName })
      : ''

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
  }

  return (
    <View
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
        accessibilityLabel={
          people.length ? attendanceDescription(people) : summaryLabel
        }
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
                key={person.id}
                avatar={{ type: 'none', value: '' }}
                name={person.name}
                size={AVATAR}
                background={person.color}
              >
                <ShareReplyBadge status={person.status} ringColor={surface} />
              </Avatar>
            ))}
            {overflow > 0 ? <AvatarGroupCount count={overflow} /> : null}
          </AvatarGroup>
        ) : null}

        {summaryLabel ? (
          <Text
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
