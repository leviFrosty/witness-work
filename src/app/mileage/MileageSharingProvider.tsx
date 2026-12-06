import type { ReactNode } from 'react'
import useTheme from '@/contexts/theme'
import { hasCapability } from '@/lib/platformCapabilities'
import { useFeatureFlag } from '@/lib/featureFlags'
import { logger } from '@/lib/logger'
import type { MileageBuddy } from '@/lib/mileage/people'
import { buddyProfileAvatar } from '@/features/buddies/components/BuddyAvatar'
import useBuddiesCardName from '@/features/buddies/hooks/useBuddiesCardName'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import useSharedCars from '@/stores/sharedCars'
import { buddyColor } from '@/features/buddies/lib/buddyColors'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import {
  MileageSharingContext,
  type MileageSharing,
  type SharedCarsLeft,
} from '@/features/mileage/hooks/useMileageSharing'
const loadSharedCars = () => import('@/app/sharedCars/sharedCarsService')

const sync = async () => {
  const { syncSharedCars, sharedCarsFailureName } = await loadSharedCars()
  await syncSharedCars().catch((error: unknown) =>
    logger.warn(`[sharedCars] refresh: ${sharedCarsFailureName(error)}`)
  )
}

const leaveAll = async (): Promise<SharedCarsLeft> => {
  const { leaveAllSharedCars, sharedCarsFailureName } = await loadSharedCars()
  try {
    return await leaveAllSharedCars()
  } catch (error) {
    logger.warn(`[sharedCars] leave all: ${sharedCarsFailureName(error)}`)
    return {
      notLeft: Object.values(useSharedCars.getState().cars).map((car) => ({
        name: car.vehicles[0]?.name ?? '',
      })),
    }
  }
}

export default function MileageSharingProvider({
  children,
}: {
  children: ReactNode
}) {
  const theme = useTheme()
  const flag = useFeatureFlag('shared-cars') && hasCapability('sharedCars')
  const buddiesEnabled = useBuddiesEnabled()
  const buddies = useBuddies((state) => state.buddies)
  const ownName = useBuddiesCardName()

  const known: MileageBuddy[] = buddies
    .filter((buddy) => buddy.status === 'active')
    .map((buddy) => ({
      inboxId: buddy.inboxId,
      name: buddyDisplayName(buddy),
      avatar: buddyProfileAvatar(buddy.avatar),
      color: buddyColor(theme, buddy),
    }))
  const value: MileageSharing = {
    enabled: flag && buddiesEnabled,
    buddies: known,
    ownName,
    sync,
    leaveAll,
  }

  return (
    <MileageSharingContext.Provider value={value}>
      {children}
    </MileageSharingContext.Provider>
  )
}
