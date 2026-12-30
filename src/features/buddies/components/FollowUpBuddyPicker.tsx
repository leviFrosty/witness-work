import useConversations from '@/stores/conversationStore'
import BuddyPicker from '@/features/buddies/components/BuddyPicker'
import useShareAttendance from '@/features/buddies/hooks/useShareAttendance'
import { followUpShareKey } from '@/features/buddies/lib/shares'

export default function FollowUpBuddyPicker({
  visitId,
  value,
  onChange,
}: {
  visitId: string
  value: string[]
  onChange: (inboxIds: string[]) => void
}) {
  const saved = useConversations(
    (state) =>
      state.conversations.find((visit) => visit.id === visitId)?.followUp
        ?.buddies
  )
  const attendance = useShareAttendance(followUpShareKey(visitId), saved)
  return (
    <BuddyPicker value={value} onChange={onChange} attendance={attendance} />
  )
}
