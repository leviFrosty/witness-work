import { describe, expect, it } from 'vitest'
import {
  createTrackedPromise,
  createTrackedRunner,
} from '@/app/dev-harness/tracked'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createTrackedRunner', () => {
  it('resets last, returns started immediately, and stores resolved or fallback value', async () => {
    const tracker = createTrackedRunner()
    expect(tracker.last()).toBeNull()

    expect(tracker.run(async () => ({ ok: true }))).toBe('started')
    expect(tracker.last()).toBeNull()
    await flush()
    expect(tracker.last()).toEqual({ ok: true })

    expect(tracker.run(async () => undefined)).toBe('started')
    expect(tracker.last()).toBeNull()
    await flush()
    expect(tracker.last()).toEqual({ done: true })

    const okTracker = createTrackedRunner('ok')
    expect(okTracker.run(async () => undefined)).toBe('started')
    await flush()
    expect(okTracker.last()).toBe('ok')
  })

  it('captures rejections as error strings', async () => {
    const tracker = createTrackedRunner()
    tracker.run(async () => {
      throw new Error('boom')
    })
    await flush()
    expect(tracker.last()).toEqual({ error: 'Error: boom' })
  })
})

describe('createTrackedPromise', () => {
  it('sets pending, returns the original promise, and records result or code errors', async () => {
    const tracker = createTrackedPromise()
    const ok = tracker.track(async () => 42)
    expect(tracker.last()).toEqual({ pending: true })
    await expect(ok).resolves.toBe(42)
    expect(tracker.last()).toEqual(42)

    const coded = Object.assign(new Error('denied'), { code: 'E_DENIED' })
    const failed = tracker.track(async () => {
      throw coded
    })
    expect(tracker.last()).toEqual({ pending: true })
    await expect(failed).rejects.toThrow('denied')
    expect(tracker.last()).toEqual({ error: 'E_DENIED' })
  })
})
