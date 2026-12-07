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

  it('reads prefers-reduced-motion and notifies listeners', async () => {
    const listeners: Array<(event: { matches: boolean }) => void> = []
    const addEventListener = vi.fn(
      (_type: string, fn: (event: { matches: boolean }) => void) => {
        listeners.push(fn)
      }
    )
    const removeEventListener = vi.fn(
      (_type: string, fn: (event: { matches: boolean }) => void) => {
        const index = listeners.indexOf(fn)
        if (index >= 0) listeners.splice(index, 1)
      }
    )
    let matches = false
    Object.defineProperty(globalThis, 'window', {
      value: {
        matchMedia: () => ({
          get matches() {
            return matches
          },
          addEventListener,
          removeEventListener,
        }),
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
    listeners.forEach((fn) => fn({ matches: true }))
    listeners.forEach((fn) => fn({ matches: false }))
    expect(changes).toEqual([true, false])
    sub.remove()
    expect(removeEventListener).toHaveBeenCalledTimes(1)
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
