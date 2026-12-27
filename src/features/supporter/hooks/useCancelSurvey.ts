import { useEffect, useState } from 'react'
import { getLocales } from 'expo-localization'
import type { Survey } from 'posthog-react-native'
import { applySurveyTranslation } from '@posthog/core/surveys'
import { surveyClient } from '@/lib/analytics'
import { handleLangFallback } from '@/lib/locales'
import { seenSurveys, surveyAvailable } from '@/lib/surveySdk'
import { usePreferences } from '@/stores/preferences'
import {
  LAPSE_SURVEY_ID,
  loadSupporterSurveys,
} from '@/features/supporter/lib/supporterSurvey'
import {
  finishSupporterSurvey,
  type SurveyInvite,
} from '@/features/supporter/stores/supporterSurveys'

export const CANCEL_SURVEY_SOURCE = 'manage_cancel'

export type CancelSurvey = {
  available: boolean
  sent: boolean
  opened: SurveyInvite | null
  open: () => void
  finish: (submitted: boolean) => void
}

const useCancelSurvey = (sheetOpen: boolean): CancelSurvey => {
  const { locale } = usePreferences()
  const [survey, setSurvey] = useState<Survey | null>(null)
  const [opened, setOpened] = useState<SurveyInvite | null>(null)
  const [sent, setSent] = useState(false)

  useEffect(() => {
    const client = surveyClient
    if (!sheetOpen || !client) return
    let cancelled = false
    setSent(false)
    void loadSupporterSurveys(client)
      .then((items) => {
        if (cancelled) return
        const flags = client.getFeatureFlags() ?? {}
        const seen = seenSurveys(client)
        setSurvey(
          items.find(
            (item) =>
              item.id === LAPSE_SURVEY_ID && surveyAvailable(item, flags, seen)
          ) ?? null
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [sheetOpen])

  const open = () => {
    const client = surveyClient
    if (!survey || !client || opened) return
    const language = handleLangFallback(
      locale ?? getLocales()[0].languageTag.toLowerCase()
    ).locale
    client.registerForSession({ survey_source: CANCEL_SURVEY_SOURCE })
    setOpened(applySurveyTranslation(survey, language))
  }

  const finish = (submitted: boolean) => {
    if (!opened) return
    surveyClient?.unregisterForSession('survey_source')
    finishSupporterSurvey(opened.survey, submitted)
    setOpened(null)
    setSurvey(null)
    if (submitted) setSent(true)
  }

  return {
    available: survey !== null,
    sent,
    opened,
    open,
    finish,
  }
}

export default useCancelSurvey
