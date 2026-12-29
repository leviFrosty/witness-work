import { View } from 'react-native'
import {
  CalendarDays,
  LockKeyhole,
  UserRound,
  UserRoundPlus,
} from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { AddBuddyMenu } from '@/features/buddies/components/AddBuddySheet'

export default function BuddiesEmpty({
  onAdd,
  inviting,
}: {
  onAdd: (menu: AddBuddyMenu) => void
  inviting: boolean
}) {
  const theme = useTheme()
  return (
    <View
      style={{
        alignItems: 'center',
        alignSelf: 'center',
        maxWidth: 420,
        width: '100%',
        paddingHorizontal: 16,
        paddingVertical: 56,
        gap: 12,
      }}
    >
      <View
        accessible={false}
        style={{ alignItems: 'center', marginBottom: 14 }}
      >
        <View
          style={{
            backgroundColor: theme.colors.accentTranslucent,
            borderRadius: 32,
            padding: 20,
          }}
        >
          <LucideIcon
            icon={CalendarDays}
            size={74}
            color={theme.colors.accent}
          />
        </View>
        <View style={{ flexDirection: 'row', marginTop: -32 }}>
          {[theme.colors.info, theme.colors.accent].map((color, index) => (
            <View
              key={color}
              style={{
                backgroundColor: color,
                width: 54,
                height: 54,
                borderRadius: 27,
                borderWidth: 4,
                borderColor: theme.colors.background,
                alignItems: 'center',
                justifyContent: 'center',
                marginStart: index ? -8 : 0,
              }}
            >
              <LucideIcon
                icon={UserRound}
                size={26}
                color={theme.colors.background}
              />
            </View>
          ))}
        </View>
      </View>
      <Text
        accessibilityRole='header'
        style={{
          fontFamily: theme.fonts.bold,
          fontSize: theme.fontSize('2xl'),
          textAlign: 'center',
        }}
      >
        {i18n.t('buddies_emptyTitle')}
      </Text>
      <Text
        style={{
          color: theme.colors.textAlt,
          textAlign: 'center',
          lineHeight: theme.fontSize('md') * 1.5,
          maxWidth: 320,
        }}
      >
        {i18n.t('buddies_emptyBody')}
      </Text>
      <ActionButton
        onPress={() => onAdd('add')}
        loading={inviting}
        disabled={inviting}
        accessibilityLabel={i18n.t('buddies_add')}
        style={{ alignSelf: 'stretch', marginTop: 16, gap: 10 }}
      >
        <LucideIcon
          icon={UserRoundPlus}
          size={21}
          color={theme.colors.textInverse}
        />
        <Text
          style={{
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize('lg'),
            color: theme.colors.textInverse,
            flexShrink: 1,
          }}
        >
          {i18n.t('buddies_add')}
        </Text>
      </ActionButton>
      <Button
        accessibilityRole='button'
        onPress={() => onAdd('receive')}
        style={{ minHeight: 44, justifyContent: 'center' }}
      >
        <Text
          style={{
            color: theme.colors.accent,
            fontFamily: theme.fonts.semiBold,
          }}
        >
          {i18n.t('buddies_receive')}
        </Text>
      </Button>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
          marginTop: 16,
        }}
      >
        <LucideIcon icon={LockKeyhole} size={14} color={theme.colors.textAlt} />
        <Text
          style={{
            flexShrink: 1,
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
          }}
        >
          {i18n.t('buddies_mutualPrivacy')}
        </Text>
      </View>
    </View>
  )
}
