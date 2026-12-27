import { afterEach, describe, expect, it, vi } from 'vitest'
import AccessibilityInfo from './accessibilityInfo'

describe('web AccessibilityInfo', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    })
  })

  it('reports screen reader as disabled on the web', async () => {
    expect(await AccessibilityInfo.isScreenReaderEnabled()).toBe(false)
    expect(await AccessibilityInfo.fetch()).toBe(false)
  })

  it('reads prefers-reduced-motion and unsubscribes from the same MediaQueryList instance', async () => {
    type Listener = (event: { matches: boolean }) => void
    const created: Array<{
      listeners: Listener[]
      addEventListener: ReturnType<typeof vi.fn>
      removeEventListener: ReturnType<typeof vi.fn>
    }> = []
    let matches = false
    Object.defineProperty(globalThis, 'window', {
      value: {
        matchMedia: () => {
          const listeners: Listener[] = []
          const addEventListener = vi.fn((_type: string, fn: Listener) => {
            listeners.push(fn)
          })
          const removeEventListener = vi.fn((_type: string, fn: Listener) => {
            const index = listeners.indexOf(fn)
            if (index >= 0) listeners.splice(index, 1)
          })
          const instance = {
            listeners,
            addEventListener,
            removeEventListener,
          }
          created.push(instance)
          return {
            get matches() {
              return matches
            },
            addEventListener,
            removeEventListener,
          }
        },
      },
      configurable: true,
      writable: true,
    })

    expect(await AccessibilityInfo.isReduceMotionEnabled()).toBe(false)
    matches = true
    expect(await AccessibilityInfo.isReduceMotionEnabled()).toBe(true)

    const changes: boolean[] = []
    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (on) => changes.push(on)
    )
    const subscribed = created.at(-1)!
    subscribed.listeners.forEach((fn) => fn({ matches: true }))
    subscribed.listeners.forEach((fn) => fn({ matches: false }))
    expect(changes).toEqual([true, false])
    const countBeforeRemove = created.length
    sub.remove()
    expect(created.length).toBe(countBeforeRemove)
    expect(subscribed.removeEventListener).toHaveBeenCalledTimes(1)
    expect(subscribed.listeners).toHaveLength(0)
    subscribed.listeners.forEach((fn) => fn({ matches: true }))
    expect(changes).toEqual([true, false])
  })

  it('detaches legacy addListener subscriptions from the original MediaQueryList', () => {
    type Listener = (event: { matches: boolean }) => void
    const created: Array<{
      listeners: Listener[]
      removeListener: ReturnType<typeof vi.fn>
    }> = []
    Object.defineProperty(globalThis, 'window', {
      value: {
        matchMedia: () => {
          const listeners: Listener[] = []
          const addListener = vi.fn((fn: Listener) => {
            listeners.push(fn)
          })
          const removeListener = vi.fn((fn: Listener) => {
            const index = listeners.indexOf(fn)
            if (index >= 0) listeners.splice(index, 1)
          })
          created.push({ listeners, removeListener })
          return { matches: false, addListener, removeListener }
        },
      },
      configurable: true,
      writable: true,
    })

    const changes: boolean[] = []
    const handler = (on: boolean) => changes.push(on)
    AccessibilityInfo.addEventListener('reduceMotionChanged', handler)
    const subscribed = created.at(-1)!
    subscribed.listeners.forEach((fn) => fn({ matches: true }))
    expect(changes).toEqual([true])
    AccessibilityInfo.removeEventListener('reduceMotionChanged', handler)
    expect(subscribed.removeListener).toHaveBeenCalledTimes(1)
    expect(subscribed.listeners).toHaveLength(0)
  })

  it('defaults reduced motion to false and returns a removable subscription when matchMedia is absent', async () => {
    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true,
    })

    expect(await AccessibilityInfo.isReduceMotionEnabled()).toBe(false)
    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      () => {}
    )
    expect(() => sub.remove()).not.toThrow()
    const srSub = AccessibilityInfo.addEventListener(
      'screenReaderChanged',
      () => {}
    )
    expect(() => srSub.remove()).not.toThrow()
  })
})
