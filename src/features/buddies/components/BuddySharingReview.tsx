import { View } from 'react-native'
import Text from '@/components/ui/MyText'
import TextInput from '@/components/ui/TextInput'
import useTheme from '@/contexts/theme'
import BuddiesSharingSection from '@/features/buddies/components/BuddiesSharingSection'
import BuddiesPlansSharingSection from '@/features/buddies/components/BuddiesPlansSharingSection'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import i18n from '@/lib/locales'
import { useProfile } from '@/stores/profile'

export default function BuddySharingReview() {
  const theme = useTheme()
  const name = useProfile((state) => state.name)
  const setProfile = useProfile((state) => state.set)
  const firstTime = useBuddies((state) => !state.onboardingComplete)
  return (
    <View style={{ gap: 18 }}>
      <View style={{ gap: 8 }}>
        <Text style={{ fontFamily: theme.fonts.semiBold }}>
          {i18n.t('buddies_profileName')}
        </Text>
        <TextInput
          accessibilityLabel={i18n.t('buddies_profileName')}
          placeholder={i18n.t('firstNamePlaceholder')}
          autoCapitalize='words'
          autoCorrect={false}
          maxLength={40}
          textAlign='start'
          returnKeyType='done'
          value={name}
          onChangeText={(value) => setProfile({ name: value })}
        />
      </View>
      {firstTime && (
        <>
          <BuddiesSharingSection withoutProfile />
          <BuddiesPlansSharingSection review />
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: theme.fontSize('sm'),
            }}
          >
            {i18n.t('buddies_reviewPrivacy')}
          </Text>
        </>
      )}
    </View>
  )
}
