export const CONFETTI_HANDOFF_MS = 1200

let confettiHandoffAt: number | null = null
let handoffTimer: ReturnType<typeof setTimeout> | null = null

const handoffWaiters = new Set<() => void>()
const beginListeners = new Set<() => void>()

export function beginConfettiBeat(handoffMs = CONFETTI_HANDOFF_MS) {
  if (handoffTimer) clearTimeout(handoffTimer)
  confettiHandoffAt = Date.now() + handoffMs
  handoffTimer = setTimeout(completeConfettiBeat, handoffMs)
  for (const listener of [...beginListeners]) listener()
}

export function completeConfettiBeat() {
  if (handoffTimer) {
    clearTimeout(handoffTimer)
    handoffTimer = null
  }
  if (confettiHandoffAt === null) return
  confettiHandoffAt = null
  const waiters = [...handoffWaiters]
  handoffWaiters.clear()
  for (const wake of waiters) wake()
}

export function confettiRemainingMs(now = Date.now()): number {
  if (confettiHandoffAt === null) return 0
  return Math.max(0, confettiHandoffAt - now)
}

export function afterConfetti(callback: () => void): () => void {
  if (confettiRemainingMs() === 0) {
    callback()
    return () => {}
  }
  handoffWaiters.add(callback)
  return () => {
    handoffWaiters.delete(callback)
  }
}

export function onConfettiBegin(listener: () => void): () => void {
  beginListeners.add(listener)
  return () => {
    beginListeners.delete(listener)
  }
}

export function resetCelebrationCue() {
  if (handoffTimer) {
    clearTimeout(handoffTimer)
    handoffTimer = null
  }
  confettiHandoffAt = null
  handoffWaiters.clear()
}
