import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import ActionButton from '@/components/ui/ActionButton'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import Section from '@/components/ui/inputs/Section'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Header from '@/components/ui/layout/Header'
import Text from '@/components/ui/MyText'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import type { RootStackParamList } from '@/types/rootStack'
import EmptyBuddiesShareCard from '@/features/contacts/components/sharing/EmptyBuddiesShareCard'
import SharedBuddyPickRow from '@/features/contacts/components/sharing/SharedBuddyPickRow'
import SharedSectionTitle from '@/features/contacts/components/sharing/SharedSectionTitle'

type Props = NativeStackScreenProps<RootStackParamList, 'TransferContact'>

export default function TransferContactScreen({ route, navigation }: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { contactId } = route.params
  const contact = useContacts((s) => s.contacts.find((c) => c.id === contactId))
  const { buddies, buddiesRunning, offerTransfer } = useSharedContacts()
  const [pickedInboxId, setPickedInboxId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  if (!contact) return null

  const collaboratorInboxIds = new Set(
    (contact.shared?.members ?? [])
      .filter((m) => m.memberId !== contact.shared?.myMemberId)
      .map((m) => m.inboxId)
      .filter((id): id is string => Boolean(id))
  )

  const sortedBuddies = [...buddies].sort((a, b) => {
    const aCollab = collaboratorInboxIds.has(a.inboxId) ? 0 : 1
    const bCollab = collaboratorInboxIds.has(b.inboxId) ? 0 : 1
    return aCollab - bCollab
  })

  const pickedBuddy = sortedBuddies.find((b) => b.inboxId === pickedInboxId)

  const handleOffer = async () => {
    if (!pickedBuddy) return
    setSending(true)
    let ok = false
    try {
      ok = await offerTransfer(contactId, pickedBuddy.inboxId)
    } finally {
      setSending(false)
    }
    if (!ok) return
    navigation.goBack()
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Header
        buttonType='back'
        title={i18n.t('sharedContacts.transferTitle')}
      />
      <ScrollView>
        <ContentColumn
          style={{
            padding: inputLayout.horizontalPadding,
            paddingBottom: insets.bottom + 32,
            gap: 20,
          }}
        >
          {!buddiesRunning || sortedBuddies.length === 0 ? (
            <EmptyBuddiesShareCard navigation={navigation} />
          ) : (
            <>
              <View style={{ gap: 8 }}>
                <SharedSectionTitle>
                  {i18n.t('sharedContacts.transferPickOwner')}
                </SharedSectionTitle>
                <Section>
                  {sortedBuddies.map((buddy, index) => {
                    const isCollab = collaboratorInboxIds.has(buddy.inboxId)
                    return (
                      <SharedBuddyPickRow
                        key={buddy.inboxId}
                        buddy={buddy}
                        single
                        picked={buddy.inboxId === pickedInboxId}
                        sublabel={
                          isCollab
                            ? i18n.t('sharedContacts.alreadyCollaborating')
                            : undefined
                        }
                        last={index === sortedBuddies.length - 1}
                        testID={`transfer-contact-buddy-${buddy.inboxId}`}
                        onPress={() => setPickedInboxId(buddy.inboxId)}
                      />
                    )
                  })}
                </Section>
                {pickedBuddy ? (
                  <Text
                    style={{
                      color: theme.colors.textAlt,
                      fontSize: theme.fontSize('sm'),
                      paddingHorizontal: 5,
                      lineHeight: 19,
                    }}
                  >
                    {i18n.t('sharedContacts.transferHint', {
                      name: pickedBuddy.name,
                    })}
                  </Text>
                ) : null}
              </View>

              {pickedBuddy ? (
                <ActionButton
                  testID='transfer-contact-offer'
                  disabled={sending}
                  loading={sending}
                  submitShortcut={false}
                  onPress={() => void handleOffer()}
                >
                  {i18n.t('sharedContacts.offerOwnership', {
                    name: pickedBuddy.name,
                  })}
                </ActionButton>
              ) : null}
            </>
          )}
        </ContentColumn>
      </ScrollView>
    </View>
  )
}
