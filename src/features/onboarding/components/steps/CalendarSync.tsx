import { useEffect, useEffectEvent, useState } from 'react'
import { useIsFocused } from '@react-navigation/native'
import { Platform, type TextStyle, View, type ViewStyle } from 'react-native'
import { openAppSettings } from '@/lib/openAppSettings'
import { styles } from '@/features/onboarding/components/Onboarding.styles'
import OnboardingNav from '@/features/onboarding/components/OnboardingNav'
import CalendarPreview from '@/features/onboarding/components/CalendarPreview'
import Text from '@/components/ui/MyText'
import InfoPopover from '@/components/ui/InfoPopover'
import Wrapper from '@/components/ui/layout/Wrapper'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import useTheme from '@/contexts/theme'
import {
  calendarAction,
  calendarErrorKey,
  disconnectCalendar,
  quickConnectCalendar,
} from '@/app/calendar/calendarSync'
import {
  type CalendarRecovery,
  calendarRecovery,
} from '@/app/calendar/calendarRecovery'
import { resumeWhenCalendarAllowed } from '@/app/calendar/resumeWhenCalendarAllowed'
import { useCalendarPublishing, useCalendarSync } from '@/stores/calendarSync'
import { analytics } from '@/lib/analytics'
import i18n, { type TranslationKey } from '@/lib/locales'

interface Props {
  goBack: () => void
  goNext: () => void
}

const CalendarSync = ({ goBack, goNext }: Props) => {
  const theme = useTheme()
  const isFocused = useIsFocused()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const answer = () => useCalendarSync.setState({ promptAnswered: true })

  const skip = async () => {
    answer()
    if (useCalendarSync.getState().enabled) {
      await calendarAction(() => disconnectCalendar(false, 'onboarding')).catch(
        () => undefined
      )
    }
    useCalendarSync.setState({ optedOut: true })
    useCalendarPublishing.setState({ error: null })
  }

  const connect = async (recovery?: CalendarRecovery) => {
    answer()
    setWorking(true)
    setError(null)
    try {
      const status = await calendarAction(quickConnectCalendar, { recovery })
      analytics.capture('onboarding_calendar_setup_result', { status })
      goNext()
    } catch (cause) {
      const errorKey = calendarErrorKey(cause)
      analytics.capture('onboarding_calendar_setup_result', {
        status: 'error',
        error_key: errorKey,
      })
      setError(errorKey)
    } finally {
      setWorking(false)
    }
  }

  const resume = useEffectEvent(() => void connect('open_settings'))
  useEffect(() => {
    if (!isFocused) return
    const subscription = resumeWhenCalendarAllowed(resume)
    return () => subscription.remove()
  }, [isFocused])
  const recovery = calendarRecovery(error)

  const pillStyle: ViewStyle = {
    flex: 1,
    borderRadius: 999,
    paddingVertical: 12,
    paddingHorizontal: 16,
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
  }
  const pillText: TextStyle = {
    fontSize: theme.fontSize('lg'),
    fontFamily: theme.fonts.bold,
    textAlign: 'center',
  }

  return (
    <Wrapper
      style={{
        flexGrow: 1,
        paddingHorizontal: 20,
        paddingTop: 60,
        paddingBottom: 100,
        justifyContent: 'space-between',
      }}
    >
      <OnboardingNav goBack={goBack} />
      <View>
        <View style={{ marginBottom: 24 }}>
          <CalendarPreview />
        </View>
        <Text
          accessibilityRole='header'
          style={[styles.stepTitle, { fontFamily: theme.fonts.bold }]}
        >
          {i18n.t('calendarOnboardingTitle')}
        </Text>
        <Text style={[styles.description, { color: theme.colors.textAlt }]}>
          {i18n.t('calendarOnboardingDescription')}
        </Text>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8 }}
        >
          <Text style={{ fontSize: 12, color: theme.colors.textAlt }}>
            {i18n.t('calendarOnboardingPrivate')}
          </Text>
          <InfoPopover
            title={i18n.t('calendarOnboardingPrivate')}
            description={i18n.t(
              Platform.select<TranslationKey>({
                android: 'calendarOnboardingPrivate_infoAndroid',
                default: 'calendarOnboardingPrivate_info',
              })
            )}
          />
        </View>
        {!!error && (
          <Text style={{ marginTop: 12, color: theme.colors.error }}>
            {i18n.t(error as TranslationKey)}
          </Text>
        )}
        {recovery === 'open_settings' && (
          <Button
            style={{ marginTop: 8, alignSelf: 'flex-start' }}
            onPress={() => {
              void openAppSettings()
            }}
          >
            <Text style={{ color: theme.colors.accent, fontWeight: '600' }}>
              {i18n.t(
                Platform.select<TranslationKey>({
                  android: 'calendarOpenSettingsAndroid',
                  default: 'calendarOpenSettings',
                })
              )}
            </Text>
          </Button>
        )}
      </View>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Button
          accessibilityRole='button'
          disabled={working}
          style={[
            pillStyle,
            { backgroundColor: theme.colors.accentTranslucent },
          ]}
          onPress={() =>
            connect(recovery === 'try_again' ? recovery : undefined)
          }
        >
          <Text style={[pillText, { color: theme.colors.text }]}>
            {i18n.t(
              recovery === 'try_again'
                ? 'calendarTryAgain'
                : 'calendarOnboardingConnect'
            )}
          </Text>
        </Button>
        <ActionButton
          disabled={working}
          submitShortcut={false}
          style={[
            pillStyle,
            {
              backgroundColor: working
                ? theme.colors.accentAlt
                : theme.colors.accent,
            },
          ]}
          onPress={() => {
            analytics.capture('onboarding_step_skipped', {
              step_id: 'calendarSync',
            })
            void skip()
            goNext()
          }}
        >
          <Text style={[pillText, { color: theme.colors.textInverse }]}>
            {i18n.t('notNow')}
          </Text>
        </ActionButton>
      </View>
    </Wrapper>
  )
}

export default CalendarSync
