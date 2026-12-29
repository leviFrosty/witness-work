import { analytics } from '@/lib/analytics'
import type {
  ConflictChoice,
  InvitationConflict,
} from '@/features/buddies/lib/invitationConflicts'
import type { ShareReply, ShareType } from '@/features/buddies/lib/schemas'

export type ShareAnswerSource =
  | 'notifications'
  | 'buddy_detail'
  | 'plan_details'
  | 'follow_up_details'
  | 'home'

export function trackShareAnswer(
  source: ShareAnswerSource,
  type: ShareType,
  answer: ShareReply,
  reconfirmation = false
) {
  analytics.capture('buddy_invitation_answered', {
    source,
    type,
    answer,
    reconfirmation,
  })
}

export type ConflictOutcome =
  | 'cancelled'
  | 'stale'
  | 'kept'
  | 'replaced'
  | 'failed'

export function trackConflictReview(
  source: ShareAnswerSource,
  conflicts: InvitationConflict[],
  choice: ConflictChoice,
  outcome: ConflictOutcome
) {
  analytics.capture('buddy_invite_overlap_resolved', {
    source,
    choice,
    outcome,
    includes_recurring: conflicts.some((c) => c.kind === 'recurring'),
    includes_shared: conflicts.some((c) => !c.replace && c.kind !== 'followUp'),
    includes_follow_up: conflicts.some((c) => c.kind === 'followUp'),
  })
}
