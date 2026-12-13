import { View } from 'react-native'
import Button from '@/components/ui/Button'
import { inputLayout, RowSeparator } from '@/components/ui/inputs/InputLayout'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import type { SharedContactsBuddy } from '@/contexts/sharedContacts'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import SharedPickMark from '@/features/contacts/components/sharing/SharedPickMark'

export default function SharedBuddyPickRow({
  buddy,
  picked,
  single = false,
  covered = false,
  sublabel,
  last,
  testID,
  onPress,
}: {
  buddy: SharedContactsBuddy
  picked: boolean
  single?: boolean
  covered?: boolean
  sublabel?: string
  last: boolean
  testID?: string
  onPress: () => void
}) {
  const theme = useTheme()
  return (
    <View>
      <Button
        noTransform
        onPress={onPress}
        disabled={covered}
        accessibilityRole={single ? 'radio' : 'checkbox'}
        accessibilityState={{ checked: picked || covered, disabled: covered }}
        accessibilityLabel={[buddy.name, sublabel].filter(Boolean).join(', ')}
        testID={testID}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: inputLayout.labelGap,
          minHeight: inputLayout.rowMinHeight,
          paddingVertical: 10,
          paddingHorizontal: inputLayout.horizontalPadding,
          opacity: covered ? 0.55 : 1,
        }}
      >
        <SharedPersonAvatar
          name={buddy.name}
          avatar={buddy.avatar}
          emoji={buddy.emoji}
          color={buddy.color}
          size={36}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontFamily: theme.fonts.semiBold }}>{buddy.name}</Text>
          {sublabel ? (
            <Text
              style={{
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {sublabel}
            </Text>
          ) : null}
        </View>
        <SharedPickMark
          picked={picked || covered}
          single={single}
          dimmed={covered}
        />
      </Button>
      {!last && <RowSeparator />}
    </View>
  )
}
