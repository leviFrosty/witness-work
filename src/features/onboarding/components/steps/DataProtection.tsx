import { useEffect, useState } from 'react'
import { Platform, View } from 'react-native'
import Switch from '@/components/ui/Switch'
import { getLocales } from 'expo-localization'
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import { styles } from '@/features/onboarding/components/Onboarding.styles'
import OnboardingNav from '@/features/onboarding/components/OnboardingNav'
import Text from '@/components/ui/MyText'
import Card from '@/components/ui/Card'
import Divider from '@/components/ui/Divider'
import Button from '@/components/ui/Button'
import InfoPopover from '@/components/ui/InfoPopover'
import Wrapper from '@/components/ui/layout/Wrapper'
import ActionButton from '@/components/ui/ActionButton'
import links from '@/constants/links'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { openURL } from '@/lib/links'
import { segmentBoldMarkup } from '@/lib/projectedTotalCopy'
import {
  isDataProtectionLanguage,
  isDataProtectionRegion,
} from '@/lib/dataProtection'
import { replayCountry } from '@/lib/sessionReplay/replayCountry'
import confirmDataProtectionOn from '@/lib/confirmDataProtectionOn'
import { usePreferences } from '@/stores/preferences'
import { useShallow } from 'zustand/react/shallow'

interface Props {
  goBack: () => void
  goNext: () => void
}

const detectedDataProtectionRegion = (): boolean => {
  const firstLocale = getLocales()[0]
  const localeRegion = firstLocale?.regionCode
  if (localeRegion) return isDataProtectionRegion(localeRegion)
  if (Platform.OS === 'web') {
    const country = replayCountry()
    if (country) return isDataProtectionRegion(country)
    return isDataProtectionLanguage(firstLocale?.languageCode)
  }
  return false
}

const DataProtection = ({ goBack, goNext }: Props) => {
  const theme = useTheme()
  const [ageConfirmed, setAgeConfirmed] = useState(false)
  const {
    dataProtectionMode,
    dataProtectionModeSetByUser,
    analyticsEnabled,
    crashReportsEnabled,
    chooseDataProtectionMode,
    set,
  } = usePreferences(
    useShallow((s) => ({
      dataProtectionMode: s.dataProtectionMode,
      dataProtectionModeSetByUser: s.dataProtectionModeSetByUser,
      analyticsEnabled: s.analyticsEnabled,
      crashReportsEnabled: s.crashReportsEnabled,
      chooseDataProtectionMode: s.chooseDataProtectionMode,
      set: s.set,
    }))
  )

  useEffect(() => {
    if (dataProtectionModeSetByUser) return
    const inRegion = detectedDataProtectionRegion()
    set({
      dataProtectionMode: inRegion,
      analyticsEnabled: !inRegion,
      crashReportsEnabled: !inRegion,
    })
  }, [dataProtectionModeSetByUser, set])

  const handleToggle = (value: boolean) => {
    const apply = () => {
      chooseDataProtectionMode(value)
      set({
        analyticsEnabled: !value,
        crashReportsEnabled: !value,
      })
    }
    if (value) confirmDataProtectionOn(apply)
    else apply()
  }

  const handleContinue = () => {
    if (!dataProtectionModeSetByUser) {
      chooseDataProtectionMode(dataProtectionMode)
    }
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
        style={{ flex: 1, marginBottom: 10 }}
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: 18,
          paddingBottom: 12,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View
          style={[styles.stepContentContainer, { marginRight: 0, gap: 12 }]}
        >
          <View>
            <Text
              accessibilityRole='header'
              style={[styles.stepTitle, { fontFamily: theme.fonts.bold }]}
            >
              {i18n.t('dataProtectionOnboardingTitle')}
            </Text>
            <Text
              style={{
                fontSize: 14,
                color: theme.colors.textAlt,
                marginBottom: 8,
                lineHeight: 20,
              }}
            >
              {segmentBoldMarkup(i18n.t('dataProtectionDesc')).map(
                (segment, index) => (
                  <Text
                    key={index}
                    style={
                      segment.bold
                        ? {
                            fontFamily: theme.fonts.semiBold,
                            color: theme.colors.text,
                          }
                        : undefined
                    }
                  >
                    {segment.text}
                  </Text>
                )
              )}
            </Text>
          </View>
          <Card
            flexDirection='row'
            style={{
              alignItems: 'center',
              justifyContent: 'space-between',
              paddingVertical: 12,
              paddingHorizontal: 16,
              gap: 0,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                flexShrink: 1,
              }}
            >
              <Text
                style={{
                  fontSize: 16,
                  fontFamily: theme.fonts.semiBold,
                  color: theme.colors.text,
                  flexShrink: 1,
                }}
              >
                {i18n.t('dataProtectionSwitchLabel')}
              </Text>
              <InfoPopover
                title={i18n.t('dataProtectionInfoTitle')}
                description={i18n.t('dataProtectionInfoDesc')}
              />
            </View>
            <View>
              <Switch
                accessibilityLabel={i18n.t('dataProtectionSwitchLabel')}
                value={dataProtectionMode}
                onValueChange={handleToggle}
                testID='onboarding-data-protection-switch'
              />
            </View>
          </Card>

          {dataProtectionMode && (
            <Card
              style={{
                paddingVertical: 18,
                paddingHorizontal: 18,
                gap: 12,
              }}
              testID='onboarding-analytics-disclosure'
            >
              <View style={{ gap: 4 }}>
                <Text
                  style={{
                    fontSize: 15,
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.text,
                  }}
                >
                  {i18n.t('dataProtectionAnalyticsTitle')}
                </Text>
                <Text
                  style={{
                    fontSize: 13,
                    color: theme.colors.textAlt,
                    lineHeight: 19,
                  }}
                >
                  {i18n.t('dataProtectionAnalyticsDisclosure')}
                </Text>
              </View>

              <Divider />

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    flex: 1,
                    gap: 4,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 15,
                      color: theme.colors.text,
                      flexShrink: 1,
                    }}
                  >
                    {i18n.t('anonymousAnalytics')}
                  </Text>
                  <InfoPopover
                    title={i18n.t('anonymousAnalytics')}
                    description={i18n.t('anonymousAnalyticsDesc')}
                    inline
                  />
                </View>
                <Switch
                  accessibilityLabel={i18n.t('anonymousAnalytics')}
                  value={analyticsEnabled}
                  onValueChange={(value) => set({ analyticsEnabled: value })}
                  testID='onboarding-analytics-switch'
                />
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    flex: 1,
                    gap: 4,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 15,
                      color: theme.colors.text,
                      flexShrink: 1,
                    }}
                  >
                    {i18n.t('crashReports')}
                  </Text>
                  <InfoPopover
                    title={i18n.t('crashReports')}
                    description={i18n.t('crashReportsDesc')}
                    inline
                  />
                </View>
                <Switch
                  accessibilityLabel={i18n.t('crashReports')}
                  value={crashReportsEnabled}
                  onValueChange={(value) => set({ crashReportsEnabled: value })}
                  testID='onboarding-crash-reports-switch'
                />
              </View>

              <Divider />

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <Text
                  style={{
                    fontSize: 13,
                    color: theme.colors.text,
                    lineHeight: 19,
                    flex: 1,
                  }}
                >
                  {i18n.t('dataProtectionAgeConfirmLabel')}
                </Text>
                <Switch
                  accessibilityLabel={i18n.t('dataProtectionAgeConfirmLabel')}
                  value={ageConfirmed}
                  onValueChange={setAgeConfirmed}
                  testID='onboarding-age-confirm-switch'
                />
              </View>

              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  columnGap: 20,
                  rowGap: 6,
                  paddingBottom: 2,
                }}
              >
                <Button onPress={() => void openURL(links.privacyPolicy)}>
                  <Text
                    style={{
                      fontSize: 13,
                      color: theme.colors.accent,
                      fontFamily: theme.fonts.semiBold,
                    }}
                  >
                    {i18n.t('privacyPolicy')}
                  </Text>
                </Button>
                <Button onPress={() => void openURL(links.termsOfUse)}>
                  <Text
                    style={{
                      fontSize: 13,
                      color: theme.colors.accent,
                      fontFamily: theme.fonts.semiBold,
                    }}
                  >
                    {i18n.t('termsOfUse')}
                  </Text>
                </Button>
              </View>
            </Card>
          )}
        </View>
      </KeyboardAwareScrollView>
      <ActionButton
        onPress={handleContinue}
        disabled={dataProtectionMode && !ageConfirmed}
      >
        {i18n.t('continue')}
      </ActionButton>
    </Wrapper>
  )
}

export default DataProtection
