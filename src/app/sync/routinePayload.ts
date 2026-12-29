import type { SyncPayload } from '@/app/sync/payload'
import type {
  ReadingPlanRun,
  RoutineEntry,
  RoutineNote,
  RoutineSnapshot,
} from '@/types/routine'

export function routineFromPayload(payload: SyncPayload): RoutineSnapshot {
  const slice = payload.routineStore
  return {
    routineEntries: (slice?.routineEntries ?? []) as RoutineEntry[],
    readingPlans: (slice?.readingPlans ?? []) as ReadingPlanRun[],
    routineNotes: (slice?.routineNotes ?? []) as RoutineNote[],
    deletedRoutineRecords: slice?.deletedRoutineRecords ?? [],
  }
}
