const GESTURES = ['pointerdown', 'keydown', 'touchstart'] as const
const GESTURE_OPTIONS = { capture: true, passive: true } as const

type AudioContextCtor = typeof AudioContext

const audioContextCtor = (): AudioContextCtor | null => {
  if (typeof window === 'undefined') return null
  const win = window as unknown as {
    AudioContext?: AudioContextCtor
    webkitAudioContext?: AudioContextCtor
  }
  return win.AudioContext ?? win.webkitAudioContext ?? null
}

let context: AudioContext | null = null
let gestureWired = false
const buffers = new Map<string, AudioBuffer>()

const getContext = (): AudioContext | null => {
  if (context && context.state !== 'closed') return context
  const Ctor = audioContextCtor()
  if (!Ctor) return null
  try {
    context = new Ctor()
  } catch {
    return null
  }
  return context
}

const wireGestureUnlock = () => {
  if (gestureWired || typeof window === 'undefined' || !audioContextCtor())
    return
  gestureWired = true
  const removeListeners = () => {
    for (const type of GESTURES)
      window.removeEventListener(type, unlock, GESTURE_OPTIONS)
  }
  const unlock = () => {
    const ctx = getContext()
    if (!ctx) return
    if (ctx.state === 'running') {
      removeListeners()
      return
    }
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') removeListeners()
        })
        .catch(() => {})
    }
  }
  for (const type of GESTURES)
    window.addEventListener(type, unlock, GESTURE_OPTIONS)
}

wireGestureUnlock()

export const soundEffectsAvailable = () => audioContextCtor() !== null

export const loadSoundEffect = async (
  key: string,
  uri: string
): Promise<boolean> => {
  if (buffers.has(key)) return true
  const ctx = getContext()
  if (!ctx || !uri) return false
  try {
    const response = await fetch(uri)
    if (!response.ok) return false
    const data = await response.arrayBuffer()
    const decoded = await ctx.decodeAudioData(data)
    buffers.set(key, decoded)
    return true
  } catch {
    return false
  }
}

export const playSoundEffect = (key: string, rate: number, volume: number) => {
  const buffer = buffers.get(key)
  if (!buffer) return
  const ctx = getContext()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {})
  }
  try {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.playbackRate.value = Math.min(4, Math.max(0.25, rate))
    const gain = ctx.createGain()
    gain.gain.value = Math.min(1, Math.max(0, volume))
    source.connect(gain)
    gain.connect(ctx.destination)
    source.onended = () => {
      try {
        source.disconnect()
        gain.disconnect()
      } catch {}
    }
    source.start(0)
  } catch {}
}
