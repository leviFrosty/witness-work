import { useState } from 'react'
import { View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import moment from 'moment'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import DateTimePicker from '@/components/ui/DateTimePicker'
import InfoPopover from '@/components/ui/InfoPopover'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import Section from '@/components/ui/inputs/Section'
import TextInputRow from '@/components/ui/inputs/TextInputRow'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Header from '@/components/ui/layout/Header'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import { formatDateTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { atMinutesOfDay } from '@/lib/normalizeDate'
import useConversations from '@/stores/conversationStore'
import type { RootStackParamList } from '@/types/rootStack'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { incomingShareKey } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

type Props = NativeStackScreenProps<
  RootStackParamList,
  'ProposeFollowUpChanges'
>

export default function ProposeFollowUpChangesScreen({
  route,
  navigation,
}: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { from, shareId, contactId, visitId } = route.params
  const { buddies: sharedBuddies, proposeFollowUpChanges } = useSharedContacts()

  const share = useBuddies(
    (s) => s.incomingShares[incomingShareKey(from, shareId)]
  )
  const buddy = useBuddies((s) =>
    s.buddies.find((candidate) => candidate.inboxId === from)
  )
  const visit = useConversations((s) =>
    visitId ? s.conversations.find((v) => v.id === visitId) : undefined
  )

  const currentDate = (() => {
    if (visit?.followUp?.date) return new Date(visit.followUp.date)
    if (share?.details) {
      return atMinutesOfDay(
        moment(share.details.d, 'YYYY-MM-DD'),
        share.details.s ?? 0
      ).toDate()
    }
    return moment().add(1, 'hour').startOf('minute').toDate()
  })()

  const initialTopic = visit?.followUp?.topic ?? share?.details.topic ?? ''
  const sharedBuddy = sharedBuddies.find((b) => b.inboxId === from)
  const recipientName = buddy
    ? buddyDisplayName(buddy)
    : (sharedBuddy?.name ?? '')

  const [proposedDate, setProposedDate] = useState<Date>(() =>
    moment(currentDate).add(1, 'hour').toDate()
  )
  const [topic, setTopic] = useState(initialTopic)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)

  const shifts = [
    {
      key: '1h',
      testID: 'propose-shift-1h',
      label: i18n.t('followUpProposals.shiftOneHour'),
      date: moment(currentDate).add(1, 'hour').toDate(),
    },
    {
      key: 'tomorrow',
      testID: 'propose-shift-tomorrow',
      label: i18n.t('followUpProposals.shiftTomorrow'),
      date: moment(currentDate).add(1, 'day').toDate(),
    },
    {
      key: 'next-week',
      testID: 'propose-shift-next-week',
      label: i18n.t('followUpProposals.shiftNextWeek'),
      date: moment(currentDate).add(1, 'week').toDate(),
    },
  ]

  const dateDiffers = !moment(proposedDate).isSame(currentDate, 'minute')

  const handleSend = async () => {
    setSending(true)
    let ok = false
    try {
      ok = await proposeFollowUpChanges({
        fromInboxId: from,
        shareId,
        contactId,
        visitId,
        proposedDate,
        proposedTopic: topic.trim() || undefined,
        note: note.trim() || undefined,
      })
    } finally {
      setSending(false)
    }
    if (!ok) return
    navigation.goBack()
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Header
        noInsets
        buttonType='back'
        title={i18n.t('followUpProposals.sheetTitle')}
        rightElement={
          recipientName ? (
            <View style={{ position: 'absolute', right: 0 }}>
              <InfoPopover
                title={i18n.t('followUpProposals.sheetTitle')}
                description={i18n.t('followUpProposals.reviewNotice', {
                  name: recipientName,
                })}
              />
            </View>
          ) : undefined
        }
      />
      <KeyboardAwareScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps='handled'
      >
        <ContentColumn
          style={{
            padding: inputLayout.horizontalPadding,
            paddingBottom: insets.bottom + 32,
            gap: 16,
          }}
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {shifts.map((shift) => {
              const active = moment(proposedDate).isSame(shift.date, 'minute')
              return (
                <Button
                  key={shift.key}
                  testID={shift.testID}
                  noTransform
                  accessibilityRole='button'
                  accessibilityState={{ selected: active }}
                  onPress={() => setProposedDate(shift.date)}
                  style={{
                    minHeight: MIN_TOUCH_TARGET,
                    justifyContent: 'center',
                  }}
                >
                  <View
                    style={{
                      minHeight: 36,
                      paddingHorizontal: 14,
                      borderRadius: 999,
                      borderCurve: 'continuous',
                      borderWidth: 1,
                      borderColor: active
                        ? theme.colors.accent
                        : theme.colors.border,
                      backgroundColor: active
                        ? theme.colors.accentTranslucent
                        : theme.colors.backgroundLighter,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text
                      style={{
                        fontFamily: theme.fonts.semiBold,
                        fontSize: theme.fontSize('sm'),
                        color: active ? theme.colors.accent : theme.colors.text,
                      }}
                    >
                      {shift.label}
                    </Text>
                  </View>
                </Button>
              )
            })}
          </View>

          <Section>
            <InputRowContainer
              label={i18n.t('followUpDate')}
              description={
                dateDiffers
                  ? i18n.t('followUpProposals.currently', {
                      when: formatDateTime(currentDate, { style: 'medium' }),
                    })
                  : undefined
              }
              justifyContent='space-between'
              controlWidth='auto'
            >
              <DateTimePicker
                value={proposedDate}
                onChange={(_event, picked) => {
                  if (picked) setProposedDate(picked)
                }}
                iOSMode='datetime'
              />
            </InputRowContainer>
            <TextInputRow
              label={i18n.t('topic')}
              textInputProps={{
                testID: 'propose-topic-input',
                value: topic,
                onChangeText: setTopic,
                placeholder: i18n.t('topic_placeholder'),
                multiline: true,
                textAlign: 'start',
              }}
            />
            <TextInputRow
              label={i18n.t('note')}
              lastInSection
              textInputProps={{
                testID: 'propose-note-input',
                value: note,
                onChangeText: setNote,
                placeholder: i18n.t('followUpProposals.shortNotePlaceholder'),
                multiline: true,
                textAlign: 'start',
              }}
            />
          </Section>

          <ActionButton
            testID='propose-send-button'
            loading={sending}
            disabled={sending}
            submitShortcut={false}
            onPress={() => void handleSend()}
          >
            {i18n.t('followUpProposals.sendProposal')}
          </ActionButton>
        </ContentColumn>
      </KeyboardAwareScrollView>
    </View>
  )
}
