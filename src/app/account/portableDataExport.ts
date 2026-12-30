import { PORTABLE_EXPORT_HEADER } from '@/app/account/portableDataFormat'
import { backupFileContents } from '@/app/sync/backupFileContents'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { useRoutineDayLog } from '@/features/routine/stores/routineDayLog'
import { useSavedPlaces } from '@/features/route-planning/stores/savedPlaces'
import { useSavedRoutes } from '@/features/route-planning/stores/savedRoutes'
import { useScribeConversations } from '@/features/scribe/stores/conversations'
import { useScribeLedger } from '@/features/scribe/stores/ledger'
import { useScribeMemory } from '@/features/scribe/stores/memory'
import { useTerritories } from '@/features/territories/stores/territories'
import { useTerritoryVisits } from '@/features/territories/stores/territoryVisits'
import {
  canExportFiles,
  deliverExport,
  prepareExport,
} from '@/lib/files/exportFile'
import {
  exportServerAccountData,
  peekAccountKey,
  type UnsealedServerAccountExport,
} from '@/lib/serverAccount'
import { usePreferences } from '@/stores/preferences'
import useSharedCars from '@/stores/sharedCars'

export const PORTABLE_DATA_EXPORT_FILE_NAME = 'witness-work-data-export.json'

export type PortableDataExport = typeof PORTABLE_EXPORT_HEADER & {
  exportedAt: string
  serverAccountIncluded: boolean
  serverAccount: UnsealedServerAccountExport | null
  local: {
    backupStores: ReturnType<typeof backupFileContents>
    privacyPreferences: {
      dataProtectionMode: boolean
      analyticsEnabled: boolean
      crashReportsEnabled: boolean
      sessionReplayOptIn: boolean
      territoryPrivacyMode: boolean | null
    }
    routineDayLog: unknown
    territories: unknown
    territoryVisits: unknown
    savedPlaces: unknown
    savedRoutes: unknown
    sharedCars: unknown
    buddies: {
      onboardingComplete: boolean
      registeredInboxId: string | null
      buddies: Array<{
        inboxId: string
        name: string
        nickname?: string
        status: string
        pairedAt: number
      }>
      sharing: unknown
    }
    scribe: {
      conversations: unknown
      memory: unknown
      ledger: unknown
    }
  }
}

export async function buildPortableDataExport(): Promise<PortableDataExport> {
  const accountKey = await peekAccountKey()
  let serverAccount: UnsealedServerAccountExport | null = null
  if (accountKey) {
    try {
      serverAccount = await exportServerAccountData(accountKey)
    } catch {
      serverAccount = null
    }
  }

  const prefs = usePreferences.getState()
  const buddies = useBuddies.getState()
  const sharedCars = useSharedCars.getState()
  const scribeConversations = useScribeConversations.getState()
  const scribeMemory = useScribeMemory.getState()
  const scribeLedger = useScribeLedger.getState()

  return {
    ...PORTABLE_EXPORT_HEADER,
    exportedAt: new Date().toISOString(),
    serverAccountIncluded: serverAccount !== null,
    serverAccount,
    local: {
      backupStores: backupFileContents(),
      privacyPreferences: {
        dataProtectionMode: prefs.dataProtectionMode,
        analyticsEnabled: prefs.analyticsEnabled,
        crashReportsEnabled: prefs.crashReportsEnabled,
        sessionReplayOptIn: prefs.sessionReplayOptIn,
        territoryPrivacyMode: prefs.territoryPrivacyMode,
      },
      routineDayLog: useRoutineDayLog.getState().log,
      territories: useTerritories.getState().territories,
      territoryVisits: useTerritoryVisits.getState().territories,
      savedPlaces: useSavedPlaces.getState().places,
      savedRoutes: useSavedRoutes.getState().routes,
      sharedCars: {
        cars: Object.values(sharedCars.cars).map((car) => ({
          spaceId: car.spaceId,
          memberCount: car.members.length,
        })),
      },
      buddies: {
        onboardingComplete: buddies.onboardingComplete,
        registeredInboxId: buddies.registeredInboxId,
        buddies: buddies.buddies.map((buddy) => ({
          inboxId: buddy.inboxId,
          name: buddy.name,
          nickname: buddy.nickname,
          status: buddy.status,
          pairedAt: buddy.pairedAt,
        })),
        sharing: buddies.sharing,
      },
      scribe: {
        conversations: scribeConversations.conversations,
        memory: {
          enabled: scribeMemory.enabled,
          text: scribeMemory.text,
        },
        ledger: scribeLedger.records,
      },
    },
  }
}

export type ExportPortableResult =
  | { ok: true; serverAccountIncluded: boolean }
  | { ok: false; reason: 'sharing_unavailable' }

export async function exportPortableUserData(): Promise<ExportPortableResult> {
  if (!(await canExportFiles())) {
    return { ok: false, reason: 'sharing_unavailable' }
  }
  const payload = await buildPortableDataExport()
  const prepared = await prepareExport({
    fileName: PORTABLE_DATA_EXPORT_FILE_NAME,
    mimeType: 'application/json',
    text: JSON.stringify(payload, null, 2),
    purpose: 'save',
  })
  await deliverExport(prepared)
  return { ok: true, serverAccountIncluded: payload.serverAccountIncluded }
}
