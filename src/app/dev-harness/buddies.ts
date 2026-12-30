import {
  BUDDY_FIXTURE_ID_PREFIX,
  buildBuddiesFixture,
} from '@/app/dev-fixtures/buddies'
import { nextBuddyColorIndex } from '@/features/buddies/lib/buddyColors'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { isLocalBuddy } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import useServiceReport from '@/stores/serviceReport'

const isFixturePlanId = (planId: string) =>
  planId.startsWith(BUDDY_FIXTURE_ID_PREFIX) ||
  planId.startsWith(`buddy.${BUDDY_FIXTURE_ID_PREFIX}`)

function omitEntries<T>(
  record: Record<string, T>,
  shouldOmit: (key: string, value: T) => boolean
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([key, value]) => !shouldOmit(key, value))
  )
}

export function removeMockBuddies(): number {
  const state = useBuddies.getState()
  const localIds = new Set(
    state.buddies.filter(isLocalBuddy).map((buddy) => buddy.inboxId)
  )
  if (localIds.size === 0) return 0

  const isLocalId = (inboxId: string | undefined) =>
    inboxId !== undefined && localIds.has(inboxId)

  useBuddies.setState((current) => {
    const outgoingShares = omitEntries(current.outgoingShares, (key) =>
      key.startsWith(`plan:${BUDDY_FIXTURE_ID_PREFIX}`)
    )
    const removedShareIds = new Set(
      Object.entries(current.outgoingShares)
        .filter(([key]) => !(key in outgoingShares))
        .map(([, share]) => share.shareId)
    )
    const shareReplies = Object.fromEntries(
      Object.entries(current.shareReplies)
        .filter(([shareId]) => !removedShareIds.has(shareId))
        .map(([shareId, replies]) => [
          shareId,
          omitEntries(replies, (inboxId) => isLocalId(inboxId)),
        ])
        .filter(([, replies]) => Object.keys(replies).length > 0)
    )
    const badgeReactions = Object.fromEntries(
      Object.entries(current.badgeReactions)
        .map(([badgeKey, reactions]) => [
          badgeKey,
          omitEntries(reactions, (inboxId) => isLocalId(inboxId)),
        ])
        .filter(([, reactions]) => Object.keys(reactions).length > 0)
    )
    return {
      buddies: current.buddies.filter((buddy) => !isLocalId(buddy.inboxId)),
      cards: omitEntries(current.cards, (inboxId) => isLocalId(inboxId)),
      incomingShares: omitEntries(current.incomingShares, (_, share) =>
        isLocalId(share.from)
      ),
      outgoingShares,
      shareReplies,
      planSuggestions: omitEntries(current.planSuggestions, (_, item) =>
        isLocalId(item.from)
      ),
      joinRequests: omitEntries(current.joinRequests, (_, request) =>
        isLocalId(request.from)
      ),
      askedToJoin: omitEntries(current.askedToJoin, (_, request) =>
        isLocalId(request.to)
      ),
      alertOverrides: omitEntries(current.alertOverrides, (inboxId) =>
        isLocalId(inboxId)
      ),
      sentBadgeReactions: omitEntries(current.sentBadgeReactions, (inboxId) =>
        isLocalId(inboxId)
      ),
      badgeReactions,
      notifications: current.notifications.filter(
        (entry) =>
          !isLocalId(entry.from) &&
          !entry.id.startsWith(BUDDY_FIXTURE_ID_PREFIX)
      ),
    }
  })

  const report = useServiceReport.getState()
  for (const plan of report.dayPlans) {
    if (isFixturePlanId(plan.id)) report.deleteDayPlan(plan.id)
  }

  return localIds.size
}

export function generateMockBuddies(now: Date = new Date()) {
  removeMockBuddies()

  const fixture = buildBuddiesFixture({
    now,
    shareIdForKey: buddiesEngine.shareIdForKey,
  })

  const existingBuddies = useBuddies.getState().buddies
  const usedColors = new Set(existingBuddies.map((buddy) => buddy.colorIndex))
  const buddiesWithColors = fixture.buddies.map((buddy) => {
    const colorIndex = usedColors.has(buddy.colorIndex)
      ? nextBuddyColorIndex(usedColors)
      : buddy.colorIndex
    usedColors.add(colorIndex)
    return { ...buddy, colorIndex }
  })

  useBuddies.setState((current) => {
    const mergedReplies = { ...current.shareReplies }
    for (const [shareId, replies] of Object.entries(fixture.shareReplies)) {
      mergedReplies[shareId] = { ...mergedReplies[shareId], ...replies }
    }
    const mergedBadgeReactions = { ...current.badgeReactions }
    for (const [badgeKey, reactions] of Object.entries(
      fixture.badgeReactions
    )) {
      mergedBadgeReactions[badgeKey] = {
        ...mergedBadgeReactions[badgeKey],
        ...reactions,
      }
    }
    const fixtureNotifIds = new Set(fixture.notifications.map((n) => n.id))
    const notifications = [
      ...fixture.notifications,
      ...current.notifications.filter((n) => !fixtureNotifIds.has(n.id)),
    ].sort((a, b) => b.at - a.at)

    return {
      onboardingComplete: true,
      buddies: [...current.buddies, ...buddiesWithColors],
      cards: { ...current.cards, ...fixture.cards },
      incomingShares: { ...current.incomingShares, ...fixture.incomingShares },
      outgoingShares: { ...current.outgoingShares, ...fixture.outgoingShares },
      shareReplies: mergedReplies,
      joinRequests: { ...current.joinRequests, ...fixture.joinRequests },
      badgeReactions: mergedBadgeReactions,
      notifications,
    }
  })

  const report = useServiceReport.getState()
  for (const plan of fixture.dayPlans) {
    report.addDayPlan(plan, { automatic: true })
  }

  return fixture
}
