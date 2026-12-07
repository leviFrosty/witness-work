type ChangeListener = (enabled: boolean) => void

const mediaQuery = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null

const handlers = new Map<ChangeListener, (event: MediaQueryListEvent) => void>()

const isScreenReaderEnabled = () => Promise.resolve(false)

const isReduceMotionEnabled = () =>
  Promise.resolve(mediaQuery()?.matches ?? false)

const addEventListener = (eventName: string, handler: ChangeListener) => {
  if (eventName === 'reduceMotionChanged') {
    const query = mediaQuery()
    if (query) {
      const listener = (event: MediaQueryListEvent) => {
        handler(event.matches)
      }
      if (typeof query.addEventListener === 'function')
        query.addEventListener('change', listener)
      else query.addListener(listener)
      handlers.set(handler, listener)
    }
  }
  return {
    remove: () => removeEventListener(eventName, handler),
  }
}

const removeEventListener = (eventName: string, handler: ChangeListener) => {
  if (eventName !== 'reduceMotionChanged') return
  const listener = handlers.get(handler)
  const query = mediaQuery()
  if (!listener || !query) return
  if (typeof query.removeEventListener === 'function')
    query.removeEventListener('change', listener)
  else query.removeListener(listener)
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
