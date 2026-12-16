import {
  CalendarPlus as CalendarPlusIcon,
  Caravan as CaravanIcon,
  MessagesSquare as MessagesSquareIcon,
} from 'lucide-react-native'
import { noteUserAction } from '@/lib/userAction'
import { ReactNode, useCallback, useState } from 'react'
import { View } from 'react-native'
import FilterChip from '@/components/ui/FilterChip'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import Switch from '@/components/ui/Switch'
import Text from '@/components/ui/MyText'
import * as Crypto from 'expo-crypto'
import { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useEffect, useRef } from 'react'
import Header from '@/components/ui/layout/Header'
import {
  MIN_TOUCH_TARGET,
  webTextTargetFrame,
} from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import Section, { SectionRows } from '@/components/ui/inputs/Section'
import { Visit, type VisitCoVisitor } from '@/types/visit'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import VisitCustomFieldsSection from '@/features/visits/components/VisitCustomFieldsSection'
import TextInputRow from '@/components/ui/inputs/TextInputRow'
import NoteInputRow from '@/components/ui/inputs/NoteInputRow'
import { richTextImages } from '@/lib/richText/inspect'
import { getNoteDoc, hasNote, noteFields } from '@/lib/richText/notes'
import moment from 'moment'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import i18n from '@/lib/locales'
import { measureReward } from '@/lib/actionRewards'
import DateTimePicker, {
  type DateTimePickerEvent,
} from '@/components/ui/DateTimePicker'
import ReminderOffsetSelect from '@/components/ReminderOffsetSelect'
import Wrapper from '@/components/ui/layout/Wrapper'
import IconButton from '@/components/ui/IconButton'
import Button from '@/components/ui/Button'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET,
  DEFAULT_RETURN_VISIT_TIME_OFFSET,
  usePreferences,
} from '@/stores/preferences'
import useNotifications from '@/hooks/notifications'
import { toast } from '@/stores/toasts'
import { RootStackParamList } from '@/types/rootStack'
import {
  offsetFromMinutes,
  offsetToMinutes,
  reminderFireDate,
} from '@/lib/notificationOffset'
import {
  reminderRequestId,
  savedReminderOffsetMinutes,
} from '@/lib/reminderSchedule'
import { analytics } from '@/lib/analytics'
import confirmDestructive from '@/lib/confirmDestructive'
import useDiscardChangesGuard from '@/hooks/useDiscardChangesGuard'
import useDismissFollowUp from '@/hooks/useDismissFollowUp'
import useDraftChanged from '@/hooks/useDraftChanged'
import useOpenContact from '@/hooks/useOpenContact'
import { newVisitIsBibleStudy, plannedFollowUpTopic } from '@/lib/conversations'
import {
  clearAutoRescheduleMetadata,
  hasFollowUpBuddies,
  resolveAutoRescheduleOffset,
} from '@/lib/autoRescheduleFollowUps'
import { useFoldColumn } from '@/components/ui/layout/FoldPane'
import { hasCapability } from '@/lib/platformCapabilities'
import { useReloadState } from '@/lib/reloadRestore'
import { useShallow } from 'zustand/react/shallow'

export type FollowUpBuddiesSlot = (props: {
  visitId: string
  value: string[]
  onChange: (inboxIds: string[]) => void
}) => ReactNode

type Props = NativeStackScreenProps<RootStackParamList, 'Visit Form'> & {
  renderFollowUpBuddies?: FollowUpBuddiesSlot
}
type MomentOffset = {
  amount?: number | undefined
  unit?: moment.unitOfTime.DurationConstructor | undefined
}

const NotificationSection = (props: {
  conversation: Visit
  setConversation: React.Dispatch<React.SetStateAction<Visit>>
  setNotifyMeOffset: React.Dispatch<React.SetStateAction<MomentOffset>>
  notificationsAllowed: boolean
  turnOnNotifications: () => Promise<boolean>
  notifyMeOffset: MomentOffset
  lastInSection: boolean
}) => {
  const {
    lastInSection,
    conversation,
    notificationsAllowed,
    turnOnNotifications,
    notifyMeOffset,
    setConversation,
    setNotifyMeOffset,
  } = props

  const setNotifyMe = (notifyMe: boolean) => {
    setConversation({
      ...conversation,
      followUp: {
        ...conversation.followUp!,
        notifyMe,
      },
    })
  }

  const handleNotifyMeChange = async (notifyMe: boolean) => {
    if (notifyMe && !notificationsAllowed && !(await turnOnNotifications()))
      return
    setNotifyMe(notifyMe)
  }

  const notifyMe = conversation.followUp?.notifyMe || false
  const offsetMinutes = offsetToMinutes(notifyMeOffset)
  const reminderPassed =
    notifyMe &&
    notificationsAllowed &&
    !!conversation.followUp &&
    offsetMinutes !== null &&
    new Date(conversation.followUp.date).getTime() - offsetMinutes * 60_000 <=
      Date.now()

  return (
    <SectionRows>
      <InputRowContainer
        label={i18n.t('notifyMe')}
        lastInSection={lastInSection && (!notificationsAllowed || !notifyMe)}
        description={
          notificationsAllowed ? undefined : i18n.t('notifyMe_description')
        }
        controlWidth='auto'
      >
        <Switch
          accessibilityLabel={i18n.t('notifyMe')}
          value={notifyMe}
          onValueChange={(value) => void handleNotifyMeChange(value)}
        />
      </InputRowContainer>
      {notificationsAllowed && notifyMe && (
        <InputRowContainer
          label={i18n.t('notification')}
          lastInSection={lastInSection}
          controlWidth='full'
          description={
            reminderPassed ? i18n.t('reminderTimePassed') : undefined
          }
        >
          <ReminderOffsetSelect
            value={notifyMeOffset}
            onChange={setNotifyMeOffset}
          />
        </InputRowContainer>
      )}
    </SectionRows>
  )
}

const VisitFormScreen = ({
  route,
  navigation,
  renderFollowUpBuddies,
}: Props) => {
  const foldColumn = useFoldColumn(680)
  const theme = useTheme()
  const openContact = useOpenContact()
  const insets = useSafeAreaInsets()
  const {
    returnVisitTimeOffset,
    returnVisitNotificationOffset,
    returnVisitAlwaysNotify,
    autoRescheduleMissedFollowUps,
    autoRescheduleOffset,
    dataProtectionMode,
  } = usePreferences(
    useShallow((s) => ({
      returnVisitTimeOffset: s.returnVisitTimeOffset,
      returnVisitNotificationOffset: s.returnVisitNotificationOffset,
      returnVisitAlwaysNotify: s.returnVisitAlwaysNotify,
      autoRescheduleMissedFollowUps: s.autoRescheduleMissedFollowUps,
      autoRescheduleOffset: s.autoRescheduleOffset,
      dataProtectionMode: s.dataProtectionMode,
    }))
  )
  const { params } = route
  const {
    conversations,
    addConversation,
    updateConversation,
    deleteConversation,
  } = useConversations(
    useShallow((s) => ({
      conversations: s.conversations,
      addConversation: s.addConversation,
      updateConversation: s.updateConversation,
      deleteConversation: s.deleteConversation,
    }))
  )

  const conversationToEditViaProps = params.visitToEditId
  const conversationToUpdate = conversationToEditViaProps
    ? [...conversations].find((c) => c.id === conversationToEditViaProps)
    : undefined

  const contactId = params.contactId || conversationToUpdate?.contact.id || ''
  const contact = useContacts((s) => s.contacts.find((c) => c.id === contactId))
  const sharedContacts = useSharedContacts()
  const sharedMeta = !dataProtectionMode ? contact?.shared : undefined
  const otherSharedMembers = sharedMeta
    ? sharedMeta.members.filter((m) => m.memberId !== sharedMeta.myMemberId)
    : []
  const mySharedMember = sharedMeta?.members.find(
    (m) => m.memberId === sharedMeta.myMemberId
  )
  const [duplicateDismissed, setDuplicateDismissed] = useState(false)
  const [joiningRecent, setJoiningRecent] = useState(false)
  const scrollRef = useRef<KeyboardAwareScrollView>(null)

  const notAtHome = dataProtectionMode ? undefined : params.notAtHome

  const initialNotifyMeOffset = (): MomentOffset => {
    const followUp = conversationToUpdate?.followUp
    const savedMinutes =
      followUp && savedReminderOffsetMinutes(new Date(followUp.date), followUp)
    if (typeof savedMinutes === 'number')
      return offsetFromMinutes(savedMinutes) ?? { amount: 0, unit: 'minutes' }
    return {
      amount:
        returnVisitNotificationOffset?.amount ??
        DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET.amount,
      unit:
        returnVisitNotificationOffset?.unit ??
        DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET.unit,
    }
  }

  const [notifyMeOffset, setNotifyMeOffset] = useReloadState<MomentOffset>(
    'notifyMeOffset',
    initialNotifyMeOffset()
  )

  const defaultFollowUpDate = () => {
    const date = moment().add(
      returnVisitTimeOffset?.amount ?? DEFAULT_RETURN_VISIT_TIME_OFFSET.amount,
      returnVisitTimeOffset?.unit ?? DEFAULT_RETURN_VISIT_TIME_OFFSET.unit
    )

    if (conversationToUpdate && !conversationToUpdate.notAtHome) {
      const visited = moment(conversationToUpdate.date)
      const sameTime = date
        .clone()
        .hours(visited.hours())
        .minutes(visited.minutes())
      if (sameTime.isAfter(moment()))
        date.hours(visited.hours()).minutes(visited.minutes())
    }

    return date
      .minutes(Math.round(date.minutes() / 15) * 15)
      .startOf('minute')
      .toDate()
  }

  const [bibleStudyPrefilled] = useReloadState(
    'bibleStudyPrefilled',
    () =>
      !conversationToUpdate &&
      newVisitIsBibleStudy({
        conversations,
        contactId,
        date: new Date(),
        notAtHome,
      })
  )

  const plannedTopic = conversationToUpdate
    ? undefined
    : plannedFollowUpTopic({
        conversations,
        followUpVisitId: params.followUpVisitId,
      })

  const getConversationDefaultValue = (): Visit => {
    if (conversationToUpdate) {
      return {
        id: conversationToUpdate.id,
        contact: {
          id: conversationToUpdate.contact.id,
        },
        date: new Date(conversationToUpdate.date),
        isBibleStudy: conversationToUpdate.isBibleStudy,

        followUp: {
          topic: conversationToUpdate.followUp?.topic,
          date: conversationToUpdate.followUp
            ? new Date(conversationToUpdate.followUp.date)
            : defaultFollowUpDate(),
          notifyMe: conversationToUpdate.followUp
            ? conversationToUpdate.followUp.notifyMe
            : returnVisitAlwaysNotify,
          notifications: conversationToUpdate.followUp?.notifications,
          reminderOffsetMinutes:
            conversationToUpdate.followUp?.reminderOffsetMinutes,
          ...(conversationToUpdate.followUp?.dismissed
            ? { dismissed: true }
            : {}),
          ...(conversationToUpdate.followUp?.buddies?.length
            ? { buddies: conversationToUpdate.followUp.buddies }
            : {}),
          ...(conversationToUpdate.followUp?.autoReschedule !== undefined
            ? { autoReschedule: conversationToUpdate.followUp.autoReschedule }
            : {}),
          ...(conversationToUpdate.followUp?.autoRescheduledFrom
            ? {
                autoRescheduledFrom: new Date(
                  conversationToUpdate.followUp.autoRescheduledFrom
                ),
              }
            : {}),
          ...(conversationToUpdate.followUp?.autoRescheduledAt !== undefined
            ? {
                autoRescheduledAt:
                  conversationToUpdate.followUp.autoRescheduledAt,
              }
            : {}),
          ...(conversationToUpdate.followUp?.autoRescheduleCount !== undefined
            ? {
                autoRescheduleCount:
                  conversationToUpdate.followUp.autoRescheduleCount,
              }
            : {}),
          ...(conversationToUpdate.followUp?.autoRescheduleSkippedAt !==
          undefined
            ? {
                autoRescheduleSkippedAt:
                  conversationToUpdate.followUp.autoRescheduleSkippedAt,
              }
            : {}),
          ...(conversationToUpdate.followUp?.leadMemberId
            ? { leadMemberId: conversationToUpdate.followUp.leadMemberId }
            : {}),
          ...(conversationToUpdate.followUp?.leadName
            ? { leadName: conversationToUpdate.followUp.leadName }
            : {}),
          ...(conversationToUpdate.followUp?.proposals?.length
            ? { proposals: conversationToUpdate.followUp.proposals }
            : {}),
        },
        note: conversationToUpdate.note,
        noteDoc: conversationToUpdate.noteDoc,
        notAtHome: conversationToUpdate.notAtHome,
        ...(conversationToUpdate.customFields
          ? { customFields: conversationToUpdate.customFields }
          : {}),
        ...(conversationToUpdate.authorMemberId
          ? { authorMemberId: conversationToUpdate.authorMemberId }
          : {}),
        ...(conversationToUpdate.authorInboxId
          ? { authorInboxId: conversationToUpdate.authorInboxId }
          : {}),
        ...(conversationToUpdate.authorName
          ? { authorName: conversationToUpdate.authorName }
          : {}),
        ...(conversationToUpdate.authorColor
          ? { authorColor: conversationToUpdate.authorColor }
          : {}),
        ...(conversationToUpdate.coVisitors?.length
          ? { coVisitors: conversationToUpdate.coVisitors }
          : {}),
        ...(conversationToUpdate.editedByName
          ? { editedByName: conversationToUpdate.editedByName }
          : {}),
        ...(conversationToUpdate.ownCredit !== undefined
          ? { ownCredit: conversationToUpdate.ownCredit }
          : {}),
      }
    }
    const followUpVisit = params.followUpVisitId
      ? conversations.find((c) => c.id === params.followUpVisitId)
      : undefined
    const followUpBuddyIds = new Set(followUpVisit?.followUp?.buddies ?? [])
    const preselectedCoVisitors: VisitCoVisitor[] =
      sharedMeta && followUpBuddyIds.size > 0
        ? otherSharedMembers
            .filter((m) => m.inboxId && followUpBuddyIds.has(m.inboxId))
            .map((m) => ({
              memberId: m.memberId,
              inboxId: m.inboxId,
              name: m.name,
              color: m.color,
            }))
        : []
    return {
      id: Crypto.randomUUID(),
      contact: {
        id: contactId || '',
      },
      date: new Date(),
      followUp: {
        date: defaultFollowUpDate(),
        topic: '',
        notifyMe: returnVisitAlwaysNotify,
      },
      isBibleStudy: bibleStudyPrefilled,
      notAtHome,
      ...(params.initialNote?.trim()
        ? { note: params.initialNote.trim() }
        : {}),
      ...(preselectedCoVisitors.length > 0
        ? { coVisitors: preselectedCoVisitors }
        : {}),
    }
  }

  const [conversation, setConversation] = useReloadState<Visit>(
    'conversation',
    getConversationDefaultValue()
  )

  const [followUpEnabled, setFollowUpEnabled] = useReloadState<boolean>(
    'followUpEnabled',
    () =>
      conversationToUpdate
        ? !!conversationToUpdate.followUp || !!params.planFollowUp
        : !params.notAtHome
  )

  const dismissFollowUp = useDismissFollowUp()
  const allowLeave = useDiscardChangesGuard(
    useDraftChanged({
      conversation: {
        ...conversation,
        ...noteFields(getNoteDoc(conversation)),
      },
      followUpEnabled,
      notifyMeOffset,
    })
  )

  const handleFollowUpEnabledChange = (enabled: boolean) => {
    setFollowUpEnabled(enabled)
    if (enabled && conversation.followUp?.dismissed) {
      setConversation({
        ...conversation,
        followUp: { ...conversation.followUp, dismissed: false },
      })
    }
  }

  const setCustomField = (id: string, value: string) => {
    const customFields = { ...conversation.customFields }
    if (value.length === 0) delete customFields[id]
    else customFields[id] = value
    setConversation({ ...conversation, customFields })
  }

  const isEditing = conversationToUpdate?.contact.id

  const { allowed: notificationsAllowed, turnOn: turnOnNotifications } =
    useNotifications()

  const handleDateChange = (_: DateTimePickerEvent, date: Date | undefined) => {
    if (!date) {
      return
    }
    setConversation({
      ...conversation,
      date,
    })
  }

  const handleFollowUpDateChange = (
    _: DateTimePickerEvent,
    date: Date | undefined
  ) => {
    if (!date) {
      return
    }
    setConversation({
      ...conversation,
      followUp: conversation.followUp && {
        ...clearAutoRescheduleMetadata(conversation.followUp),
        date,
      },
    })
  }

  const submit = useCallback(() => {
    const buildVisit = (): Visit => {
      const base: Visit = {
        ...conversation,
        ...noteFields(getNoteDoc(conversation)),
      }
      const attributed: Visit =
        sharedMeta && !params.visitToEditId
          ? {
              ...base,
              authorMemberId: sharedMeta.myMemberId,
              authorInboxId: sharedContacts.myInboxId ?? undefined,
              authorName: sharedContacts.myName || mySharedMember?.name,
              authorColor: mySharedMember?.color,
              ownCredit: true,
              coVisitors: base.coVisitors?.length ? base.coVisitors : undefined,
            }
          : sharedMeta
            ? {
                ...base,
                coVisitors: base.coVisitors?.length
                  ? base.coVisitors
                  : undefined,
              }
            : base
      if (!followUpEnabled || !attributed.followUp) {
        return { ...attributed, followUp: undefined }
      }
      const { followUp } = attributed
      const minutes = followUp.notifyMe ? offsetToMinutes(notifyMeOffset) : null
      return {
        ...attributed,
        followUp: {
          ...followUp,
          reminderOffsetMinutes: minutes ?? undefined,

          notifications:
            minutes === null
              ? []
              : [
                  {
                    id: reminderRequestId('visit', conversation.id),
                    date: reminderFireDate(new Date(followUp.date), minutes),
                  },
                ],
        },
      }
    }

    noteUserAction('visit')
    const visit = buildVisit()
    const earned = measureReward('visit')
    if (params.visitToEditId) updateConversation(visit)
    else addConversation(visit)
    toast.success(i18n.t('success'), {
      message: i18n.t(
        params.visitToEditId
          ? 'updated'
          : conversation.notAtHome
            ? 'addedNotAtHome'
            : 'addedConversation'
      ),
      accessory: earned(),
    })
    return Promise.resolve(visit)
  }, [
    addConversation,
    conversation,
    followUpEnabled,
    mySharedMember?.color,
    mySharedMember?.name,
    notifyMeOffset,
    params.visitToEditId,
    sharedContacts.myInboxId,
    sharedContacts.myName,
    sharedMeta,
    updateConversation,
  ])

  useEffect(() => {
    navigation.setOptions({
      header: ({ navigation }) => (
        <Header
          title=''
          noInsets={params.overSheet}
          buttonType={params.fromContactForm ? 'none' : 'exit'}
          onPressLeftIcon={
            params.overSheet || params.returnToContacts
              ? () => navigation.goBack()
              : undefined
          }
          leftElement={
            params.fromContactForm ? (
              <Button
                style={webTextTargetFrame('start')}
                onPress={() =>
                  params.returnToContacts || params.returnOnSave
                    ? navigation.goBack()
                    : openContact({ id: params.contactId! }, 'replace')
                }
              >
                <Text style={{ color: theme.colors.text, fontSize: 16 }}>
                  {i18n.t('skip')}
                </Text>
              </Button>
            ) : undefined
          }
          rightElement={
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 20,
                position: 'absolute',
                right: 0,
              }}
            >
              <Button
                submitShortcut
                style={webTextTargetFrame('end')}
                onPress={async () => {
                  const saved = await submit()
                  if (!saved) {
                    return
                  }

                  if (!isEditing)
                    analytics.capture('visit_created', {
                      not_at_home: !!conversation.notAtHome,
                      bible_study: !!conversation.isBibleStudy,
                      bible_study_prefilled: bibleStudyPrefilled,
                      has_follow_up: followUpEnabled,
                      reminder_enabled:
                        followUpEnabled && !!conversation.followUp?.notifyMe,
                      custom_field_count: Object.keys(
                        conversation.customFields ?? {}
                      ).length,
                      has_note: hasNote(saved),
                      has_formatting: !!saved.noteDoc,
                      note_photos: saved.noteDoc
                        ? richTextImages(saved.noteDoc.doc).length
                        : 0,
                      ...params.logVisit,
                    })

                  allowLeave()

                  if (params.returnToContacts || params.returnOnSave) {
                    navigation.goBack()
                  } else if (isEditing) {
                    navigation.pop()
                  } else if (params.contactId) {
                    openContact({ id: params.contactId }, 'replace')
                  } else {
                    navigation.popToTop()
                  }
                }}
              >
                <Text
                  style={{
                    color: theme.colors.text,
                    textDecorationLine: 'underline',
                    fontSize: 16,
                  }}
                >
                  {isEditing ? i18n.t('save') : i18n.t('add')}
                </Text>
              </Button>
            </View>
          }
        />
      ),
    })
  }, [
    allowLeave,
    bibleStudyPrefilled,
    conversation.id,
    conversation.followUp,
    conversation.isBibleStudy,
    conversation.notAtHome,
    conversation.customFields,
    conversationToUpdate?.contact.id,
    followUpEnabled,
    isEditing,
    navigation,
    openContact,
    params,
    submit,
    theme.colors.text,
    theme.colors.textInverse,
  ])

  const handleRequestDelete = () =>
    confirmDestructive({
      title: i18n.t('deleteConversation'),
      description: i18n.t('deleteConversation_description'),
      onConfirm: () => {
        deleteConversation(conversation.id)

        toast.success(i18n.t('success'), {
          message: i18n.t('deleted'),
        })
        allowLeave()
        navigation.goBack()
      },
    })

  const planning = !!params?.planFollowUp && !!params?.visitToEditId

  const recentOtherVisit =
    !isEditing && !planning && sharedMeta && !duplicateDismissed
      ? conversations.find((v) => {
          if (v.contact.id !== contactId) return false
          if (!v.authorMemberId || v.authorMemberId === sharedMeta.myMemberId)
            return false
          if (
            v.coVisitors?.some((co) => co.memberId === sharedMeta.myMemberId)
          ) {
            return false
          }
          const ageMs = Date.now() - new Date(v.date).getTime()
          return ageMs >= -60_000 && ageMs <= 24 * 60 * 60 * 1000
        })
      : undefined

  const selectedCoVisitorIds = new Set(
    (conversation.coVisitors ?? []).map((co) => co.memberId)
  )

  const toggleCoVisitor = (member: {
    memberId: string
    inboxId?: string
    name: string
    color?: string
  }) => {
    const current = conversation.coVisitors ?? []
    const exists = current.some((co) => co.memberId === member.memberId)
    const next = exists
      ? current.filter((co) => co.memberId !== member.memberId)
      : [
          ...current,
          {
            memberId: member.memberId,
            inboxId: member.inboxId,
            name: member.name,
            color: member.color,
          },
        ]
    setConversation({
      ...conversation,
      coVisitors: next.length > 0 ? next : undefined,
    })
  }

  const coVisitorDescription = (() => {
    const selected = conversation.coVisitors ?? []
    if (selected.length === 0) return i18n.t('sharedContacts.statsCreditYou')
    const names = [
      i18n.t('sharedContacts.visitedByYou'),
      ...selected.map((c) => c.name),
    ]
    const formatted =
      names.length === 2
        ? `${names[0]} & ${names[1]}`
        : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`
    return i18n.t('sharedContacts.statsCreditBoth', { names: formatted })
  })()

  const showCoVisitorsRow =
    !planning && Boolean(sharedMeta) && otherSharedMembers.length > 0

  const getTitle = () => {
    if (planning) {
      const planned = conversationToUpdate?.followUp
      if (!planned) return i18n.t('planFollowUp_title')
      return new Date(planned.date).getTime() < Date.now()
        ? i18n.t('reschedule')
        : i18n.t('editFollowUp_title')
    }
    if (params?.visitToEditId) {
      if (notAtHome) {
        return i18n.t('editNotAtHome')
      }
      return i18n.t('editConversation')
    }

    if (notAtHome) {
      return i18n.t('addNotAtHome')
    }
    return i18n.t('addConversation')
  }

  return (
    <KeyboardAwareScrollView
      ref={scrollRef}
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps='handled'
      contentContainerStyle={{ paddingBottom: insets.bottom + 50 }}
      style={{
        backgroundColor: theme.colors.background,
      }}
    >
      <Wrapper
        insets='none'
        style={[
          {
            gap: 24,
            marginTop: 4,
            paddingHorizontal: 12,
            alignSelf: 'center',
            width: '100%',
            maxWidth: 680,
          },
          foldColumn,
        ]}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 13,
            paddingTop: 12,
          }}
        >
          <IconButton
            icon={
              planning
                ? CalendarPlusIcon
                : conversation.notAtHome
                  ? CaravanIcon
                  : MessagesSquareIcon
            }
            size={18}
            iconStyle={{ color: theme.colors.text }}
          />
          <Text
            accessibilityRole='header'
            style={{ fontSize: 24, fontFamily: theme.fonts.bold }}
          >
            {getTitle()}
          </Text>
        </View>
        {recentOtherVisit ? (
          <View
            testID='visit-form-duplicate-guard'
            style={{
              borderRadius: inputLayout.sectionRadius,
              borderCurve: 'continuous',
              backgroundColor: theme.colors.card,
              padding: 16,
              gap: 12,
            }}
          >
            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontFamily: theme.fonts.semiBold,
                  fontSize: theme.fontSize('md'),
                }}
              >
                {i18n.t('sharedContacts.duplicateGuardTitle', {
                  name: recentOtherVisit.authorName ?? '',
                })}
              </Text>
              <Text
                style={{
                  fontSize: theme.fontSize('sm'),
                  color: theme.colors.textAlt,
                }}
              >
                {i18n.t('sharedContacts.duplicateGuardBody', {
                  name: recentOtherVisit.authorName ?? '',
                })}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                testID='visit-form-join-recent'
                loading={joiningRecent}
                disabled={joiningRecent}
                onPress={() => {
                  setJoiningRecent(true)
                  void sharedContacts
                    .joinRecentVisit(contactId, recentOtherVisit.id)
                    .then((ok) => {
                      setJoiningRecent(false)
                      if (!ok) return
                      allowLeave()
                      navigation.goBack()
                    })
                }}
                style={{
                  flex: 1,
                  minHeight: MIN_TOUCH_TARGET,
                  borderRadius: 999,
                  paddingHorizontal: 14,
                  backgroundColor: theme.colors.accentTranslucent,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.accent,
                  }}
                >
                  {i18n.t('sharedContacts.joinRecentVisit', {
                    name: recentOtherVisit.authorName ?? '',
                  })}
                </Text>
              </Button>
              <Button
                testID='visit-form-log-separate'
                disabled={joiningRecent}
                onPress={() => setDuplicateDismissed(true)}
                style={{
                  minHeight: MIN_TOUCH_TARGET,
                  borderRadius: 999,
                  paddingHorizontal: 16,
                  backgroundColor: theme.colors.backgroundLighter,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.text,
                  }}
                >
                  {i18n.t('sharedContacts.logSeparateVisit')}
                </Text>
              </Button>
            </View>
          </View>
        ) : null}
        {!planning && (
          <Section>
            <InputRowContainer
              label={i18n.t('date')}
              justifyContent='space-between'
              controlWidth='auto'
            >
              <DateTimePicker
                value={conversation.date}
                onChange={handleDateChange}
                iOSMode='datetime'
              />
            </InputRowContainer>
            <NoteInputRow
              label={i18n.t('note')}
              description={
                plannedTopic
                  ? i18n.t('plannedTopic', { topic: plannedTopic })
                  : undefined
              }
              info={
                dataProtectionMode
                  ? i18n.t('dataProtectionNoteHint')
                  : undefined
              }
              placeholder={i18n.t('note_placeholder')}
              note={conversation}
              onChange={(note) =>
                setConversation((current) => ({ ...current, ...note }))
              }
              surface='visit'
              allowImages={!dataProtectionMode}
              lastInSection={Boolean(notAtHome) && !showCoVisitorsRow}
              testID='visit-note'
            />
            {!notAtHome && (
              <InputRowSwitch
                label={i18n.t('conductedBibleStudy')}
                value={conversation.isBibleStudy}
                onValueChange={(isBibleStudy) =>
                  setConversation({ ...conversation, isBibleStudy })
                }
                lastInSection={!showCoVisitorsRow}
              />
            )}
            {showCoVisitorsRow && (
              <InputRowContainer
                label={i18n.t('sharedContacts.whoWasWithYou')}
                info={coVisitorDescription}
                controlWidth='full'
                lastInSection
              >
                <View
                  style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
                >
                  {otherSharedMembers.map((member) => (
                    <FilterChip
                      key={member.memberId}
                      testID={`visit-covisitor-${member.memberId}`}
                      label={member.name}
                      color={member.color}
                      active={selectedCoVisitorIds.has(member.memberId)}
                      onPress={() => toggleCoVisitor(member)}
                    />
                  ))}
                </View>
              </InputRowContainer>
            )}
          </Section>
        )}
        {!planning && (
          <VisitCustomFieldsSection
            customFields={conversation.customFields}
            setCustomField={setCustomField}
            contactId={contactId}
            visitId={conversation.id}
            visitDate={conversation.date}
            scrollBy={(dy) =>
              scrollRef.current?.scrollForExtraHeightOnAndroid(dy)
            }
          />
        )}
        <Section>
          {!planning && (
            <InputRowSwitch
              label={i18n.t('followUp')}
              info={i18n.t('followUp_description')}
              value={followUpEnabled}
              onValueChange={handleFollowUpEnabledChange}
              lastInSection={!followUpEnabled}
            />
          )}
          {followUpEnabled && (
            <>
              <InputRowContainer
                label={i18n.t('followUpDate')}
                justifyContent='space-between'
                controlWidth='auto'
              >
                <DateTimePicker
                  value={conversation.followUp!.date}
                  onChange={handleFollowUpDateChange}
                  iOSMode='datetime'
                />
              </InputRowContainer>
              <TextInputRow
                label={i18n.t('topic')}
                textInputProps={{
                  placeholder: i18n.t('topic_placeholder'),
                  multiline: true,
                  enterKeyHint: 'enter',
                  defaultValue: conversation.followUp?.topic,
                  textAlign: 'start',
                  onChangeText: (topic: string) =>
                    setConversation({
                      ...conversation,
                      followUp: conversation.followUp && {
                        ...conversation.followUp,
                        topic,
                      },
                    }),
                }}
              />
              {!dataProtectionMode &&
                renderFollowUpBuddies?.({
                  visitId: conversation.id,
                  value: conversation.followUp?.buddies ?? [],
                  onChange: (buddies) =>
                    setConversation({
                      ...conversation,
                      followUp: conversation.followUp && {
                        ...conversation.followUp,
                        buddies: buddies.length > 0 ? buddies : undefined,
                      },
                    }),
                })}
              {sharedMeta ? (
                <InputRowContainer
                  label={i18n.t('sharedContacts.pointPerson')}
                  info={i18n.t('sharedContacts.pointPersonSub')}
                  controlWidth='full'
                  lastInSection={
                    !hasCapability('deviceNotifications') &&
                    !autoRescheduleMissedFollowUps
                  }
                >
                  <View
                    style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
                  >
                    <FilterChip
                      testID='visit-lead-anyone'
                      label={i18n.t('sharedContacts.pointPersonAnyone')}
                      active={!conversation.followUp?.leadMemberId}
                      onPress={() =>
                        setConversation({
                          ...conversation,
                          followUp: conversation.followUp && {
                            ...conversation.followUp,
                            leadMemberId: undefined,
                            leadName: undefined,
                          },
                        })
                      }
                    />
                    <FilterChip
                      testID='visit-lead-self'
                      label={i18n.t('sharedContacts.visitedByYou')}
                      active={
                        conversation.followUp?.leadMemberId ===
                        sharedMeta.myMemberId
                      }
                      onPress={() =>
                        setConversation({
                          ...conversation,
                          followUp: conversation.followUp && {
                            ...conversation.followUp,
                            leadMemberId: sharedMeta.myMemberId,
                            leadName:
                              sharedContacts.myName || mySharedMember?.name,
                          },
                        })
                      }
                    />
                    {otherSharedMembers.map((member) => (
                      <FilterChip
                        key={member.memberId}
                        testID={`visit-lead-${member.memberId}`}
                        label={member.name}
                        color={member.color}
                        active={
                          conversation.followUp?.leadMemberId ===
                          member.memberId
                        }
                        onPress={() =>
                          setConversation({
                            ...conversation,
                            followUp: conversation.followUp && {
                              ...conversation.followUp,
                              leadMemberId: member.memberId,
                              leadName: member.name,
                            },
                          })
                        }
                      />
                    ))}
                  </View>
                </InputRowContainer>
              ) : null}
              {hasCapability('deviceNotifications') && (
                <NotificationSection
                  conversation={conversation}
                  notificationsAllowed={notificationsAllowed}
                  turnOnNotifications={turnOnNotifications}
                  notifyMeOffset={notifyMeOffset}
                  setConversation={setConversation}
                  setNotifyMeOffset={setNotifyMeOffset}
                  lastInSection={!autoRescheduleMissedFollowUps}
                />
              )}
              {autoRescheduleMissedFollowUps &&
                (hasFollowUpBuddies(conversation.followUp) ? (
                  <InputRowContainer
                    label={i18n.t('autoRescheduleVisitToggle')}
                    description={i18n.t('autoRescheduleVisitBuddiesNote')}
                    lastInSection
                  />
                ) : (
                  <InputRowSwitch
                    label={i18n.t('autoRescheduleVisitToggle')}
                    description={(() => {
                      const resolved =
                        resolveAutoRescheduleOffset(autoRescheduleOffset)
                      const durationKey =
                        resolved.unit === 'days'
                          ? 'autoRescheduleDuration_days'
                          : 'autoRescheduleDuration_weeks'
                      return i18n.t('autoRescheduleVisitToggle_description', {
                        offset: i18n.t(durationKey, { count: resolved.amount }),
                      })
                    })()}
                    value={conversation.followUp?.autoReschedule !== false}
                    onValueChange={(enabled) =>
                      setConversation({
                        ...conversation,
                        followUp: conversation.followUp && {
                          ...conversation.followUp,
                          autoReschedule: enabled ? undefined : false,
                        },
                      })
                    }
                    lastInSection
                  />
                ))}
            </>
          )}
        </Section>
        {planning && conversationToUpdate?.followUp && (
          <Button
            noTransform
            testID='visit-form-dismiss-follow-up'
            onPress={() =>
              dismissFollowUp(conversationToUpdate, () => {
                allowLeave()
                navigation.goBack()
              })
            }
            accessibilityRole='button'
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: 12,
            }}
          >
            <Text
              style={{
                color: theme.colors.error,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {i18n.t('dismissFollowUpAction')}
            </Text>
          </Button>
        )}
        {isEditing && !planning && (
          <Button
            noTransform
            onPress={handleRequestDelete}
            accessibilityRole='button'
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: 12,
            }}
          >
            <Text
              style={{
                color: theme.colors.error,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {i18n.t('deleteEllipsis')}
            </Text>
          </Button>
        )}
      </Wrapper>
    </KeyboardAwareScrollView>
  )
}

export default VisitFormScreen
