import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLiveSignal,
  type LiveEvent,
  type LiveSocket,
} from '@/lib/liveSignal'

type FakeSocket = LiveSocket & {
  sent: string[]
  closed: boolean
  open: boolean
}

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function fakeSocket(): FakeSocket {
  const socket: FakeSocket = {
    sent: [],
    closed: false,
    open: false,
    send: (data) => socket.sent.push(data),
    close: () => {
      if (socket.closed) return
      socket.closed = true
      socket.onclose?.({ code: 1000 })
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  }
  return socket
}

function androidSocket(): FakeSocket {
  const socket = fakeSocket()
  socket.close = () => {
    if (!socket.open || socket.closed) return
    socket.closed = true
    socket.onclose?.({ code: 1000 })
  }
  return socket
}

const accept = (socket: FakeSocket) => {
  socket.open = true
  socket.onopen?.()
}

describe('createLiveSignal in-flight connect races', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('starts a fresh open on reconnect() while open() is in flight and discards the stale socket', async () => {
    const opens: Deferred<FakeSocket>[] = []
    const events: LiveEvent[] = []
    const live = createLiveSignal({
      open: () => {
        const next = deferred<FakeSocket>()
        opens.push(next)
        return next.promise
      },
      syncedSeq: () => 0,
      onChange: vi.fn(),
      onEvent: (event) => events.push(event),
    })

    live.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(1)

    live.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(2)

    const stale = androidSocket()
    opens[0].resolve(stale)
    await vi.advanceTimersByTimeAsync(0)
    accept(stale)
    expect(stale.closed).toBe(true)

    const fresh = fakeSocket()
    opens[1].resolve(fresh)
    await vi.advanceTimersByTimeAsync(0)
    accept(fresh)
    expect(fresh.closed).toBe(false)

    await vi.advanceTimersByTimeAsync(25 * 1000)
    expect(stale.sent).toEqual([])
    expect(fresh.sent).toEqual(['ping'])
    expect(events.filter((e) => e.type === 'open')).toHaveLength(1)
    live.stop()
  })

  it('ignores rejection from a superseded open() after reconnect()', async () => {
    const opens: Deferred<FakeSocket>[] = []
    const events: LiveEvent[] = []
    const live = createLiveSignal({
      open: () => {
        const next = deferred<FakeSocket>()
        opens.push(next)
        return next.promise
      },
      syncedSeq: () => 0,
      onChange: vi.fn(),
      onEvent: (event) => events.push(event),
    })

    live.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(1)

    live.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(2)

    opens[0].reject(new Error('stale failure'))
    await vi.advanceTimersByTimeAsync(0)
    expect(events.map((e) => e.type)).not.toContain('openFailed')
    expect(events.map((e) => e.type)).not.toContain('reconnectScheduled')

    const fresh = fakeSocket()
    opens[1].resolve(fresh)
    await vi.advanceTimersByTimeAsync(0)
    accept(fresh)
    expect(fresh.closed).toBe(false)
    expect(events.at(-1)).toEqual({ type: 'open' })
    live.stop()
  })

  it('starts a fresh open on stop() + start() while open() is in flight', async () => {
    const opens: Deferred<FakeSocket>[] = []
    const events: LiveEvent[] = []
    const live = createLiveSignal({
      open: () => {
        const next = deferred<FakeSocket>()
        opens.push(next)
        return next.promise
      },
      syncedSeq: () => 0,
      onChange: vi.fn(),
      onEvent: (event) => events.push(event),
    })

    live.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(1)

    live.stop()
    live.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(2)

    const stale = fakeSocket()
    opens[0].resolve(stale)
    await vi.advanceTimersByTimeAsync(0)
    expect(stale.closed).toBe(true)

    const fresh = fakeSocket()
    opens[1].resolve(fresh)
    await vi.advanceTimersByTimeAsync(0)
    accept(fresh)
    expect(fresh.closed).toBe(false)
    expect(events.map((e) => e.type)).toEqual([
      'connecting',
      'stopped',
      'connecting',
      'open',
    ])
    live.stop()
  })

  it('ignores rejection from an in-flight open() after stop()', async () => {
    const opens: Deferred<FakeSocket>[] = []
    const events: LiveEvent[] = []
    const live = createLiveSignal({
      open: () => {
        const next = deferred<FakeSocket>()
        opens.push(next)
        return next.promise
      },
      syncedSeq: () => 0,
      onChange: vi.fn(),
      onEvent: (event) => events.push(event),
    })

    live.start()
    await vi.advanceTimersByTimeAsync(0)
    live.stop()

    opens[0].reject(new Error('late error'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(events.map((e) => e.type)).toEqual(['connecting', 'stopped'])
    expect(opens).toHaveLength(1)
  })

  it('supersedes an in-flight verify() on reconnect() and stop() + start()', async () => {
    const verifies: Deferred<void>[] = []
    const opens: Deferred<FakeSocket>[] = []
    const sockets: FakeSocket[] = []
    const live = createLiveSignal({
      open: () => {
        if (sockets.length === 0) {
          const initial = fakeSocket()
          sockets.push(initial)
          return Promise.resolve(initial)
        }
        const next = deferred<FakeSocket>()
        opens.push(next)
        return next.promise
      },
      verify: () => {
        const next = deferred<void>()
        verifies.push(next)
        return next.promise
      },
      syncedSeq: () => 0,
      onChange: vi.fn(),
    })

    live.start()
    await vi.advanceTimersByTimeAsync(0)
    sockets[0].onclose?.({ code: 1006, reason: 'refused' })

    await vi.advanceTimersByTimeAsync(1300)
    expect(verifies).toHaveLength(1)
    expect(opens).toHaveLength(0)

    live.reconnect()
    await vi.advanceTimersByTimeAsync(0)
    expect(verifies).toHaveLength(2)

    verifies[0].resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(0)

    verifies[1].resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(opens).toHaveLength(1)

    const fresh = fakeSocket()
    opens[0].resolve(fresh)
    await vi.advanceTimersByTimeAsync(0)
    accept(fresh)
    expect(fresh.closed).toBe(false)
    live.stop()
  })
})
