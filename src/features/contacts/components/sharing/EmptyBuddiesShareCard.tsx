import { View } from 'react-native'
import {
  QrCode as QrCodeIcon,
  UsersRound as UsersRoundIcon,
} from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { RootStackNavigation } from '@/types/rootStack'

export default function EmptyBuddiesShareCard({
  navigation,
}: {
  navigation: Pick<RootStackNavigation, 'navigate'>
}) {
  const theme = useTheme()
  const { buddiesOnboarded, inviteBuddyLink } = useSharedContacts()

  return (
    <Card
      testID='empty-buddies-share-card'
      style={{
        backgroundColor: theme.colors.backgroundLighter,
        padding: 20,
        gap: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            backgroundColor: theme.colors.background,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <LucideIcon
            icon={UsersRoundIcon}
            size={20}
            color={theme.colors.text}
          />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('md'),
            }}
          >
            {buddiesOnboarded
              ? i18n.t('sharedContacts.emptyBuddiesTitle')
              : i18n.t('sharedContacts.emptyBuddiesSetupTitle')}
          </Text>
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: theme.fontSize('sm'),
              lineHeight: 19,
            }}
          >
            {i18n.t('sharedContacts.emptyBuddiesBody')}
          </Text>
        </View>
      </View>

      {buddiesOnboarded ? (
        <View style={{ gap: 10 }}>
          <ActionButton
            testID='empty-buddies-invite'
            submitShortcut={false}
            onPress={() => void inviteBuddyLink()}
          >
            {i18n.t('buddies_invite')}
          </ActionButton>
          <Button
            testID='empty-buddies-code'
            variant='outline'
            onPress={() => navigation.navigate('Buddy Code', { mode: 'code' })}
            style={{
              minHeight: MIN_TOUCH_TARGET,
              borderRadius: 999,
              paddingHorizontal: 16,
              paddingVertical: 10,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              backgroundColor: theme.colors.background,
            }}
          >
            <LucideIcon icon={QrCodeIcon} size={16} color={theme.colors.text} />
            <Text style={{ fontFamily: theme.fonts.semiBold }}>
              {i18n.t('sharedContacts.emptyBuddiesCode')}
            </Text>
          </Button>
        </View>
      ) : (
        <ActionButton
          testID='empty-buddies-setup'
          submitShortcut={false}
          onPress={() => navigation.navigate('Buddies')}
        >
          {i18n.t('sharedContacts.emptyBuddiesSetup')}
        </ActionButton>
      )}
    </Card>
  )
}
