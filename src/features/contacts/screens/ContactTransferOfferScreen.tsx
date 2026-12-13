import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MapPin as MapPinIcon } from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Avatar from '@/components/ui/Avatar'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Header from '@/components/ui/layout/Header'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import i18n, { type TranslationKey } from '@/lib/locales'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { RootStackParamList } from '@/types/rootStack'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import { formatSharedNames } from '@/features/contacts/lib/sharedContactLabels'

type Props = NativeStackScreenProps<RootStackParamList, 'ContactTransferOffer'>

export default function ContactTransferOfferScreen({
  route,
  navigation,
}: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { spaceId, fromInboxId } = route.params
  const transfers = useSharedContactsStore((s) => s.incomingTransfers)
  const { buddies, acceptTransfer, declineTransfer } = useSharedContacts()
  const [accepting, setAccepting] = useState(false)
  const [declining, setDeclining] = useState(false)

  const matching = Object.values(transfers).filter(
    (t) => t.spaceId === spaceId && t.fromInboxId === fromInboxId
  )
  const transfer =
    matching.find((t) => t.status === 'pending') ?? matching[0] ?? null

  if (!transfer) return null

  const senderBuddy = buddies.find((b) => b.inboxId === transfer.fromInboxId)
  const busy = accepting || declining

  const handleAccept = async () => {
    setAccepting(true)
    let contactId: string | null = null
    try {
      contactId = await acceptTransfer(transfer.key)
    } finally {
      setAccepting(false)
    }
    if (!contactId) return
    navigation.replace('Contact Details', { id: contactId })
  }

  const handleDecline = async () => {
    setDeclining(true)
    let ok = false
    try {
      ok = await declineTransfer(transfer.key)
    } finally {
      setDeclining(false)
    }
    if (!ok) return
    navigation.goBack()
  }

  const guestsText = formatSharedNames(transfer.guestNames)
  const metaParts: string[] = []
  if (transfer.visitCount > 0) {
    metaParts.push(
      i18n.t('sharedContacts.notifVisitsCount' as TranslationKey, {
        count: transfer.visitCount,
      })
    )
  }
  if (transfer.hasUpcomingFollowUp) {
    metaParts.push(i18n.t('sharedContacts.notifFollowUpCount'))
  }
  if (transfer.guestNames.length > 0) {
    metaParts.push(i18n.t('sharedContacts.sharedPill', { names: guestsText }))
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Header
        noInsets
        buttonType='back'
        title={i18n.t('sharedContacts.transferOfferHeading')}
      />
      <ScrollView>
        <ContentColumn
          style={{
            padding: inputLayout.horizontalPadding,
            paddingBottom: insets.bottom + 32,
            gap: 20,
          }}
        >
          <Card
            testID='transfer-offer-preview-card'
            style={{
              backgroundColor: theme.colors.card,
              borderRadius: inputLayout.sectionRadius,
              padding: 20,
              gap: 14,
            }}
          >
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}
            >
              <Avatar
                avatar={{ type: 'none', value: '' }}
                name={transfer.contactName}
                size={48}
              />
              <View style={{ flex: 1, gap: 4 }}>
                <Text
                  accessibilityRole='header'
                  style={{
                    fontSize: theme.fontSize('xl'),
                    fontFamily: theme.fonts.bold,
                  }}
                >
                  {transfer.contactName}
                </Text>
                <View
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
                >
                  <SharedPersonAvatar
                    name={transfer.fromName}
                    avatar={senderBuddy?.avatar}
                    emoji={senderBuddy?.emoji}
                    color={senderBuddy?.color}
                    size={18}
                  />
                  <Text
                    numberOfLines={2}
                    style={{
                      flex: 1,
                      fontSize: theme.fontSize('sm'),
                      color: theme.colors.textAlt,
                    }}
                  >
                    {i18n.t('sharedContacts.transferOfferHeadline', {
                      from: transfer.fromName,
                    })}
                  </Text>
                </View>
              </View>
            </View>

            {transfer.addressSummary ? (
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              >
                <LucideIcon
                  icon={MapPinIcon}
                  size={14}
                  color={theme.colors.textAlt}
                />
                <Text
                  numberOfLines={2}
                  style={{
                    flex: 1,
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.textAlt,
                  }}
                >
                  {transfer.addressSummary}
                </Text>
              </View>
            ) : null}

            {metaParts.length > 0 ? (
              <Text
                style={{
                  fontSize: theme.fontSize('sm'),
                  color: theme.colors.textAlt,
                }}
              >
                {metaParts.join(' · ')}
              </Text>
            ) : null}
          </Card>

          <Text
            style={{
              fontSize: theme.fontSize('sm') + 1,
              color: theme.colors.textAlt,
              lineHeight: 20,
              paddingHorizontal: 4,
            }}
          >
            {transfer.guestNames.length > 0
              ? i18n.t('sharedContacts.transferOfferExplainWithGuests', {
                  name: transfer.contactName,
                  guests: guestsText,
                })
              : i18n.t('sharedContacts.transferOfferExplain', {
                  name: transfer.contactName,
                })}
          </Text>

          <View style={{ gap: 10, paddingTop: 4 }}>
            <ActionButton
              testID='transfer-offer-accept'
              disabled={busy}
              loading={accepting}
              submitShortcut={false}
              onPress={() => void handleAccept()}
            >
              {i18n.t('sharedContacts.acceptOwnership')}
            </ActionButton>
            <Button
              testID='transfer-offer-decline'
              variant='outline'
              disabled={busy}
              loading={declining}
              onPress={() => void handleDecline()}
              style={{
                minHeight: MIN_TOUCH_TARGET,
                borderRadius: 999,
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: 24,
                backgroundColor: theme.colors.card,
              }}
            >
              <Text
                style={{
                  fontSize: theme.fontSize('md'),
                  fontFamily: theme.fonts.semiBold,
                  color: theme.colors.text,
                }}
              >
                {i18n.t('sharedContacts.decline')}
              </Text>
            </Button>
          </View>
        </ContentColumn>
      </ScrollView>
    </View>
  )
}
