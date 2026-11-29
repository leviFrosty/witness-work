import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  afterConfetti,
  beginConfettiBeat,
  completeConfettiBeat,
  CONFETTI_HANDOFF_MS,
  confettiRemainingMs,
  onConfettiBegin,
  resetCelebrationCue,
} from '@/lib/celebrationCue'

describe('celebrationCue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetCelebrationCue()
  })

  afterEach(() => {
    resetCelebrationCue()
    vi.useRealTimers()
  })

  it('invokes afterConfetti immediately when no beat is active', () => {
    const fn = vi.fn()
    afterConfetti(fn)
    expect(fn).toHaveBeenCalledOnce()
    expect(confettiRemainingMs()).toBe(0)
  })

  it('holds waiters until the snappy handoff elapses', () => {
    const fn = vi.fn()
    beginConfettiBeat()
    expect(confettiRemainingMs()).toBe(CONFETTI_HANDOFF_MS)

    afterConfetti(fn)
    vi.advanceTimersByTime(CONFETTI_HANDOFF_MS - 1)
    expect(fn).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledOnce()
    expect(confettiRemainingMs()).toBe(0)
  })

  it('supports unsubscribing before handoff and early completion', () => {
    const kept = vi.fn()
    const cancelled = vi.fn()
    beginConfettiBeat()
    afterConfetti(kept)
    const unsub = afterConfetti(cancelled)
    unsub()

    completeConfettiBeat()
    expect(kept).toHaveBeenCalledOnce()
    expect(cancelled).not.toHaveBeenCalled()

    completeConfettiBeat()
    expect(kept).toHaveBeenCalledOnce()
  })

  it('notifies onConfettiBegin listeners and extends an active beat', () => {
    const onBegin = vi.fn()
    const unsub = onConfettiBegin(onBegin)
    const after = vi.fn()

    beginConfettiBeat(1000)
    afterConfetti(after)
    vi.advanceTimersByTime(700)
    beginConfettiBeat(1000)
    vi.advanceTimersByTime(500)
    expect(after).not.toHaveBeenCalled()

    vi.advanceTimersByTime(500)
    expect(after).toHaveBeenCalledOnce()
    expect(onBegin).toHaveBeenCalledTimes(2)
    unsub()
  })
})
