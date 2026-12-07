import { afterEach, describe, expect, it, vi } from 'vitest'

describe('web sound-effects', () => {
  const originalWindow = globalThis.window
  const originalFetch = globalThis.fetch

  afterEach(() => {
    vi.resetModules()
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    })
    globalThis.fetch = originalFetch
  })

  it('reports unavailable when AudioContext is absent', async () => {
    Object.defineProperty(globalThis, 'window', {
      value: {},
      configurable: true,
      writable: true,
    })
    const mod = await import('./index.web')
    expect(mod.soundEffectsAvailable()).toBe(false)
    expect(await mod.loadSoundEffect('hit', '/hit.mp3')).toBe(false)
  })

  it('decodes buffers and schedules pitched buffer sources with gain', async () => {
    const start = vi.fn()
    const sourceConnect = vi.fn()
    const gainConnect = vi.fn()
    const resume = vi.fn(() => Promise.resolve())
    const source = {
      buffer: null as unknown,
      playbackRate: { value: 1 },
      connect: sourceConnect,
      disconnect: vi.fn(),
      start,
      onended: null as (() => void) | null,
    }
    const gain = {
      gain: { value: 1 },
      connect: gainConnect,
      disconnect: vi.fn(),
    }
    const destination = { id: 'dest' }
    const decoded = { duration: 0.2 }

    class FakeAudioContext {
      state = 'suspended'
      destination = destination
      resume = resume
      decodeAudioData = vi.fn(async () => decoded)
      createBufferSource = vi.fn(() => source)
      createGain = vi.fn(() => gain)
    }

    const listeners: Record<string, () => void> = {}
    Object.defineProperty(globalThis, 'window', {
      value: {
        AudioContext: FakeAudioContext,
        addEventListener: vi.fn((type: string, fn: () => void) => {
          listeners[type] = fn
        }),
        removeEventListener: vi.fn(),
      },
      configurable: true,
      writable: true,
    })
    globalThis.fetch = vi.fn(
      async () =>
        ({
          ok: true,
          arrayBuffer: async () => new ArrayBuffer(8),
        }) as unknown as Response
    )

    const mod = await import('./index.web')
    expect(mod.soundEffectsAvailable()).toBe(true)

    listeners.pointerdown?.()
    expect(resume).toHaveBeenCalled()

    expect(await mod.loadSoundEffect('sig-hit', '/assets/hit.mp3')).toBe(true)
    mod.playSoundEffect('sig-hit', 1.5, 0.75)

    expect(source.buffer).toBe(decoded)
    expect(source.playbackRate.value).toBe(1.5)
    expect(gain.gain.value).toBe(0.75)
    expect(sourceConnect).toHaveBeenCalledWith(gain)
    expect(gainConnect).toHaveBeenCalledWith(destination)
    expect(start).toHaveBeenCalledWith(0)

    source.onended?.()
    expect(source.disconnect).toHaveBeenCalled()
    expect(gain.disconnect).toHaveBeenCalled()
  })
})
