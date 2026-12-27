import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

export type FrameTrace = {
  start: number
  deltas: number[]
}

function sampleFrames(
  until: { value: number },
  onDone: (trace: FrameTrace) => void
) {
  'worklet'
  const deltas: number[] = []
  let last = -1
  let begin = -1
  const tick = (timestamp: number) => {
    const nowWall = Date.now()
    if (begin < 0) begin = nowWall
    if (last >= 0) deltas.push(Math.round((timestamp - last) * 100))
    last = timestamp
    if (nowWall < until.value) requestAnimationFrame(tick)
    else onDone({ start: begin, deltas })
  }
  requestAnimationFrame(tick)
}

export function recordUiFrames(until: { value: number }): Promise<FrameTrace> {
  return new Promise((resolve) => {
    const finish = (trace: FrameTrace) => resolve(trace)
    scheduleOnUI(() => {
      'worklet'
      sampleFrames(until, (trace) => {
        'worklet'
        scheduleOnRN(finish, trace)
      })
    })
  })
}

export function recordJsFrames(until: { value: number }): Promise<FrameTrace> {
  return new Promise((resolve) => {
    sampleFrames(until, resolve)
  })
}

export function heap() {
  const stats = (
    globalThis as {
      HermesInternal?: { getInstrumentedStats?: () => Record<string, number> }
    }
  ).HermesInternal?.getInstrumentedStats?.()
  return stats ? { heapSize: stats.js_heapSize, numGCs: stats.js_numGCs } : null
}
