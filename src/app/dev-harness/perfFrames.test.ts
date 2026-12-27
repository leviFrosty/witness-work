import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const scheduleOnUI = vi.hoisted(() => vi.fn((fn: () => void) => fn()))
const scheduleOnRN = vi.hoisted(() =>
  vi.fn((fn: (arg: unknown) => void, arg: unknown) => fn(arg))
)

vi.mock('react-native-worklets', () => ({
  scheduleOnUI,
  scheduleOnRN,
}))

import {
  heap,
  recordJsFrames,
  recordUiFrames,
} from '@/app/dev-harness/perfFrames'

describe('perfFrames', () => {
  let frameQueue: ((ts: number) => void)[] = []
  let nowValue = 1000

  beforeEach(() => {
    frameQueue = []
    nowValue = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => nowValue)
    vi.stubGlobal('requestAnimationFrame', (cb: (ts: number) => void) => {
      frameQueue.push(cb)
      return frameQueue.length
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const pumpFrames = (steps: { wall: number; ts: number }[]) => {
    for (const step of steps) {
      const next = frameQueue.shift()
      if (!next) break
      nowValue = step.wall
      next(step.ts)
    }
  }

  it('records JS frame deltas until the deadline', async () => {
    const promise = recordJsFrames({ value: 1050 })
    pumpFrames([
      { wall: 1000, ts: 10 },
      { wall: 1016, ts: 26.67 },
      { wall: 1055, ts: 43.33 },
    ])
    await expect(promise).resolves.toEqual({
      start: 1000,
      deltas: [1667, 1666],
    })
  })

  it('records UI frame deltas on the UI worklet and returns them via scheduleOnRN', async () => {
    const promise = recordUiFrames({ value: 1030 })
    pumpFrames([
      { wall: 1000, ts: 1 },
      { wall: 1035, ts: 17.5 },
    ])
    await expect(promise).resolves.toEqual({
      start: 1000,
      deltas: [1650],
    })
    expect(scheduleOnUI).toHaveBeenCalledOnce()
    expect(scheduleOnRN).toHaveBeenCalledOnce()
  })

  it('reads Hermes heap stats when available and returns null otherwise', () => {
    expect(heap()).toBeNull()
    vi.stubGlobal('HermesInternal', {
      getInstrumentedStats: () => ({ js_heapSize: 1234, js_numGCs: 5 }),
    })
    expect(heap()).toEqual({ heapSize: 1234, numGCs: 5 })
  })
})
