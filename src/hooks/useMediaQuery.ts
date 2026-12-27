import { useCallback, useMemo, useSyncExternalStore } from 'react'

const mediaQueryList = (query: string) =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query)
    : null

export default function useMediaQuery(query: string) {
  const list = useMemo(() => mediaQueryList(query), [query])

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!list) return () => {}
      list.addEventListener('change', onStoreChange)
      return () => list.removeEventListener('change', onStoreChange)
    },
    [list]
  )

  return useSyncExternalStore(
    subscribe,
    () => list?.matches ?? false,
    () => false
  )
}
