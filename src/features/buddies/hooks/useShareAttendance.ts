import { attendanceStatus, type Attendance } from '@/lib/buddyAttendance'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { shareRepliesForKey } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function useShareAttendance(
  key: string | undefined,
  invited: readonly string[] | undefined
): Record<string, Attendance> {
  const registeredInboxId = useBuddies((state) => state.registeredInboxId)
  const outgoingShares = useBuddies((state) => state.outgoingShares)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const unsent = useBuddies((state) =>
    key ? state.unsentShares[key] : undefined
  )
  if (!key || !invited?.length) return {}
  const replies = shareRepliesForKey(
    { registeredInboxId, outgoingShares, shareReplies },
    key,
    buddiesEngine.shareIdForKey
  )
  return Object.fromEntries(
    invited.map((id) => [id, attendanceStatus(replies?.[id], unsent?.[id])])
  )
}
