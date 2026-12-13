import { Lock as LockIcon, Plus as PlusIcon } from 'lucide-react-native'
import { View } from 'react-native'
import { ActionChip, CHIP_HEIGHT } from '@/components/ui/ActionChip'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { formatNoteAccessWho } from '@/hooks/useContactNotes'
import i18n from '@/lib/locales'

const TARGET_OUTSET = (CHIP_HEIGHT - MIN_TOUCH_TARGET) / 2

export default function AddNoteChip({
  canAddShared,
  hasSharedSpace = false,
  sharedAccessNames,
  onAddShared,
  onAddPrivate,
  testID = 'notes-add-button',
  surface,
}: {
  canAddShared: boolean
  hasSharedSpace?: boolean
  sharedAccessNames: string[]
  onAddShared: () => void
  onAddPrivate: () => void
  testID?: string
  surface?: string
}) {
  const theme = useTheme()
  const addLabel = i18n.t('sharedContacts.addNoteAction')

  if (!canAddShared) {
    return (
      <ActionChip
        testID={testID}
        icon={hasSharedSpace ? LockIcon : PlusIcon}
        label={
          hasSharedSpace ? i18n.t('sharedContacts.addPrivateShort') : addLabel
        }
        surface={surface}
        onPress={onAddPrivate}
      />
    )
  }

  const who = formatNoteAccessWho(sharedAccessNames)
  const sharedTitle = who
    ? i18n.t('sharedContacts.addSharedNoteWithNames', { who })
    : i18n.t('sharedContacts.addSharedNoteOption')

  return (
    <PullDownMenu
      testID={testID}
      accessibilityLabel={addLabel}
      style={{
        minHeight: MIN_TOUCH_TARGET,
        marginVertical: TARGET_OUTSET,
        justifyContent: 'center',
      }}
      actions={[
        [
          {
            id: 'add_shared_note',
            title: sharedTitle,
            systemImage: 'person.2',
            onPress: onAddShared,
          },
          {
            id: 'add_private_note',
            title: i18n.t('sharedContacts.addPrivateNoteOption'),
            systemImage: 'lock',
            onPress: onAddPrivate,
          },
        ],
      ]}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          minHeight: CHIP_HEIGHT,
          paddingHorizontal: 12,
          borderRadius: CHIP_HEIGHT / 2,
          backgroundColor: surface ?? theme.colors.backgroundLighter,
        }}
      >
        <LucideIcon icon={PlusIcon} size={15} color={theme.colors.text} />
        <Text
          style={{
            fontSize: theme.fontSize('sm'),
            fontFamily: theme.fonts.semiBold,
          }}
        >
          {addLabel}
        </Text>
      </View>
    </PullDownMenu>
  )
}
