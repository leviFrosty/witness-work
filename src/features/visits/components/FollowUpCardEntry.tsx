import ShareReplyBadge from '@/components/ShareReplyBadge'
import {
  attendanceDescription,
  attendanceSummary,
} from '@/lib/buddyAttendanceText'
import { followUpPeople } from '@/lib/followUpPeople'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import {
  CalendarClock as CalendarClockIcon,
  CircleCheck as CircleCheckIcon,
  DoorClosed as DoorClosedIcon,
  MapPin as MapPinIcon,
  MessageSquareText as MessageSquareTextIcon,
  MessagesSquare as MessagesSquareIcon,
  NotebookPen as NotebookPenIcon,
} from 'lucide-react-native'
import moment from 'moment'
import { View } from 'react-native'
import { getLocales } from 'expo-localization'
import { useNavigation } from '@react-navigation/native'
import ContactPreview from '@/components/ContactPreview'
import Avatar from '@/components/ui/Avatar'
import AvatarGroup from '@/components/ui/AvatarGroup'
import Button from '@/components/ui/Button'
import ContextMenu, {
  type ContextMenuEntries,
} from '@/components/ui/ContextMenu'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import useDismissFollowUp from '@/hooks/useDismissFollowUp'
import useOpenContact from '@/hooks/useOpenContact'
import { addressToString, navigateTo } from '@/lib/address'
import type { FollowUpCardItem } from '@/lib/conversations'
import { formatCalendar, formatRelative } from '@/lib/dates'
import i18n from '@/lib/locales'
import { parsePhoneNumberAsync } from '@/lib/parsePhoneNumberAsync'
import { handleCall, handleMessage } from '@/lib/phone'
import useContacts from '@/stores/contactsStore'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'

type Props = {
  item: FollowUpCardItem
  width: number
  onNotAtHome: (item: FollowUpCardItem) => void
}

export default function FollowUpCardEntry({ item, width, onNotAtHome }: Props) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const openContactDetails = useOpenContact()
  const dismissFollowUp = useDismissFollowUp()
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const defaultNavigationMapProvider = usePreferences(
    (s) => s.defaultNavigationMapProvider
  )
  const { visit, answeredBy, sharedFollowUp } = item
  const sharedContacts = useSharedContacts()
  const { dismissSharedFollowUp } = sharedContacts
  const spaces = useSharedContactsStore((s) => s.followUpChildSpaces)
  const contact = useContacts((s) =>
    s.contacts.find((c) => c.id === visit.contact.id)
  )

  if (!contact || !visit.followUp) return null

  const invitedBuddies = followUpPeople(
    visit,
    contact.shared,
    spaces,
    sharedContacts
  )
  const leadDisplay = (() => {
    const fu = visit.followUp
    if (!fu) return null
    if (fu.leadMemberId && fu.leadMemberId === contact.shared?.myMemberId) {
      return i18n.t('sharedContacts.visitedByYou')
    }
    return fu.leadName || null
  })()

  const followUpDate = moment(visit.followUp.date)
  const isToday = followUpDate.isSame(moment(), 'day')
  const address = addressToString(contact.address)
  const phoneInput = contact.phone?.trim() || null
  const regionCode =
    contact.phoneRegionCode || getLocales()[0]?.regionCode || ''
  const withParsedPhone = (
    run: (parsed: Awaited<ReturnType<typeof parsePhoneNumberAsync>>) => void
  ) => {
    if (!phoneInput) return
    void parsePhoneNumberAsync(phoneInput, { regionCode }).then(run)
  }

  const when = followUpDate.isAfter(moment())
    ? `${formatCalendar(followUpDate)} · ${formatRelative(followUpDate)}`
    : formatCalendar(followUpDate)

  const openVisit = () => {
    if (sharedFollowUp) {
      openContactDetails({ id: contact.id })
      return
    }
    navigation.navigate('Visit Details', { visitId: visit.id })
  }
  const openContact = () =>
    openContactDetails({
      id: contact.id,
      highlightedVisitId: answeredBy?.id ?? visit.id,
    })
  const talked = () => {
    navigation.navigate('Visit Form', {
      contactId: contact.id,
      followUpVisitId: visit.id,
      returnOnSave: true,
    })
  }
  const reschedule = () => {
    if (sharedFollowUp?.ownerInboxId && contact.shared?.spaceId) {
      navigation.navigate('ProposeFollowUpChanges', {
        from: sharedFollowUp.ownerInboxId,
        shareId: contact.shared.spaceId,
        contactId: contact.id,
        visitId: visit.id,
      })
      return
    }
    navigation.navigate('RescheduleVisit', {
      contactId: contact.id,
      visitId: visit.id,
    })
  }

  const actions: ContextMenuEntries = sharedFollowUp
    ? [
        [
          (!!address || !!contact.coordinate) && {
            id: 'navigate',
            title: i18n.t('navigate'),
            systemImage: 'arrow.triangle.turn.up.right.diamond',
            onPress: () => navigateTo(contact, defaultNavigationMapProvider),
          },
          sharedFollowUp.completionState === 'open' &&
            !!sharedFollowUp.ownerInboxId && {
              id: 'suggest_time',
              title: i18n.t('followUpProposals.proposeChanges'),
              systemImage: 'calendar',
              onPress: reschedule,
            },
        ],
        [
          {
            id: 'open_contact',
            title: i18n.t('openContact'),
            systemImage: 'person.crop.circle',
            onPress: openContact,
          },
          {
            id: 'dismiss_shared_followup',
            title: i18n.t('sharedContacts.dismissAction'),
            systemImage: 'xmark.circle',
            onPress: () => void dismissSharedFollowUp(contact.id),
          },
        ],
      ]
    : [
        [
          !!phoneInput && {
            id: 'call',
            title: i18n.t('call'),
            systemImage: 'phone',
            onPress: () =>
              withParsedPhone((parsed) =>
                handleCall(contact, parsed, navigation)
              ),
          },
          !!phoneInput && {
            id: 'message',
            title: i18n.t('message'),
            systemImage: 'message',
            onPress: () =>
              withParsedPhone((parsed) =>
                handleMessage(contact, parsed, navigation)
              ),
          },
          (!!address || !!contact.coordinate) && {
            id: 'navigate',
            title: i18n.t('navigate'),
            systemImage: 'arrow.triangle.turn.up.right.diamond',
            onPress: () => navigateTo(contact, defaultNavigationMapProvider),
          },
          {
            id: 'reschedule',
            title: i18n.t('rescheduleEllipsis'),
            systemImage: 'calendar',
            onPress: reschedule,
          },
        ],
        [
          {
            id: 'open_contact',
            title: i18n.t('openContact'),
            systemImage: 'person.crop.circle',
            onPress: openContact,
          },
          !answeredBy && {
            id: 'dismiss_follow_up',
            title: i18n.t('dismissFollowUpAction'),
            systemImage: 'bell.slash',
            onPress: () => dismissFollowUp(visit),
          },
        ],
      ]

  const detail = (icon: AppIcon, text: string) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <LucideIcon icon={icon} size={14} color={theme.colors.textAlt} />
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          flexShrink: 1,
          fontSize: theme.fontSize('sm'),
          color: theme.colors.textAlt,
        }}
      >
        {text}
      </Text>
    </View>
  )

  const buttonStyle = {
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderCurve: 'continuous' as const,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
  }
  const secondaryButtonStyle = {
    ...buttonStyle,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.card,
  }
  const buttonLabelStyle = {
    fontFamily: theme.fonts.semiBold,
    fontSize: theme.fontSize('sm'),
  }

  const footer = (() => {
    if (sharedFollowUp) {
      if (sharedFollowUp.completionState !== 'open') {
        return (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <LucideIcon
              icon={CircleCheckIcon}
              size={18}
              color={theme.colors.accent}
            />
            <Text style={{ ...buttonLabelStyle, flex: 1 }} numberOfLines={1}>
              {i18n.t('sharedContacts.loggedByBanner', {
                name:
                  sharedFollowUp.completedByName ?? sharedFollowUp.ownerName,
              })}
            </Text>
            <Button
              testID={`shared-followup-dismiss-${contact.id}`}
              onPress={() => void dismissSharedFollowUp(contact.id)}
              style={secondaryButtonStyle}
            >
              <Text style={buttonLabelStyle}>
                {i18n.t('sharedContacts.dismissAction')}
              </Text>
            </Button>
          </View>
        )
      }

      return (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button
            testID={`shared-followup-open-${contact.id}`}
            onPress={openContact}
            style={{ ...secondaryButtonStyle, flex: 1 }}
          >
            <LucideIcon
              icon={NotebookPenIcon}
              size={16}
              color={theme.colors.text}
            />
            <Text numberOfLines={1} style={buttonLabelStyle}>
              {i18n.t('sharedContacts.openVisitNotesAction')}
            </Text>
          </Button>
          {sharedFollowUp.ownerInboxId ? (
            <Button
              testID={`shared-followup-suggest-${contact.id}`}
              onPress={reschedule}
              style={{ ...secondaryButtonStyle, flex: 1 }}
            >
              <LucideIcon
                icon={CalendarClockIcon}
                size={16}
                color={theme.colors.text}
              />
              <Text numberOfLines={1} style={buttonLabelStyle}>
                {i18n.t('sharedContacts.suggestTimeShort')}
              </Text>
            </Button>
          ) : null}
        </View>
      )
    }

    if (answeredBy) {
      return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <LucideIcon
            icon={CircleCheckIcon}
            size={18}
            color={theme.colors.accent}
          />
          <Text style={{ ...buttonLabelStyle, flex: 1 }} numberOfLines={1}>
            {i18n.t(
              answeredBy.notAtHome
                ? 'followUpCard_notAtHomeLogged'
                : 'followUpCard_conversationLogged'
            )}
          </Text>
          {answeredBy.notAtHome && (
            <Button onPress={reschedule} hitSlop={8}>
              <Text style={{ ...buttonLabelStyle, color: theme.colors.accent }}>
                {i18n.t('reschedule')}
              </Text>
            </Button>
          )}
        </View>
      )
    }
    if (!isToday) {
      return (
        <Button onPress={reschedule} style={secondaryButtonStyle}>
          <LucideIcon
            icon={CalendarClockIcon}
            size={16}
            color={theme.colors.text}
          />
          <Text style={buttonLabelStyle}>{i18n.t('reschedule')}</Text>
        </Button>
      )
    }
    return (
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button
          onPress={talked}
          style={{
            ...buttonStyle,
            flex: 1,
            backgroundColor: theme.colors.accent,
          }}
        >
          <LucideIcon
            icon={MessagesSquareIcon}
            size={16}
            color={theme.colors.textInverse}
          />
          <Text
            numberOfLines={1}
            style={{ ...buttonLabelStyle, color: theme.colors.textInverse }}
          >
            {i18n.t('followUpCard_talked')}
          </Text>
        </Button>
        {!dataProtectionMode && (
          <Button
            onPress={() => onNotAtHome(item)}
            style={{ ...secondaryButtonStyle, flex: 1 }}
          >
            <LucideIcon
              icon={DoorClosedIcon}
              size={16}
              color={theme.colors.text}
            />
            <Text numberOfLines={1} style={buttonLabelStyle}>
              {i18n.t('notAtHome')}
            </Text>
          </Button>
        )}
        <Button
          onPress={reschedule}
          accessibilityLabel={i18n.t('reschedule')}
          style={{ ...secondaryButtonStyle, width: 44, paddingHorizontal: 0 }}
        >
          <LucideIcon
            icon={CalendarClockIcon}
            size={18}
            color={theme.colors.text}
          />
        </Button>
      </View>
    )
  })()

  return (
    <View
      testID={`follow-up-card-${contact.id}`}
      style={{
        width,
        padding: 14,
        gap: 12,
        borderRadius: theme.numbers.borderRadiusLg,
        backgroundColor: theme.colors.backgroundLighter,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <View style={{ flexDirection: 'row', gap: 4 }}>
        <ContextMenu
          actions={actions}
          onPress={openVisit}
          accessibilityLabel={contact.name}
          hoverRadius={theme.numbers.borderRadiusMd}
          preview={<ContactPreview contact={contact} lastVisit={visit} />}
          style={{ flex: 1, minWidth: 0 }}
        >
          <View style={{ gap: 10 }}>
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}
            >
              <Avatar
                avatar={contact.avatar ?? { type: 'none', value: '' }}
                name={contact.name}
                size={40}
                background={contact.avatarBackground ?? undefined}
              />
              <View style={{ flex: 1, flexShrink: 1, minWidth: 0, gap: 2 }}>
                <Text
                  numberOfLines={1}
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('md'),
                  }}
                >
                  {contact.name}
                </Text>
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.textAlt,
                  }}
                >
                  {when}
                </Text>
              </View>
            </View>
            {sharedFollowUp ? (
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}
              >
                <Avatar
                  avatar={{ type: 'none', value: '' }}
                  name={sharedFollowUp.ownerName}
                  size={20}
                  background={sharedFollowUp.ownerColor}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    fontSize: theme.fontSize('xs') + 1,
                    color: theme.colors.textAlt,
                    fontFamily: theme.fonts.medium,
                  }}
                >
                  {visit.isBibleStudy
                    ? i18n.t('sharedContacts.studyWithOwner', {
                        name: sharedFollowUp.ownerName,
                      })
                    : i18n.t('sharedContacts.visitWithOwner', {
                        name: sharedFollowUp.ownerName,
                      })}
                </Text>
              </View>
            ) : null}
            {!!visit.followUp.topic &&
              detail(MessageSquareTextIcon, visit.followUp.topic)}
            {!!address && detail(MapPinIcon, address)}
            {!sharedFollowUp && (invitedBuddies.length > 0 || leadDisplay) && (
              <View
                testID={`follow-up-card-buddies-${visit.id}`}
                accessible
                accessibilityLabel={[
                  leadDisplay &&
                    i18n.t('sharedContacts.leadLabel', { name: leadDisplay }),
                  attendanceDescription(invitedBuddies),
                ]
                  .filter(Boolean)
                  .join(', ')}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              >
                {invitedBuddies.length > 0 ? (
                  <AvatarGroup
                    size={24}
                    ringColor={theme.colors.backgroundLighter}
                  >
                    {invitedBuddies.slice(0, 3).map((b) => (
                      <Avatar
                        key={b.id}
                        avatar={{ type: 'none', value: '' }}
                        name={b.name}
                        size={24}
                        background={b.color}
                      >
                        <ShareReplyBadge
                          status={b.status}
                          ringColor={theme.colors.backgroundLighter}
                        />
                      </Avatar>
                    ))}
                  </AvatarGroup>
                ) : null}
                {leadDisplay || invitedBuddies.length ? (
                  <Text
                    style={{
                      flex: 1,
                      fontSize: theme.fontSize('xs') + 1,
                      color: theme.colors.textAlt,
                      fontFamily: theme.fonts.medium,
                    }}
                  >
                    {[
                      leadDisplay &&
                        i18n.t('sharedContacts.leadLabel', {
                          name: leadDisplay,
                        }),
                      attendanceSummary(invitedBuddies),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                ) : null}
              </View>
            )}
          </View>
        </ContextMenu>
        <PullDownMenu
          actions={actions}
          accessibilityLabel={i18n.t('more')}
          style={{ height: 40, justifyContent: 'center' }}
        />
      </View>
      <View style={{ flex: 1 }} />
      {footer}
    </View>
  )
}
