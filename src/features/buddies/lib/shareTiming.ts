import moment from 'moment'
import { combineDateAndStartTime } from '@/lib/normalizeDate'
import type { ShareDetails, ShareType } from '@/features/buddies/lib/schemas'

export const sharedEventEndsAt = (share: {
  type: ShareType
  details: ShareDetails
}) => {
  const day = moment.utc(share.details.d, 'YYYY-MM-DD').hour(12).toDate()
  if (share.type === 'plan' && share.details.s === undefined) {
    return combineDateAndStartTime(day, 24 * 60).getTime()
  }
  return (
    combineDateAndStartTime(day, share.details.s).getTime() +
    (share.type === 'plan' ? (share.details.m ?? 0) * 60 * 1000 : 0)
  )
}

export const hasSharedEventEnded = (
  share: { type: ShareType; details: ShareDetails },
  now: number
) => sharedEventEndsAt(share) <= now
