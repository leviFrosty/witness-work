export const LOCAL_CHANGE_SYNC_DELAY_MS = 2000

export function createKeyedDebouncer(
  onFire: (key: string) => void,
  delayMs = LOCAL_CHANGE_SYNC_DELAY_MS
) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  return {
    schedule(key: string) {
      clearTimeout(timers.get(key))
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key)
          onFire(key)
        }, delayMs)
      )
    },
    clear() {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}
