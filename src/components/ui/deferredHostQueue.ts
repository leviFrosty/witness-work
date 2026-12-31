const INITIAL_DELAY_MS = 60
const BATCH_SIZE = 2

const queue = new Set<() => void>()
let delayTimer: ReturnType<typeof setTimeout> | null = null
let frameHandle: number | null = null
let fallbackTimer: ReturnType<typeof setTimeout> | null = null

const scheduleNextBatch = () => {
  if (frameHandle !== null || fallbackTimer !== null) return
  if (typeof requestAnimationFrame === 'function') {
    frameHandle = requestAnimationFrame(() => {
      frameHandle = null
      drainBatch()
    })
  } else {
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null
      drainBatch()
    }, 16)
  }
}

const cancelScheduled = () => {
  if (delayTimer !== null) {
    clearTimeout(delayTimer)
    delayTimer = null
  }
  if (frameHandle !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(frameHandle)
    frameHandle = null
  }
  if (fallbackTimer !== null) {
    clearTimeout(fallbackTimer)
    fallbackTimer = null
  }
}

const drainBatch = () => {
  let ran = 0
  for (const task of queue) {
    queue.delete(task)
    task()
    ran += 1
    if (ran >= BATCH_SIZE) break
  }
  if (queue.size > 0) {
    scheduleNextBatch()
  }
}

export function scheduleDeferredHost(mount: () => void): () => void {
  let active = true
  const task = () => {
    if (!active) return
    active = false
    mount()
  }
  queue.add(task)
  if (delayTimer === null && frameHandle === null && fallbackTimer === null) {
    delayTimer = setTimeout(() => {
      delayTimer = null
      if (queue.size > 0) scheduleNextBatch()
    }, INITIAL_DELAY_MS)
  }
  return () => {
    if (!active) return
    active = false
    queue.delete(task)
    if (queue.size === 0) cancelScheduled()
  }
}
