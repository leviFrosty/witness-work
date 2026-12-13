import { Lock as LockIcon, Users as UsersIcon } from 'lucide-react-native'
import { StyleSheet, View } from 'react-native'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { formatNoteAccessWho } from '@/hooks/useContactNotes'
import i18n from '@/lib/locales'
import type { NoteVisibility } from '@/types/visit'

export default function NoteVisibilityBadge({
  visibility,
  accessNames,
  testID,
}: {
  visibility: NoteVisibility
  accessNames: string[]
  testID?: string
}) {
  const theme = useTheme()

  if (visibility === 'private') {
    return (
      <View
        testID={testID}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 4,
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor: theme.colors.backgroundLighter,
        }}
      >
        <LucideIcon icon={LockIcon} size={11} color={theme.colors.textAlt} />
        <Text
          numberOfLines={1}
          style={{
            fontSize: theme.fontSize('xs'),
            fontFamily: theme.fonts.medium,
            color: theme.colors.textAlt,
          }}
        >
          {i18n.t('sharedContacts.noteAccessPrivate')}
        </Text>
      </View>
    )
  }

  const who = formatNoteAccessWho(accessNames)
  const visibleLabel = who || i18n.t('sharedContacts.noteAccessShared')
  const a11yLabel = who
    ? i18n.t('sharedContacts.noteAccessSharedWith', { who })
    : i18n.t('sharedContacts.noteAccessShared')

  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={a11yLabel}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: theme.colors.backgroundLighter,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border,
        maxWidth: 132,
      }}
    >
      <LucideIcon icon={UsersIcon} size={11} color={theme.colors.text} />
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          fontSize: theme.fontSize('xs'),
          fontFamily: theme.fonts.medium,
          color: theme.colors.text,
        }}
      >
        {visibleLabel}
      </Text>
    </View>
  )
}
