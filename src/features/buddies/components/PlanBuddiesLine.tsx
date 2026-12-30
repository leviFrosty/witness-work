import { formerInvitees, type Attendance } from '@/lib/buddyAttendance'
import type { Buddy, UnsentShare } from '@/features/buddies/lib/state'
import {
  attendanceDescription,
  attendanceText,
} from '@/lib/buddyAttendanceText'
import Text from '@/components/ui/MyText'
import AvatarGroup, { AvatarGroupCount } from '@/components/ui/AvatarGroup'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { DayPlan, PlanListItem } from '@/types/timeEntry'
import { occurrencePlan } from '@/features/buddies/lib/recurringInvites'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import ShareReplyBadge from '@/components/ShareReplyBadge'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import useShareAttendance from '@/features/buddies/hooks/useShareAttendance'
import { planShareKey } from '@/features/buddies/lib/shares'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'

const MAX_AVATARS = 4

export function usePlanBuddiesFooter() {
  const enabled = useBuddiesEnabled()
  const unsent = useBuddies((state) => state.unsentShares)
  return (item: PlanListItem) => {
    const plan =
      item.type === 'day' ? item.plan : occurrencePlan(item.plan, item.date)
    const failures = unsent[planShareKey(plan.id)]
    return enabled && (plan.buddyShare || plan.buddies?.length || failures) ? (
      <PlanBuddiesLine plan={plan} failures={failures} />
    ) : null
  }
}

function PlanBuddiesLine({
  plan,
  failures,
}: {
  plan: DayPlan
  failures?: Record<string, UnsentShare>
}) {
  const theme = useTheme()
  const buddies = useBuddies((state) => state.buddies)
  const attendance = useShareAttendance(planShareKey(plan.id), plan.buddies)

  const people: {
    inboxId: string
    name: string
    buddy?: Buddy
    status: Attendance
  }[] = buddies
    .filter((buddy) =>
      plan.buddyShare
        ? buddy.inboxId === plan.buddyShare.from
        : plan.buddies?.includes(buddy.inboxId)
    )
    .map((buddy) => ({
      buddy,
      inboxId: buddy.inboxId,
      name: buddyDisplayName(buddy),
      status: plan.buddyShare ? ('going' as const) : attendance[buddy.inboxId],
    }))
  if (!plan.buddyShare) {
    for (const { inboxId, formerName, status } of formerInvitees(
      failures,
      buddies
    )) {
      people.push({ inboxId, name: formerName, status })
    }
  }
  if (!people.length) return null
  const visible =
    people.length > MAX_AVATARS ? people.slice(0, MAX_AVATARS - 1) : people
  const overflow = people.length - visible.length
  const summary = plan.buddyShare
    ? i18n.t('buddies_withName', { name: people[0].name })
    : attendanceText(people)
  const accessibilityLabel = plan.buddyShare
    ? summary
    : attendanceDescription(people)

  return (
    <XView
      style={{ gap: 8 }}
      accessible
      accessibilityLabel={accessibilityLabel}
    >
      <AvatarGroup size={24}>
        {visible.map(({ inboxId, name, buddy, status }) => (
          <BuddyAvatar
            key={inboxId}
            avatar={buddy?.avatar}
            name={name}
            color={buddy}
          >
            <ShareReplyBadge status={status} />
          </BuddyAvatar>
        ))}
        {overflow > 0 ? <AvatarGroupCount count={overflow} /> : null}
      </AvatarGroup>
      <Text style={{ fontSize: theme.fontSize('sm'), flex: 1, width: 0 }}>
        {summary}
      </Text>
    </XView>
  )
}
