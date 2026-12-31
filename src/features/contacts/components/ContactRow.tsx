import {
  BookOpen as BookOpenIcon,
  Mail as MailIcon,
  MapPin as MapPinIcon,
  MessageCircle as MessageCircleIcon,
  Phone as PhoneIcon,
  Star as StarIcon,
  Tag as TagIcon,
} from 'lucide-react-native'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import AvatarGroup from '@/components/ui/AvatarGroup'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import ContactCard, {
  ContactCardBody,
  ContactCardSubtitle,
} from '@/components/ContactCard'
import { Contact } from '@/types/contact'
import { useState } from 'react'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import { formatRelative } from '@/lib/dates'
import IconButton from '@/components/ui/IconButton'
import { FuseResultMatch } from 'fuse.js'
import SwipeableRow, {
  type Swipeable,
  type SwipeSide,
} from '@/components/ui/SwipeableRow'
import SwipeableArchive from '@/features/contacts/components/swipeableActions/Archive'
import SwipeableDismiss from '@/features/contacts/components/swipeableActions/Dismiss'
import DismissContactSheet from '@/features/contacts/components/DismissContactSheet'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import ContextMenu from '@/components/ui/ContextMenu'
import ContactPreview from '@/components/ContactPreview'
import { stalenessToColor } from '@/lib/contactStaleness'
import { ConversationIndex } from '@/lib/conversationIndex'
import type { SuggestedRowDetail } from '@/lib/suggestedContacts'
import { useMarkerColors } from '@/hooks/useMarkerColors'
import useContactMenuActions, {
  useContactRemovalActions,
} from '@/hooks/useContactMenuActions'
import useDismissContact, {
  notNowDismissOption,
} from '@/hooks/useDismissContact'
import {
  findNameMatch,
  MatchSource,
  pickPreviewMatch,
} from '@/lib/contactsSearch'
import HighlightedText from '@/features/contacts/components/HighlightedText'
import { SelectionCheck } from '@/features/contacts/components/ListSelection'
import useShareContact from '@/features/contacts/hooks/useShareContact'
import { usePreferences } from '@/stores/preferences'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { RootStackNavigation } from '@/types/rootStack'
import {
  contactRowAccessibilityLabel,
  previewText,
} from '@/features/contacts/lib/contactRowLabel'

const SNIPPET_CONTEXT_CHARS = 24

const ICON_BY_SOURCE: Record<Exclude<MatchSource, 'name'>, AppIcon> = {
  customField: TagIcon,
  note: MessageCircleIcon,
  phone: PhoneIcon,
  email: MailIcon,
  address: MapPinIcon,
}

const ContactRow = ({
  contact,
  onPress,
  searchMatches,
  detail,
  index,
  selected = false,
  showsDisclosure = true,
  showOpenInMenu = false,
  onSelect,
  selectionMode = false,
  checked = false,
  offersNotNow = false,
}: {
  selected?: boolean

  showsDisclosure?: boolean

  showOpenInMenu?: boolean

  onSelect?: () => void

  selectionMode?: boolean

  checked?: boolean

  offersNotNow?: boolean
  contact: Contact
  onPress?: () => void

  searchMatches?: readonly FuseResultMatch[]

  detail?: SuggestedRowDetail

  index: ConversationIndex
}) => {
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const sharedContactsLab = useLab('sharedContacts')
  const incomingProposals = useSharedContactsStore(
    (s) => s.incomingFollowUpProposals
  )

  const largeText = useAccessibilityTextSize()
  const markerColors = useMarkerColors()
  const [dismissSheetOpen, setDismissSheetOpen] = useState(false)

  const [dismissSheetMounted, setDismissSheetMounted] = useState(false)
  const legacyShare = useShareContact(contact)
  const share =
    sharedContactsLab && !dataProtectionMode
      ? () => navigation.navigate('ShareContact', { contactId: contact.id })
      : legacyShare
  const dismiss = useDismissContact()
  const menu = useContactMenuActions(contact, {
    showOpen: showOpenInMenu,
    onShare: share,
    onSelect,
    onNotNow: offersNotNow
      ? () => void dismiss(contact, notNowDismissOption)
      : undefined,
  })

  const { archive, remove } = useContactRemovalActions(contact)
  const swipeRemoval = archive ?? remove

  const nameMatch = findNameMatch(searchMatches)
  const previewMatch = pickPreviewMatch(searchMatches)
  const stripeColor = stalenessToColor(
    index.stalenessFor(contact.id),
    markerColors
  )
  const isActiveBibleStudy = index.studiedThisMonthIds.has(contact.id)
  const hasStudiedPreviously = index.studyContactIds.has(contact.id)
  const mostRecentConversation =
    index.mostRecentConvByContact.get(contact.id) ?? null
  const lastVisitText = mostRecentConversation
    ? formatRelative(mostRecentConversation.date)
    : i18n.t('noRecentConversation_plural')
  const cityText = contact.address?.city ? ` · ${contact.address.city}` : ''

  const sharedCollaborators = contact.shared
    ? contact.shared.members.filter(
        (m) => m.memberId !== contact.shared!.myMemberId
      )
    : []

  const hasPendingProposal =
    Boolean(
      mostRecentConversation?.followUp?.proposals?.some(
        (p) => p.status === 'pending'
      )
    ) ||
    Boolean(
      contact.shared?.spaceId &&
        Object.values(incomingProposals).some(
          (inc) =>
            inc.status === 'pending' && inc.spaceId === contact.shared?.spaceId
        )
    )
  const hasPendingTransfer = Boolean(
    contact.shared?.pendingTransfer && contact.shared.role === 'owner'
  )

  const isFollowUpShare =
    contact.shared?.scope === 'followUp' && contact.shared.role !== 'owner'
  const followUpDone =
    isFollowUpShare && contact.shared?.completionState !== 'open'
  const followUpOwnerName = isFollowUpShare
    ? (contact.shared?.members.find((m) => m.role === 'owner')?.name ??
      contact.shared?.completedByName ??
      '')
    : ''

  const sharedStatusBadge = followUpDone
    ? {
        label: i18n.t('sharedContacts.doneReadyToDismiss'),
        needsAttention: true,
      }
    : hasPendingProposal
      ? {
          label: i18n.t('sharedContacts.proposalWaiting'),
          needsAttention: true,
        }
      : hasPendingTransfer
        ? {
            label: i18n.t('sharedContacts.transferOfferedBadge'),
            needsAttention: false,
          }
        : null

  const accessibilityLabel = contactRowAccessibilityLabel({
    name: contact.name,
    subtitle: previewMatch
      ? previewText(previewMatch.match, SNIPPET_CONTEXT_CHARS)
      : detail
        ? detail.text
        : `${lastVisitText}${cityText}`,
    study: hasStudiedPreviously
      ? isActiveBibleStudy
        ? 'active'
        : 'past'
      : null,
    favorite: !!contact.isFavorite,
  })

  const handleSwipeOpen = (side: SwipeSide, swipeable: Swipeable) => {
    swipeable.reset()
    if (side === 'leading') {
      setDismissSheetMounted(true)
      setDismissSheetOpen(true)
    } else {
      swipeRemoval?.onPress()
    }
  }

  const card = (
    <ContactCard
      accessible={selectionMode}
      accessibilityRole={selectionMode ? 'checkbox' : undefined}
      accessibilityState={selectionMode ? { checked } : undefined}
      accessibilityLabel={selectionMode ? accessibilityLabel : undefined}
      accessibilityActions={selectionMode ? [{ name: 'activate' }] : undefined}
      onAccessibilityAction={
        selectionMode
          ? (event) => {
              if (event.nativeEvent.actionName === 'activate') onPress?.()
            }
          : undefined
      }
      stripeColor={stripeColor}
      selected={selected || (selectionMode && checked)}
    >
      <ContactCardBody
        contact={contact}
        leading={selectionMode && <SelectionCheck checked={checked} />}
        name={
          <HighlightedText
            text={contact.name}
            match={nameMatch}
            baseStyle={{ fontSize: 18 }}
            numberOfLines={largeText ? undefined : 1}
            wholeWords={largeText}
          />
        }
        subtitle={
          <View style={{ gap: 4 }}>
            {previewMatch ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <LucideIcon
                  icon={ICON_BY_SOURCE[previewMatch.source]}
                  size={9}
                  style={{ color: theme.colors.textAlt }}
                />
                <View style={{ flex: 1 }}>
                  <HighlightedText
                    text={previewMatch.match.value ?? ''}
                    match={previewMatch.match}
                    contextChars={SNIPPET_CONTEXT_CHARS}
                    baseStyle={{
                      color: theme.colors.textAlt,
                      fontSize: 11,
                    }}
                    numberOfLines={1}
                    ltr={
                      previewMatch.source === 'phone' ||
                      previewMatch.source === 'email'
                    }
                  />
                </View>
              </View>
            ) : isFollowUpShare ? (
              <ContactCardSubtitle>
                {followUpOwnerName
                  ? i18n.t('sharedContacts.visitWithOwner', {
                      name: followUpOwnerName,
                    })
                  : i18n.t('sharedContacts.sharedFollowUpBadge')}
                {cityText}
              </ContactCardSubtitle>
            ) : detail ? (
              <ContactCardSubtitle
                color={
                  detail.tone === 'due' ? theme.colors.warnText : undefined
                }
              >
                {detail.text}
              </ContactCardSubtitle>
            ) : (
              <ContactCardSubtitle>
                {lastVisitText}
                {cityText}
              </ContactCardSubtitle>
            )}
            {sharedStatusBadge ? (
              <View
                style={{
                  alignSelf: 'flex-start',
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 5,
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: theme.colors.card,
                }}
              >
                {sharedStatusBadge.needsAttention ? (
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: theme.colors.accent,
                    }}
                  />
                ) : null}
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 10,
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.textAlt,
                  }}
                >
                  {sharedStatusBadge.label}
                </Text>
              </View>
            ) : null}
          </View>
        }
        trailing={
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
            accessibilityElementsHidden
            importantForAccessibility='no-hide-descendants'
          >
            {sharedCollaborators.length > 0 ? (
              <AvatarGroup
                size={16}
                ringColor={
                  selected
                    ? theme.colors.accentTranslucent
                    : theme.colors.backgroundLighter
                }
              >
                {sharedCollaborators.slice(0, 3).map((member) => (
                  <SharedPersonAvatar
                    key={member.memberId}
                    name={member.name}
                    avatar={member.avatar}
                    color={member.color}
                    size={16}
                  />
                ))}
              </AvatarGroup>
            ) : null}
            {hasStudiedPreviously && (
              <IconButton
                iconStyle={{
                  color: isActiveBibleStudy
                    ? theme.colors.text
                    : theme.colors.textAlt,
                }}
                fill={isActiveBibleStudy ? theme.colors.text : 'none'}
                icon={BookOpenIcon}
              />
            )}
            {contact.isFavorite && (
              <IconButton
                icon={StarIcon}
                iconStyle={{ color: theme.colors.warn }}
                fill={theme.colors.warn}
                size='sm'
              />
            )}
            {showsDisclosure && !selectionMode && (
              <IconButton
                iconStyle={{
                  color: isActiveBibleStudy
                    ? theme.colors.text
                    : theme.colors.textAlt,
                }}
                icon={ChevronForwardIcon}
              />
            )}
          </View>
        }
      />
    </ContactCard>
  )

  return (
    <>
      <SwipeableRow
        enabled={!selectionMode}
        trailingTone={dataProtectionMode ? 'destructive' : 'neutral'}
        containerStyle={{ backgroundColor: 'transparent' }}
        renderLeadingActions={() => <SwipeableDismiss size='sm' />}
        renderTrailingActions={() => (
          <SwipeableArchive size='sm' permanent={dataProtectionMode} />
        )}
        onSwipeableOpen={handleSwipeOpen}
      >
        <ContextMenu
          actions={menu}
          deferHost
          onPress={onPress}
          accessibilityLabel={accessibilityLabel}
          testID={`contact-row-${contact.id}`}
          accessible={!selectionMode}
          disabled={selectionMode}
          hoverRadius={theme.numbers.borderRadiusSm}
          preview={
            <ContactPreview
              contact={contact}
              lastVisit={mostRecentConversation}
            />
          }
        >
          {card}
        </ContextMenu>
      </SwipeableRow>
      {dismissSheetMounted && (
        <DismissContactSheet
          open={dismissSheetOpen}
          setOpen={setDismissSheetOpen}
          contact={contact}
        />
      )}
    </>
  )
}

export default ContactRow
