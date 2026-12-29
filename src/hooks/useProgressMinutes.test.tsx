import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import useProgressMinutes from '@/hooks/useProgressMinutes'

const motion = vi.hoisted(() => ({ reduced: false }))
vi.mock('react-native-reanimated', () => ({
  useReducedMotion: () => motion.reduced,
}))

function Minutes({ value, period }: { value: number; period: string }) {
  return String(useProgressMinutes(value, period))
}

let renderer: ReactTestRenderer
let frame: FrameRequestCallback | undefined
function update(value: number, period = 'December') {
  act(() => renderer.update(<Minutes value={value} period={period} />))
}
function tick(now: number) {
  act(() => frame?.(now))
}
beforeEach(() => {
  motion.reduced = false
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frame = fn
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', () => {
    frame = undefined
  })
  act(() => {
    renderer = create(<Minutes value={60} period='December' />)
  })
})
afterEach(() => {
  act(() => renderer.unmount())
  vi.unstubAllGlobals()
})
it('starts settled and reverses from the displayed value when an edit interrupts progress', () => {
  expect(renderer.toJSON()).toBe('60')
  expect(frame).toBeUndefined()
  update(180)
  tick(0)
  tick(180)
  const midway = Number(renderer.toJSON())
  expect(midway).toBeGreaterThan(60)
  expect(midway).toBeLessThan(180)
  update(30)
  tick(200)
  expect(Number(renderer.toJSON())).toBe(midway)
  tick(700)
  expect(renderer.toJSON()).toBe('30')
})
it('skips motion across reporting periods and with Reduce Motion', () => {
  update(90, 'January')
  expect(renderer.toJSON()).toBe('90')
  motion.reduced = true
  update(0, 'January')
  expect(renderer.toJSON()).toBe('0')
  expect(frame).toBeUndefined()
})
