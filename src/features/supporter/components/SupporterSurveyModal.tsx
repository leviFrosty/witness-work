import { useEffect, useRef } from 'react'
import {
  PostHogPersistedProperty,
  PostHogProvider,
  SurveyModal,
  type PostHog,
} from 'posthog-react-native'
import useTheme from '@/contexts/theme'
import { surveyClient } from '@/lib/analytics'
import { surveyAppearance, surveyEventProperties } from '@/lib/surveySdk'
import type { SurveyInvite } from '@/features/supporter/stores/supporterSurveys'

interface Props {
  invite: SurveyInvite | null
  client?: PostHog | null
  onClose: (submitted: boolean) => void
}

export default function SupporterSurveyModal({
  invite,
  client = surveyClient,
  onClose,
}: Props) {
  const theme = useTheme()
  const shownForRef = useRef<SurveyInvite | null>(null)

  useEffect(() => {
    if (!invite) {
      shownForRef.current = null
    }
  }, [invite])

  if (!invite || !client) return null

  const handleShow = () => {
    if (shownForRef.current === invite) return
    shownForRef.current = invite
    client.capture('survey shown', surveyEventProperties(invite.survey))
    client.setPersistedProperty(
      PostHogPersistedProperty.SurveyLastSeenDate,
      new Date().toISOString()
    )
  }

  const handleClose = (submitted: boolean) => {
    shownForRef.current = null
    onClose(submitted)
  }

  return (
    <PostHogProvider client={client} autocapture={false} style={{ flex: 0 }}>
      <SurveyModal
        survey={invite.survey}
        surveyLanguage={invite.matchedKey}
        appearance={{
          ...surveyAppearance(theme.colors),
          ...invite.survey.appearance,
        }}
        onShow={handleShow}
        onClose={handleClose}
      />
    </PostHogProvider>
  )
}
