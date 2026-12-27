type ChangeListener = (enabled: boolean) => void

type Subscription = {
  query: MediaQueryList
  listener: (event: MediaQueryListEvent) => void
}

const mediaQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null

const handlers = new Map<ChangeListener, Subscription>()

const detach = ({ query, listener }: Subscription) => {
  if (typeof query.removeEventListener === 'function')
    query.removeEventListener('change', listener)
  else query.removeListener(listener)
}

const isScreenReaderEnabled = () => Promise.resolve(false)

const isReduceMotionEnabled = () =>
  Promise.resolve(mediaQuery()?.matches ?? false)

const addEventListener = (eventName: string, handler: ChangeListener) => {
  if (eventName === 'reduceMotionChanged') {
    const query = mediaQuery()
    if (query) {
      const existing = handlers.get(handler)
      if (existing) detach(existing)
      const listener = (event: MediaQueryListEvent) => {
        handler(event.matches)
      }
      if (typeof query.addEventListener === 'function')
        query.addEventListener('change', listener)
      else query.addListener(listener)
      handlers.set(handler, { query, listener })
    }
  }
  return {
    remove: () => removeEventListener(eventName, handler),
  }
}

const removeEventListener = (eventName: string, handler: ChangeListener) => {
  if (eventName !== 'reduceMotionChanged') return
  const entry = handlers.get(handler)
  if (!entry) return
  detach(entry)
  handlers.delete(handler)
}

const AccessibilityInfo = {
  isScreenReaderEnabled,
  isReduceMotionEnabled,
  fetch: isScreenReaderEnabled,
  addEventListener,
  removeEventListener,
  setAccessibilityFocus: (_reactTag?: number) => {},
  announceForAccessibility: (_announcement?: string) => {},
}

export default AccessibilityInfo
