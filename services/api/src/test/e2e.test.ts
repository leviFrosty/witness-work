import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.WW_API_URL ??= 'http://127.0.0.1:8787'
})

import { liveConnection } from './e2e'

const serverTextFrame = (text: string): Buffer => {
  const payload = Buffer.from(text, 'utf8')
  const header =
    payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
  return Buffer.concat([header, payload])
}

class FakeSocket extends EventEmitter {
  write = vi.fn(() => true)
  destroy = vi.fn(() => this)
}

describe('liveConnection', () => {
  it('does not consume a subsequent message after next() times out', async () => {
    vi.useFakeTimers()
    try {
      const socket = new FakeSocket()
      const conn = liveConnection(socket as unknown as Socket, Buffer.alloc(0))

      const timedOut = conn.next(50)
      const rejection = expect(timedOut).rejects.toThrow('no live message within 50 ms')
      await vi.advanceTimersByTimeAsync(50)
      await rejection

      socket.emit('data', serverTextFrame('hello'))
      await expect(conn.next(50)).resolves.toBe('hello')
    } finally {
      vi.useRealTimers()
    }
  })

  it('delivers the next message to a remaining waiter after an earlier waiter times out', async () => {
    vi.useFakeTimers()
    try {
      const socket = new FakeSocket()
      const conn = liveConnection(socket as unknown as Socket, Buffer.alloc(0))

      const first = conn.next(20)
      const second = conn.next(100)
      const firstRejection = expect(first).rejects.toThrow('no live message within 20 ms')

      await vi.advanceTimersByTimeAsync(20)
      await firstRejection

      socket.emit('data', serverTextFrame('world'))
      await expect(second).resolves.toBe('world')
    } finally {
      vi.useRealTimers()
    }
  })

  it('delivers multiple frames and concurrent waiters in order', async () => {
    const socket = new FakeSocket()
    const conn = liveConnection(socket as unknown as Socket, serverTextFrame('first'))

    await expect(conn.next(50)).resolves.toBe('first')

    const second = conn.next(50)
    const third = conn.next(50)
    socket.emit('data', Buffer.concat([serverTextFrame('second'), serverTextFrame('third')]))

    await expect(second).resolves.toBe('second')
    await expect(third).resolves.toBe('third')
  })
})
