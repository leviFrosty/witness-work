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

  const setupWindowWithContext = (AudioContextCtor: unknown) => {
    const listeners = new Map<string, EventListener>()
    const removeEventListener = vi.fn((type: string) => {
      listeners.delete(type)
    })
    Object.defineProperty(globalThis, 'window', {
      value: {
        AudioContext: AudioContextCtor,
        addEventListener: vi.fn((type: string, fn: EventListener) => {
          listeners.set(type, fn)
        }),
        removeEventListener,
      },
      configurable: true,
      writable: true,
    })
    return { listeners, removeEventListener }
  }

  it('removes gesture listeners after async resume transitions context to running', async () => {
    let resolveResume!: () => void
    const resume = vi.fn<() => Promise<void>>()
    class FakeAudioContext {
      state = 'suspended'
      resume = resume.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            resolveResume = () => {
              this.state = 'running'
              resolve()
            }
          })
      )
    }

    const { listeners, removeEventListener } =
      setupWindowWithContext(FakeAudioContext)

    await import('./index.web')
    expect([...listeners.keys()]).toEqual([
      'pointerdown',
      'keydown',
      'touchstart',
    ])

    listeners.get('pointerdown')?.(new Event('pointerdown'))
    expect(resume).toHaveBeenCalledTimes(1)
    expect(removeEventListener).not.toHaveBeenCalled()

    resolveResume()
    await Promise.resolve()
    await Promise.resolve()

    expect(removeEventListener).toHaveBeenCalledTimes(3)
    expect(listeners.size).toBe(0)
  })

  it('keeps gesture listeners attached when resume fails or stays suspended', async () => {
    let shouldReject = true
    const resume = vi.fn(() =>
      shouldReject ? Promise.reject(new Error('blocked')) : Promise.resolve()
    )
    class FakeAudioContext {
      state = 'suspended'
      resume = resume
    }

    const { listeners, removeEventListener } =
      setupWindowWithContext(FakeAudioContext)

    await import('./index.web')
    listeners.get('keydown')?.(new Event('keydown'))
    await Promise.resolve()
    await Promise.resolve()

    expect(removeEventListener).not.toHaveBeenCalled()
    expect(listeners.size).toBe(3)

    shouldReject = false
    listeners.get('touchstart')?.(new Event('touchstart'))
    await Promise.resolve()
    await Promise.resolve()

    expect(resume).toHaveBeenCalledTimes(2)
    expect(removeEventListener).not.toHaveBeenCalled()
    expect(listeners.size).toBe(3)
  })

  it('removes gesture listeners immediately when context is already running', async () => {
    const resume = vi.fn(() => Promise.resolve())
    class FakeAudioContext {
      state = 'running'
      resume = resume
    }

    const { listeners, removeEventListener } =
      setupWindowWithContext(FakeAudioContext)

    await import('./index.web')
    listeners.get('pointerdown')?.(new Event('pointerdown'))

    expect(resume).not.toHaveBeenCalled()
    expect(removeEventListener).toHaveBeenCalledTimes(3)
    expect(listeners.size).toBe(0)
  })
})
