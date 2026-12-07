import {
  deleteAllHouseholderData as deleteCoreHouseholderData,
  type DeleteAllHouseholderDataResult,
} from '@/stores/householderData'
import { clearGeocodeCache } from '@/lib/address'
import { flushWidgetSnapshot } from '@/app/widgets/widgetSync'
import { flushWatchSnapshot } from '@/app/watch/watchSync'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { clearAllDoorRecords } from '@/features/territories/lib/doorRecordPrivacy'
import { useSavedRoutes } from '@/features/route-planning/stores/savedRoutes'
import { useSavedPlaces } from '@/features/route-planning/stores/savedPlaces'
import { clearLegacyLedger } from '@/features/scribe/legacy/notesImportLedger'
import { abortAllTurns } from '@/features/scribe/runtime/runs'
import { useScribeConversations } from '@/features/scribe/stores/conversations'
import { useScribeLedger } from '@/features/scribe/stores/ledger'
import { useScribeMemory } from '@/features/scribe/stores/memory'

export function eraseAllHouseholderData(): DeleteAllHouseholderDataResult {
  const result = deleteCoreHouseholderData()

  abortAllTurns()
  useScribeConversations.setState(
    useScribeConversations.getInitialState(),
    true
  )
  useScribeLedger.setState(useScribeLedger.getInitialState(), true)
  useScribeMemory.setState(useScribeMemory.getInitialState(), true)
  clearLegacyLedger()

  clearAllDoorRecords()

  const buddies = useBuddies.getState()
  if (Object.keys(buddies.incomingShares).length > 0) {
    useBuddies.setState({ incomingShares: {} })
  }

  useSavedRoutes.setState(useSavedRoutes.getInitialState(), true)
  useSavedPlaces.setState(useSavedPlaces.getInitialState(), true)

  clearGeocodeCache()
  void flushWidgetSnapshot('householder-erase')
  flushWatchSnapshot('householder-erase')

  return result
}
