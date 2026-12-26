import { describe, expect, it, vi } from 'vitest'
import { SSE_HEARTBEAT, createSseWriter } from './sse'

const read = async (stream: ReadableStream<Uint8Array>) => new Response(stream).text()

describe('createSseWriter', () => {
  it('sends a comment heartbeat on its interval until closed', async () => {
    let tick: (() => void) | null = null
    const clearInterval = vi.fn()
    const writer = createSseWriter({
      setInterval: ((fn: () => void, ms: number) => {
        expect(ms).toBe(15_000)
        tick = fn
        return 1
      }) as never,
      clearInterval: clearInterval as never,
    })
    const text = read(writer.readable)
    writer.startHeartbeat()
    writer.startHeartbeat()
    tick!()
    void writer.send({ type: 'start' } as never)
    tick!()
    await writer.close()
    expect(clearInterval).toHaveBeenCalledWith(1)
    expect(await text).toBe(`${SSE_HEARTBEAT}event: start\ndata: {"type":"start"}\n\n${SSE_HEARTBEAT}`)
  })

  it('reports a gone client once and stops writing', async () => {
    const onClosed = vi.fn()
    const writer = createSseWriter({ onClosed })
    await writer.readable.cancel()
    expect(await writer.send({ type: 'start' } as never)).toBe(false)
    expect(await writer.send({ type: 'start' } as never)).toBe(false)
    expect(writer.closed).toBe(true)
    expect(onClosed).toHaveBeenCalledTimes(1)
    await writer.close()
  })
})
