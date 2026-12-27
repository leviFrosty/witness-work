import { describe, expect, it, vi } from 'vitest'
import { SpaceError, type SpacePutRecord } from '@/lib/sharedSpaces/client'
import {
  createGenerationGuard,
  EngineReset,
  pushSpaceBatches,
} from '@/app/sharedSpaces/engineHelpers'
import { createKeyedDebouncer } from '@/app/sharedSpaces/keyedDebouncer'

describe('createGenerationGuard', () => {
  it('rejects settled promises with EngineReset after advance', async () => {
    const guard = createGenerationGuard()
    let resolve!: (value: string) => void
    const pending = guard.guard(
      () =>
        new Promise<string>((r) => {
          resolve = r
        })
    )
    guard.advance()
    resolve('late')
    await expect(pending).rejects.toBeInstanceOf(EngineReset)
    expect(() => guard.rethrowReset(new EngineReset())).toThrow(EngineReset)
    expect(() => guard.rethrowReset(new Error('other'))).not.toThrow()
  })
})

describe('pushSpaceBatches', () => {
  const batch = (id: string) => ({
    records: [
      { recordId: id, epoch: 1, stamp: 1, blob: 'b' } satisfies SpacePutRecord,
    ],
  })

  it('retries stale_key, bad_request, forbidden once each and stops on suspended', async () => {
    const events: string[] = []
    const errors = [
      new SpaceError('stale_key'),
      new SpaceError('bad_request'),
      new SpaceError('forbidden'),
      new SpaceError('suspended'),
    ]
    let call = 0

    await pushSpaceBatches({
      maxRounds: 4,
      isHeld: () => false,
      nextBatches: () => [batch('r1')],
      put: async () => {
        const err = errors[call++]
        if (err) throw err
        return 'ok'
      },
      onStored: () => events.push('stored'),
      onStaleKey: async () => {
        events.push('stale_key')
      },
      onBadRequest: async () => {
        events.push('bad_request')
      },
      onForbidden: async () => {
        events.push('forbidden')
      },
      onSuspended: () => events.push('suspended'),
    })

    expect(events).toEqual([
      'stale_key',
      'bad_request',
      'forbidden',
      'suspended',
    ])
  })
})

describe('createKeyedDebouncer', () => {
  it('debounces per key and clears pending timers', () => {
    vi.useFakeTimers()
    try {
      const fired: string[] = []
      const debouncer = createKeyedDebouncer((key) => fired.push(key), 100)
      debouncer.schedule('a')
      debouncer.schedule('b')
      vi.advanceTimersByTime(60)
      debouncer.schedule('a')
      vi.advanceTimersByTime(50)
      expect(fired).toEqual(['b'])
      debouncer.clear()
      vi.advanceTimersByTime(200)
      expect(fired).toEqual(['b'])
    } finally {
      vi.useRealTimers()
    }
  })
})
