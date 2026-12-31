import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scheduleDeferredHost } from '@/components/ui/deferredHostQueue'

describe('scheduleDeferredHost', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('delays initial mount and drains tasks in FIFO batches of two', () => {
    const order: number[] = []
    const cancelers = [1, 2, 3, 4, 5].map((id) =>
      scheduleDeferredHost(() => order.push(id))
    )

    vi.advanceTimersByTime(59)
    expect(order).toEqual([])

    vi.advanceTimersByTime(17)
    expect(order).toEqual([1, 2])

    vi.advanceTimersByTime(16)
    expect(order).toEqual([1, 2, 3, 4])

    vi.advanceTimersByTime(16)
    expect(order).toEqual([1, 2, 3, 4, 5])

    cancelers.forEach((cancel) => cancel())
  })

  it('cancels unmounted tasks before they run and cleans up timers', () => {
    const ran: number[] = []
    const cancelFirst = scheduleDeferredHost(() => ran.push(1))
    const cancelSecond = scheduleDeferredHost(() => ran.push(2))

    cancelFirst()
    vi.advanceTimersByTime(100)
    expect(ran).toEqual([2])
    expect(vi.getTimerCount()).toBe(0)

    cancelSecond()
  })

  it('clears pending timers when every queued task is cancelled before firing', () => {
    const ran: number[] = []
    const cancel = scheduleDeferredHost(() => ran.push(1))
    cancel()
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(200)
    expect(ran).toEqual([])
  })
})
