import type { SharedCarsStore } from '@/stores/sharedCars'
import {
  createKeyedDebouncer,
  LOCAL_CHANGE_SYNC_DELAY_MS,
} from '@/app/sharedSpaces/keyedDebouncer'

export { LOCAL_CHANGE_SYNC_DELAY_MS }

export type LocalChangeOptions = {
  delayMs?: number

  isEngineWrite: () => boolean
}

export function watchLocalChanges(
  store: Pick<SharedCarsStore, 'subscribe'>,
  onChange: (spaceId: string) => void,
  { delayMs = LOCAL_CHANGE_SYNC_DELAY_MS, isEngineWrite }: LocalChangeOptions
): () => void {
  const debouncer = createKeyedDebouncer(onChange, delayMs)
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.cars === previous.cars || isEngineWrite()) return
    for (const [spaceId, car] of Object.entries(state.cars)) {
      const before = previous.cars[spaceId]
      if (
        car !== before &&
        car.pendingPuts.length > 0 &&
        car.pendingPuts !== before?.pendingPuts
      )
        debouncer.schedule(spaceId)
    }
  })
  return () => {
    unsubscribe()
    debouncer.clear()
  }
}
