import { View } from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import { styles } from '@/features/onboarding/components/Onboarding.styles'
import OnboardingNav from '@/features/onboarding/components/OnboardingNav'
import Text from '@/components/ui/MyText'
import i18n from '@/lib/locales'
import Wrapper from '@/components/ui/layout/Wrapper'
import ActionButton from '@/components/ui/ActionButton'
import useTheme from '@/contexts/theme'
import DateTimePicker from '@/components/ui/DateTimePicker'
import { usePreferences } from '@/stores/preferences'
import { getStartDateLabels } from '@/constants/publisher'
import { useShallow } from 'zustand/react/shallow'

interface Props {
  goBack: () => void
  goNext: () => void
}

const ProfileSetupPioneerDate = ({ goBack, goNext }: Props) => {
  const theme = useTheme()
  const { role, tenureStartDate, set } = usePreferences(
    useShallow((s) => ({
      role: s.role,
      tenureStartDate: s.tenureStartDate,
      set: s.set,
    }))
  )
  const labels = getStartDateLabels(role)

  const handleContinue = () => {
    goNext()
  }

  return (
    <Wrapper
      style={{
        flex: 1,
        paddingHorizontal: 20,
        paddingTop: 60,
        paddingBottom: 60,
      }}
    >
      <OnboardingNav goBack={goBack} />
      <KeyboardAwareScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: 30,
          paddingBottom: 20,
        }}
        showsVerticalScrollIndicator={false}
        enableOnAndroid={true}
      >
        <View style={[styles.stepContentContainer, { marginRight: 0 }]}>
          <Text
            accessibilityRole='header'
            style={[styles.stepTitle, { fontFamily: theme.fonts.bold }]}
          >
            {i18n.t(labels.title)}
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: theme.colors.textAlt,
              marginBottom: 24,
              lineHeight: 20,
            }}
          >
            {i18n.t(labels.description)}
          </Text>
          <View style={{ gap: 6, alignItems: 'flex-start' }}>
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.text,
              }}
            >
              {i18n.t(labels.label)}
            </Text>
            <DateTimePicker
              value={tenureStartDate ? new Date(tenureStartDate) : new Date()}
              onChange={(_e, date) => {
                if (date) set({ tenureStartDate: date })
              }}
              iOSMode='date'
            />
          </View>
        </View>
      </KeyboardAwareScrollView>
      <ActionButton onPress={handleContinue}>{i18n.t('continue')}</ActionButton>
    </Wrapper>
  )
}

export default ProfileSetupPioneerDate
