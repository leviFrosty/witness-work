import { describe, expect, it, vi } from 'vitest'
import { claimTab } from '@/lib/webStorage/tabLock'

let n = 0
const lockName = () => `test-tab-${n++}`

describe('claimTab', () => {
  it('makes the first tab the active one', async () => {
    const name = lockName()
    expect(
      await claimTab({ locks: navigator.locks, name, onTakenOver: vi.fn() })
    ).toBe(true)
  })

  it('leaves a second tab inactive while the first stays open', async () => {
    const name = lockName()
    const first = vi.fn()
    await claimTab({ locks: navigator.locks, name, onTakenOver: first })
    expect(
      await claimTab({ locks: navigator.locks, name, onTakenOver: vi.fn() })
    ).toBe(false)
    expect(first).not.toHaveBeenCalled()
  })

  it('takes over on request and tells the tab that had it', async () => {
    const name = lockName()
    const first = vi.fn()
    await claimTab({ locks: navigator.locks, name, onTakenOver: first })
    expect(
      await claimTab({
        locks: navigator.locks,
        name,
        takeOver: true,
        onTakenOver: vi.fn(),
      })
    ).toBe(true)
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1))

    expect(
      await claimTab({ locks: navigator.locks, name, onTakenOver: vi.fn() })
    ).toBe(false)
  })

  it('runs as the only tab when the browser has no Web Locks', async () => {
    expect(
      await claimTab({
        locks: undefined,
        name: lockName(),
        onTakenOver: vi.fn(),
      })
    ).toBe(true)
  })

  it('lets a takeover read only once the old tab has saved its last writes', async () => {
    const name = lockName()
    let finishSaving!: () => void
    const saving = new Promise<void>((resolve) => (finishSaving = resolve))
    const first = vi.fn(() => saving)
    await claimTab({ locks: navigator.locks, name, onTakenOver: first })

    let active = false
    const second = claimTab({
      locks: navigator.locks,
      name,
      takeOver: true,
      onTakenOver: vi.fn(),
    }).then((result) => (active = result))
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(active).toBe(false)
    finishSaving()
    await second
    expect(active).toBe(true)
  })

  it('takes over anyway from a tab that never lets go', async () => {
    const name = lockName()
    const acquired = vi.fn()
    await claimTab({
      locks: navigator.locks,
      name,
      onTakenOver: () => new Promise<void>(() => {}),
    })
    expect(
      await claimTab({
        locks: navigator.locks,
        name,
        takeOver: true,
        onTakenOver: vi.fn(),
        writerTimeoutMs: 50,
        onWriterAcquired: acquired,
      })
    ).toBe(true)
    expect(acquired).not.toHaveBeenCalled()
  })

  it('resolves false and does not leak the writer lock when stolen while waiting for the previous writer', async () => {
    const name = lockName()
    let firstTakenOver!: () => void
    const firstNotified = new Promise<void>(
      (resolve) => (firstTakenOver = resolve)
    )
    let finishFirst!: () => void
    const firstSaving = new Promise<void>((resolve) => (finishFirst = resolve))
    const first = vi.fn(() => {
      firstTakenOver()
      return firstSaving
    })
    await claimTab({ locks: navigator.locks, name, onTakenOver: first })

    const secondTakenOver = vi.fn()
    const second = claimTab({
      locks: navigator.locks,
      name,
      takeOver: true,
      onTakenOver: secondTakenOver,
      writerTimeoutMs: 40,
    })
    await firstNotified

    const thirdTakenOver = vi.fn()
    const third = claimTab({
      locks: navigator.locks,
      name,
      takeOver: true,
      onTakenOver: thirdTakenOver,
      writerTimeoutMs: 500,
    })

    expect(await second).toBe(false)
    expect(secondTakenOver).not.toHaveBeenCalled()

    finishFirst()
    expect(await third).toBe(true)

    await new Promise((resolve) => setTimeout(resolve, 60))

    let fourthActive = false
    const fourth = claimTab({
      locks: navigator.locks,
      name,
      takeOver: true,
      onTakenOver: vi.fn(),
      writerTimeoutMs: 500,
    }).then((result) => (fourthActive = result))

    await vi.waitFor(() => expect(thirdTakenOver).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(fourthActive).toBe(true), { timeout: 200 })
    await fourth
  })

  it('releases a late writer grant if the tab lock was already stolen', async () => {
    const name = lockName()
    let abortMain!: (error: unknown) => void
    let grantWriter!: () => Promise<void> | void
    let writerHeld = false

    const locks = {
      request(
        lockName: string,
        _options: LockOptions,
        callback: (lock: Lock | null) => Promise<unknown> | unknown
      ) {
        if (lockName === name) {
          void callback({ name, mode: 'exclusive' } as Lock)
          return new Promise<void>((_, reject) => {
            abortMain = reject
          })
        }
        return new Promise<void>((resolve) => {
          grantWriter = () => {
            writerHeld = true
            return Promise.resolve(
              callback({ name: lockName, mode: 'exclusive' } as Lock)
            ).then(() => {
              writerHeld = false
              resolve()
            })
          }
        })
      },
    } as unknown as LockManager

    const onTakenOver = vi.fn()
    const claim = claimTab({ locks, name, takeOver: true, onTakenOver })
    await Promise.resolve()

    abortMain(new DOMException('stolen', 'AbortError'))
    expect(await claim).toBe(false)
    expect(onTakenOver).not.toHaveBeenCalled()

    await grantWriter()
    expect(writerHeld).toBe(false)
  })
})
