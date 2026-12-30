import { useCallback, useRef, useState } from 'react'
import InvitationConflictSheet from '@/features/buddies/components/InvitationConflictSheet'
import {
  answerShare,
  type ConflictReview,
} from '@/features/buddies/lib/answerShare'
import type { ConflictChoice } from '@/features/buddies/lib/invitationConflicts'
import { alertBuddiesError } from '@/features/buddies/lib/buddiesErrorAlert'
import type { ShareReply } from '@/features/buddies/lib/schemas'
import type { ShareAnswerSource } from '@/features/buddies/lib/shareAnswerAnalytics'
import i18n from '@/lib/locales'

type Review = ConflictReview & { resolve: (choice: ConflictChoice) => void }

export function useConflictReview() {
  const [review, setReview] = useState<Review>()
  const reviewConflicts = useCallback(
    (request: ConflictReview) =>
      new Promise<ConflictChoice>((resolve) =>
        setReview({ ...request, resolve })
      ).finally(() => setReview(undefined)),
    []
  )
  const conflictSheet = review ? (
    <InvitationConflictSheet review={review} onChoice={review.resolve} />
  ) : null
  return { reviewConflicts, conflictSheet }
}

export default function useAnswerShare(source: ShareAnswerSource) {
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const { reviewConflicts, conflictSheet } = useConflictReview()

  const answer = async (
    key: string,
    reply: ShareReply,
    onCommit?: () => void
  ) => {
    if (active.current) return
    active.current = true
    setBusy(true)
    try {
      await answerShare(source, key, reply, reviewConflicts, onCommit)
    } catch (error) {
      alertBuddiesError(i18n.t('buddies_errorTitle'), error)
    } finally {
      active.current = false
      setBusy(false)
    }
  }

  return { busy, answer, conflictSheet }
}
