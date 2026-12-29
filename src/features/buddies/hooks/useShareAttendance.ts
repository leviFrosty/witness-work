import { attendanceStatus, type Attendance } from '@/lib/buddyAttendance'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function useShareAttendance(
  key: string | undefined,
  invited: readonly string[] | undefined
): Record<string, Attendance> {
  const started = useBuddies((state) => state.registeredInboxId !== null)
  const shareReplies = useBuddies((state) => state.shareReplies)
  const unsent = useBuddies((state) =>
    key ? state.unsentShares[key] : undefined
  )
  if (!key || !invited?.length) return {}
  const replies = started
    ? shareReplies[buddiesEngine.shareIdForKey(key)]
    : undefined
  return Object.fromEntries(
    invited.map((id) => [id, attendanceStatus(replies?.[id], unsent?.[id])])
  )
}
