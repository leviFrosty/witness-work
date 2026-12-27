import { analytics } from '@/lib/analytics'
import {
  BellOff as BellOffIcon,
  Calendar1 as Calendar1Icon,
  MessageCircle as MessageCircleIcon,
  Phone as PhoneIcon,
  SquarePen as SquarePenIcon,
} from 'lucide-react-native'
import React, { useCallback, useMemo, useState } from 'react'
import { View } from 'react-native'
import moment from 'moment'
import { formatDateTime, formatRelative } from '@/lib/dates'
import { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { parsePhoneNumber } from 'awesome-phonenumber'
import { getLocales } from 'expo-localization'

import Wrapper from '@/components/ui/layout/Wrapper'
import Text from '@/components/ui/MyText'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import DateTimePicker from '@/components/ui/DateTimePicker'
import ContextMenu from '@/components/ui/ContextMenu'
import ContactPreview from '@/components/ContactPreview'
import useContactMenuActions from '@/hooks/useContactMenuActions'
import useDismissFollowUp from '@/hooks/useDismissFollowUp'
import useOpenContact from '@/hooks/useOpenContact'

import useTheme from '@/contexts/theme'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import {
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET,
  usePreferences,
} from '@/stores/preferences'
import { handleCall, handleMessage } from '@/lib/phone'
import i18n from '@/lib/locales'
import { RootStackParamList, RootStackNavigation } from '@/types/rootStack'
import {
  reminderRequestId,
  savedReminderOffsetMinutes,
} from '@/lib/reminderSchedule'
import { offsetToMinutes, reminderFireDate } from '@/lib/notificationOffset'
import { clearAutoRescheduleMetadata } from '@/lib/autoRescheduleFollowUps'
import { tracking } from '@/lib/tracking'

type Props = NativeStackScreenProps<RootStackParamList, 'RescheduleVisit'>

const QuickActionIconButton = ({
  icon,
  label,
  onPress,
}: {
  icon: typeof PhoneIcon
  label: string
  onPress: () => void
}) => {
  const theme = useTheme()
  return (
    <Button
      onPress={onPress}
      accessibilityLabel={label}
      style={{
        width: 36,
        height: 36,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <IconButton icon={icon} iconStyle={{ color: theme.colors.textAlt }} />
    </Button>
  )
}

const ChoiceCard = ({
  icon,
  title,
  description,
  ctaLabel,
  onCta,
  variant = 'primary',
  children,
}: {
  icon: typeof PhoneIcon
  title: string
  description: string
  ctaLabel: string
  onCta: () => void
  variant?: 'primary' | 'secondary'
  children?: React.ReactNode
}) => {
  const theme = useTheme()
  const isPrimary = variant === 'primary'
  return (
    <View
      style={{
        backgroundColor: theme.colors.backgroundLighter,
        borderRadius: theme.numbers.borderRadiusLg,
        padding: 20,
        gap: 14,
      }}
    >
      <View style={{ gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <IconButton icon={icon} iconStyle={{ color: theme.colors.accent }} />
          <Text
            style={{
              fontSize: 15,
              fontFamily: theme.fonts.bold,
              color: theme.colors.text,
            }}
          >
            {title}
          </Text>
        </View>
        <Text
          style={{
            fontSize: 13,
            color: theme.colors.textAlt,
          }}
        >
          {description}
        </Text>
      </View>
      {children}
      <Button
        onPress={onCta}
        style={{
          backgroundColor: isPrimary ? theme.colors.accent : 'transparent',
          borderRadius: theme.numbers.borderRadiusSm,
          borderWidth: isPrimary ? 0 : 1,
          borderColor: theme.colors.border,
          paddingVertical: 14,
          alignItems: 'center',
        }}
      >
        <Text
          style={{
            color: isPrimary ? theme.colors.textInverse : theme.colors.text,
            fontFamily: theme.fonts.bold,
          }}
        >
          {ctaLabel}
        </Text>
      </Button>
    </View>
  )
}

const OrDivider = () => {
  const theme = useTheme()
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        marginVertical: 10,
      }}
    >
      <View
        style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }}
      />
      <Text
        style={{
          fontSize: 11,
          fontFamily: theme.fonts.bold,
          color: theme.colors.textAlt,
          letterSpacing: tracking(1),
        }}
      >
        {i18n.t('or').toUpperCase()}
      </Text>
      <View
        style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }}
      />
    </View>
  )
}

const QuickDateChips = ({
  value,
  onPick,
}: {
  value: Date
  onPick: (d: Date) => void
}) => {
  const theme = useTheme()

  const options = useMemo(() => {
    const h = value.getHours()
    const m = value.getMinutes()
    const s = value.getSeconds()
    const ms = value.getMilliseconds()
    const withCurrentTime = (base: moment.Moment) =>
      base.hours(h).minutes(m).seconds(s).milliseconds(ms).toDate()
    return [
      {
        key: 'tomorrow',
        label: i18n.t('tomorrow'),
        date: withCurrentTime(moment().add(1, 'day')),
      },
      {
        key: 'plus3',
        label: i18n.t('plusDays', { count: 3 }),
        date: withCurrentTime(moment().add(3, 'days')),
      },
      {
        key: 'nextWeek',
        label: i18n.t('nextWeek'),
        date: withCurrentTime(moment().add(1, 'week')),
      },
    ]
  }, [value])

  return (
    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
      {options.map((opt) => {
        const active = moment(value).isSame(opt.date, 'minute')
        return (
          <Button
            key={opt.key}
            onPress={() => onPick(opt.date)}
            style={{
              paddingVertical: 8,
              paddingHorizontal: 12,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: active ? theme.colors.accent : theme.colors.border,
              backgroundColor: active
                ? theme.colors.accentTranslucent
                : 'transparent',
            }}
          >
            <Text
              style={{
                fontSize: 13,
                fontFamily: theme.fonts.semiBold,
                color: active ? theme.colors.accent : theme.colors.text,
              }}
            >
              {opt.label}
            </Text>
          </Button>
        )
      })}
    </View>
  )
}

const RescheduleVisitScreen = ({ route, navigation }: Props) => {
  const openContact = useOpenContact()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { visitId, contactId } = route.params
  const { contacts } = useContacts()
  const { conversations, updateConversation } = useConversations()
  const { returnVisitNotificationOffset, returnVisitAlwaysNotify } =
    usePreferences()

  const contact = useMemo(
    () => contacts.find((c) => c.id === contactId),
    [contacts, contactId]
  )
  const conversation = useMemo(
    () => conversations.find((c) => c.id === visitId),
    [conversations, visitId]
  )

  const originalDate = conversation?.followUp?.date
    ? new Date(conversation.followUp.date)
    : null
  const [newDate, setNewDate] = useState(() => {
    const baseTime = originalDate ?? new Date()
    return moment()
      .add(1, 'day')
      .hours(baseTime.getHours())
      .minutes(baseTime.getMinutes())
      .seconds(0)
      .milliseconds(0)
      .toDate()
  })

  const phoneFormatted = useMemo(() => {
    if (!contact?.phone) return null
    return parsePhoneNumber(contact.phone, {
      regionCode: contact.phoneRegionCode || getLocales()[0]?.regionCode || '',
    })
  }, [contact?.phone, contact?.phoneRegionCode])

  const dismiss = useCallback(() => {
    if (navigation.canGoBack()) navigation.goBack()
  }, [navigation])

  const dismissFollowUp = useDismissFollowUp()
  const contactActions = useContactMenuActions(contact, {
    showOpen: true,
    onAddVisit: (notAtHome) => {
      if (!contact) return
      dismiss()
      navigation.navigate('Visit Form', {
        contactId: contact.id,
        notAtHome,
      })
    },
    onRemoved: () => dismiss(),
  })

  const handleReschedule = useCallback(() => {
    if (!conversation) return

    const existingFollowUp = conversation.followUp
    const notifyMe = existingFollowUp
      ? existingFollowUp.notifyMe
      : returnVisitAlwaysNotify
    const offsetMinutes = notifyMe
      ? ((existingFollowUp
          ? savedReminderOffsetMinutes(
              new Date(existingFollowUp.date),
              existingFollowUp
            )
          : null) ??
        offsetToMinutes({
          ...DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET,
          ...returnVisitNotificationOffset,
        }))
      : null
    const fireAt =
      offsetMinutes === null ? null : reminderFireDate(newDate, offsetMinutes)

    updateConversation({
      ...conversation,
      followUp: {
        ...(existingFollowUp
          ? clearAutoRescheduleMetadata(existingFollowUp)
          : { notifyMe }),
        date: newDate,
        reminderOffsetMinutes: offsetMinutes ?? undefined,

        notifications: fireAt
          ? [{ id: reminderRequestId('visit', conversation.id), date: fireAt }]
          : [],

        dismissed: false,
      },
    })

    analytics.capture('follow_up_rescheduled', {
      was_dismissed: !!existingFollowUp?.dismissed,
      reminder_scheduled: !!fireAt && fireAt.getTime() > Date.now(),
    })
    dismiss()
  }, [
    conversation,
    newDate,
    returnVisitAlwaysNotify,
    returnVisitNotificationOffset,
    updateConversation,
    dismiss,
  ])

  const handleAddConversation = useCallback(() => {
    if (!contact) return

    dismiss()
    navigation.navigate('Visit Form', {
      contactId: contact.id,
      followUpVisitId: conversation?.id,
    })
  }, [contact, conversation?.id, dismiss, navigation])

  const openContactDetails = () => {
    if (contact) openContact({ id: contact.id })
  }

  if (!conversation || !contact) {
    return (
      <Wrapper insets='bottom'>
        <View style={{ padding: 20 }}>
          <Text>{i18n.t('contactNotFoundForId')}</Text>
          <Button onPress={dismiss}>
            <Text style={{ color: theme.colors.accent }}>
              {i18n.t('cancel')}
            </Text>
          </Button>
        </View>
      </Wrapper>
    )
  }

  const isOverdue = originalDate
    ? moment(originalDate).isBefore(moment())
    : false
  const dueLabel = originalDate
    ? isOverdue
      ? i18n.t('overdueBy', {
          time: formatRelative(originalDate, { withoutSuffix: true }),
        })
      : formatRelative(originalDate)
    : null

  return (
    <Wrapper insets='bottom'>
      <View
        style={{
          paddingHorizontal: 20,
          paddingTop: 20,
          paddingBottom: insets.bottom + 20,
          gap: 20,
        }}
      >
        <View
          style={{
            backgroundColor: theme.colors.backgroundLighter,
            borderRadius: theme.numbers.borderRadiusLg,
            padding: 20,
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <ContextMenu
            style={{ flex: 1 }}
            actions={contactActions}
            onPress={openContactDetails}
            hoverRadius={theme.numbers.borderRadiusMd}
            preview={
              <ContactPreview contact={contact} lastVisit={conversation} />
            }
          >
            <View style={{ gap: 6 }}>
              {dueLabel ? (
                <View
                  style={{
                    alignSelf: 'flex-start',
                    backgroundColor: isOverdue
                      ? theme.colors.warnTranslucent
                      : theme.colors.accentTranslucent,
                    borderRadius: 999,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 11,
                      fontFamily: theme.fonts.bold,
                      color: isOverdue
                        ? theme.colors.warn
                        : theme.colors.accent,
                      letterSpacing: tracking(1),
                    }}
                  >
                    {dueLabel.toUpperCase()}
                  </Text>
                </View>
              ) : null}
              <Text
                style={{ fontSize: 22, fontFamily: theme.fonts.bold }}
                numberOfLines={1}
              >
                {contact.name}
              </Text>
              {originalDate ? (
                <Text
                  style={{
                    fontSize: 13,
                    color: theme.colors.textAlt,
                    fontFamily: theme.fonts.semiBold,
                  }}
                >
                  {formatDateTime(originalDate)}
                </Text>
              ) : null}
              {conversation.note ? (
                <View style={{ marginTop: 8, gap: 2 }}>
                  <Text
                    style={{
                      fontSize: 11,
                      fontFamily: theme.fonts.bold,
                      color: theme.colors.textAlt,
                      letterSpacing: tracking(1),
                    }}
                  >
                    {i18n.t('youLastWrote').toUpperCase()}
                  </Text>
                  <Text
                    style={{
                      fontSize: 13,
                      color: theme.colors.text,
                      fontStyle: 'italic',
                    }}
                    numberOfLines={3}
                  >
                    {`"${conversation.note}"`}
                  </Text>
                </View>
              ) : null}
              {conversation.followUp?.topic ? (
                <Text
                  style={{
                    fontSize: 13,
                    color: theme.colors.text,
                    marginTop: 6,
                  }}
                  numberOfLines={3}
                >
                  {conversation.followUp.topic}
                </Text>
              ) : null}
            </View>
          </ContextMenu>

          {phoneFormatted?.valid ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <QuickActionIconButton
                icon={PhoneIcon}
                label={i18n.t('call')}
                onPress={() =>
                  handleCall(
                    contact,
                    phoneFormatted,
                    navigation as unknown as RootStackNavigation
                  )
                }
              />
              <QuickActionIconButton
                icon={MessageCircleIcon}
                label={i18n.t('message')}
                onPress={() =>
                  handleMessage(
                    contact,
                    phoneFormatted,
                    navigation as unknown as RootStackNavigation
                  )
                }
              />
            </View>
          ) : null}
        </View>

        <View>
          <ChoiceCard
            icon={Calendar1Icon}
            title={i18n.t('pickNewDate')}
            description={i18n.t('rescheduleDescription')}
            ctaLabel={i18n.t('reschedule')}
            onCta={handleReschedule}
          >
            <QuickDateChips value={newDate} onPick={setNewDate} />
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'flex-start',
              }}
            >
              <DateTimePicker
                value={newDate}
                onChange={(_e, picked) => picked && setNewDate(picked)}
                iOSMode='datetime'
              />
            </View>
          </ChoiceCard>

          <OrDivider />

          <ChoiceCard
            icon={SquarePenIcon}
            title={i18n.t('alreadyHadVisit')}
            description={i18n.t('alreadyHadVisitDescription')}
            ctaLabel={i18n.t('logVisit')}
            onCta={handleAddConversation}
            variant='secondary'
          />
        </View>

        {conversation.followUp ? (
          <Button
            onPress={() => dismissFollowUp(conversation, dismiss)}
            style={{
              alignSelf: 'center',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingVertical: 8,
              paddingHorizontal: 12,
            }}
          >
            <IconButton
              icon={BellOffIcon}
              size={12}
              iconStyle={{ color: theme.colors.textAlt }}
            />
            <Text
              style={{
                color: theme.colors.textAlt,
                fontSize: 13,
              }}
            >
              {i18n.t('dismissFollowUp')}
            </Text>
          </Button>
        ) : null}
      </View>
    </Wrapper>
  )
}

export default RescheduleVisitScreen
