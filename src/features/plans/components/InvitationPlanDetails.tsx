import moment from 'moment'
import type { IncomingShare } from '@/features/buddies/lib/state'
import { sharedNoteFields } from '@/features/buddies/lib/sharedNotes'
import InvitationAnswerSection, {
  type ShareAnswering,
} from '@/features/buddies/components/InvitationAnswerSection'
import PlanDetailsLayout from '@/features/plans/components/PlanDetailsLayout'
import InvitationPreview from '@/features/buddies/components/InvitationPreview'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import PlanDetailsSummary, {
  PlanDetailsNote,
} from '@/features/plans/components/PlanDetailsSummary'

const NOT_ANSWERING: ShareAnswering = { busy: false, answer: () => {} }

export default function InvitationPlanDetails({
  share,
  answering,
}: {
  share: IncomingShare
  answering?: ShareAnswering
}) {
  const { details } = share
  const hasOrganizer = useBuddies((state) =>
    state.buddies.some((b) => b.inboxId === share.from)
  )
  if (answering && share.status === 'pending' && hasOrganizer) {
    return (
      <PlanDetailsLayout>
        <InvitationAnswerSection
          from={share.from}
          share={share}
          status={share.status}
          answering={answering}
          preview={<InvitationPreview share={share} />}
        />
        <PlanDetailsNote note={sharedNoteFields(details)} />
      </PlanDetailsLayout>
    )
  }
  return (
    <PlanDetailsLayout>
      <PlanDetailsSummary
        title={details.title}
        date={moment(details.d, 'YYYY-MM-DD').toDate()}
        startTimeInMinutes={details.s}
        anytime={details.s === undefined}
        minutes={details.m}
        location={details.location}
        note={sharedNoteFields(details)}
        afterDetails={
          <InvitationAnswerSection
            from={share.from}
            share={answering ? share : undefined}
            status={share.status === 'cancelled' ? 'pending' : share.status}
            answering={answering ?? NOT_ANSWERING}
          />
        }
      />
    </PlanDetailsLayout>
  )
}
