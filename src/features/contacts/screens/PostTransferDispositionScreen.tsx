import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  Archive as ArchiveIcon,
  Check as CheckIcon,
  Trash2 as Trash2Icon,
  Users as UsersIcon,
} from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import { AvatarBadge } from '@/components/ui/Avatar'
import Button from '@/components/ui/Button'
import { inputLayout, RowSeparator } from '@/components/ui/inputs/InputLayout'
import Section from '@/components/ui/inputs/Section'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Header from '@/components/ui/layout/Header'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import confirmDestructive from '@/lib/confirmDestructive'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import type { RootStackParamList } from '@/types/rootStack'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import SharedPickMark from '@/features/contacts/components/sharing/SharedPickMark'
import { sharedContactOwnerName } from '@/features/contacts/lib/sharedContactLabels'

type Props = NativeStackScreenProps<
  RootStackParamList,
  'PostTransferDisposition'
>

type Choice = 'guest' | 'archive' | 'delete'

export default function PostTransferDispositionScreen({
  route,
  navigation,
}: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { contactId } = route.params
  const contact = useContacts((s) => s.contacts.find((c) => c.id === contactId))
  const { buddies, resolveTransferDisposition } = useSharedContacts()
  const [choice, setChoice] = useState<Choice>('guest')
  const [saving, setSaving] = useState(false)

  if (!contact) return null

  const ownerMember = contact.shared?.members.find((m) => m.role === 'owner')
  const ownerBuddy = ownerMember?.inboxId
    ? buddies.find((b) => b.inboxId === ownerMember.inboxId)
    : undefined
  const newOwnerName =
    contact.shared?.newOwnerName ?? sharedContactOwnerName(contact)

  const options: {
    key: Choice
    icon: AppIcon
    title: string
    subtitle: string
    testID: string
  }[] = [
    {
      key: 'guest',
      icon: UsersIcon,
      title: i18n.t('sharedContacts.dispositionKeepTitle'),
      subtitle: i18n.t('sharedContacts.dispositionKeepSub', {
        owner: newOwnerName,
      }),
      testID: 'disposition-choice-guest',
    },
    {
      key: 'archive',
      icon: ArchiveIcon,
      title: i18n.t('sharedContacts.dispositionArchiveTitle'),
      subtitle: i18n.t('sharedContacts.dispositionArchiveSub'),
      testID: 'disposition-choice-archive',
    },
    {
      key: 'delete',
      icon: Trash2Icon,
      title: i18n.t('sharedContacts.dispositionDeleteTitle'),
      subtitle: i18n.t('sharedContacts.dispositionDeleteSub', {
        name: contact.name,
      }),
      testID: 'disposition-choice-delete',
    },
  ]

  const ctaLabel =
    choice === 'guest'
      ? i18n.t('sharedContacts.dispositionKeepTitle')
      : choice === 'archive'
        ? i18n.t('sharedContacts.dispositionArchiveTitle')
        : i18n.t('sharedContacts.dispositionDeleteTitle')

  const executeChoice = async () => {
    setSaving(true)
    let ok = false
    try {
      ok = await resolveTransferDisposition(contactId, choice)
    } finally {
      setSaving(false)
    }
    if (!ok) return
    if (choice === 'guest') {
      navigation.goBack()
    } else {
      navigation.popToTop()
    }
  }

  const handleConfirm = () => {
    if (choice === 'delete') {
      confirmDestructive({
        title: i18n.t('sharedContacts.dispositionDeleteTitle'),
        description: i18n.t('sharedContacts.dispositionDeleteSub', {
          name: contact.name,
        }),
        onConfirm: () => void executeChoice(),
      })
      return
    }
    void executeChoice()
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Header
        noInsets
        buttonType='back'
        title={i18n.t('sharedContacts.dispositionTitle')}
      />
      <ScrollView>
        <ContentColumn
          style={{
            padding: inputLayout.horizontalPadding,
            paddingBottom: insets.bottom + 32,
            gap: 20,
          }}
        >
          <View style={{ alignItems: 'center', gap: 10, paddingTop: 8 }}>
            <SharedPersonAvatar
              name={newOwnerName}
              avatar={ownerBuddy?.avatar ?? ownerMember?.avatar}
              emoji={ownerBuddy?.emoji}
              color={ownerBuddy?.color ?? ownerMember?.color}
              size={68}
            >
              <AvatarBadge
                color={theme.colors.accent}
                icon={CheckIcon}
                ringColor={theme.colors.background}
              />
            </SharedPersonAvatar>
            <Text
              accessibilityRole='header'
              style={{
                fontSize: theme.fontSize('xl'),
                fontFamily: theme.fonts.bold,
                textAlign: 'center',
              }}
            >
              {i18n.t('sharedContacts.dispositionHeadline', {
                owner: newOwnerName,
                name: contact.name,
              })}
            </Text>
          </View>

          <Section>
            {options.map((opt, index) => {
              const selected = choice === opt.key
              return (
                <View key={opt.key}>
                  <Button
                    noTransform
                    testID={opt.testID}
                    accessibilityRole='radio'
                    accessibilityState={{ checked: selected }}
                    onPress={() => setChoice(opt.key)}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: inputLayout.labelGap,
                      minHeight: inputLayout.rowMinHeight + 8,
                      paddingVertical: 12,
                      paddingHorizontal: inputLayout.horizontalPadding,
                    }}
                  >
                    <LucideIcon
                      icon={opt.icon}
                      size={20}
                      color={
                        selected ? theme.colors.text : theme.colors.textAlt
                      }
                    />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        style={{
                          fontFamily: theme.fonts.semiBold,
                          fontSize: theme.fontSize('md'),
                          color: theme.colors.text,
                        }}
                      >
                        {opt.title}
                      </Text>
                      <Text
                        style={{
                          fontSize: theme.fontSize('sm'),
                          color: theme.colors.textAlt,
                          lineHeight: 18,
                        }}
                      >
                        {opt.subtitle}
                      </Text>
                    </View>
                    <SharedPickMark single picked={selected} />
                  </Button>
                  {index < options.length - 1 ? <RowSeparator hasIcon /> : null}
                </View>
              )
            })}
          </Section>

          <ActionButton
            testID='disposition-confirm'
            loading={saving}
            disabled={saving}
            destructive={choice === 'delete'}
            submitShortcut={false}
            onPress={handleConfirm}
          >
            {ctaLabel}
          </ActionButton>
        </ContentColumn>
      </ScrollView>
    </View>
  )
}
