import ScopedBar from '@/components/ui/scoped/ScopedBar'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { type Buddy, ownSettingsCount } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function BuddySettingsScopeBar({
  buddy,
  onSelect,
  onResetAll,
}: {
  buddy: Buddy | null
  onSelect: (inboxId: string | null) => void
  onResetAll: () => void
}) {
  const buddies = useBuddies((state) => state.buddies).filter(
    (b) => b.status === 'active'
  )
  const alertOverrides = useBuddies((state) => state.alertOverrides)
  return (
    <ScopedBar
      items={buddies.map((b) => ({
        id: b.inboxId,
        name: buddyDisplayName(b),
        ownCount: ownSettingsCount(b, alertOverrides),
      }))}
      selectedId={buddy?.inboxId ?? null}
      onSelect={onSelect}
      onResetAll={onResetAll}
    />
  )
}
