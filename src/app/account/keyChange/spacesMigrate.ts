import type { KeyChangeStep } from './steps'

export type SpacesMigrateDeps = {
  migrateSharedCars: (oldKey: Uint8Array, newKey: Uint8Array) => Promise<void>
  migrateTerritories: (oldKey: Uint8Array, newKey: Uint8Array) => Promise<void>
}

export function createSpacesMigrateStep(
  deps: SpacesMigrateDeps
): KeyChangeStep {
  return async ({ oldKey, newKey }) => {
    await deps.migrateSharedCars(oldKey, newKey)
    await deps.migrateTerritories(oldKey, newKey)
  }
}
