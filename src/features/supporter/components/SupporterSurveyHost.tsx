import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import { useIsFocused } from '@react-navigation/native'
import { getLocales } from 'expo-localization'
import { useFeatureFlags, type Survey } from 'posthog-react-native'
import { applySurveyTranslation } from '@posthog/core/surveys'
import { surveyClient } from '@/lib/analytics'
import useCustomer from '@/hooks/useCustomer'
import useAccount from '@/hooks/useAccount'
import { handleLangFallback } from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import {
  loadSupporterSurveys,
  supporterSurveyId,
} from '@/features/supporter/lib/supporterSurvey'
import { seenSurveys, surveyAvailable } from '@/lib/surveySdk'
import {
  finishSupporterSurvey,
  useSupporterSurveys,
} from '@/features/supporter/stores/supporterSurveys'
import SupporterSurveyModal from '@/features/supporter/components/SupporterSurveyModal'

export default function SupporterSurveyHost() {
  const { accountId } = useAccount()
  if (!surveyClient) return null
  return <Host key={accountId} />
}

function Host() {
  const client = surveyClient!
  const { customer, ready, revalidate } = useCustomer()
  const focused = useIsFocused()
  const { locale } = usePreferences()
  const language = handleLangFallback(
    locale ?? getLocales()[0].languageTag.toLowerCase()
  ).locale
  const flags = useFeatureFlags(client)
  const [surveys, setSurveys] = useState<Survey[]>([])
  const seen = useSupporterSurveys((state) => state.seen)
  const opened = useSupporterSurveys((state) => state.opened)

  useEffect(() => {
    if (!focused || !ready) return
    let cancelled = false
    const refresh = () => {
      void revalidate()

      void loadSupporterSurveys(client)
        .then((items) => {
          if (!cancelled) {
            useSupporterSurveys.setState({ seen: seenSurveys(client) })
            setSurveys(items)
          }
        })
        .catch(() => {})
    }
    refresh()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh()
    })
    return () => {
      cancelled = true
      subscription.remove()
    }
  }, [client, focused, ready, revalidate])

  const id = supporterSurveyId(customer)
  const candidate = surveys.find(
    (survey) => survey.id === id && surveyAvailable(survey, flags ?? {}, seen)
  )
  const translated = candidate
    ? applySurveyTranslation(candidate, language)
    : null

  useEffect(() => {
    const { invite } = useSupporterSurveys.getState()
    if (
      invite?.survey.id === translated?.survey.id &&
      invite?.matchedKey === translated?.matchedKey
    )
      return
    useSupporterSurveys.setState({ invite: translated })
  })
  useEffect(
    () => () => useSupporterSurveys.setState({ invite: null, opened: null }),
    []
  )

  if (!opened || !focused) return null

  return (
    <SupporterSurveyModal
      invite={opened}
      client={client}
      onClose={(submitted) => finishSupporterSurvey(opened.survey, submitted)}
    />
  )
}
