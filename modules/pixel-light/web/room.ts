import { RoomUniforms } from '../climate'
import type { LightHandle, Props } from '../types'
import { Cadence } from './cadence'
import { createPipeline } from './pipeline'
import { gpuTimer } from './timer'

let sharedAutoTier = 2

export function createRoom(canvas: HTMLCanvasElement, initial: Props) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
  })
  if (!gl) throw new Error('WebGL2 unavailable')
  const release = gl.getExtension('WEBGL_lose_context')
  let pipeline: ReturnType<typeof createPipeline>
  let timer: ReturnType<typeof gpuTimer>
  try {
    pipeline = createPipeline(gl)
    timer = gpuTimer(gl)
  } catch (error) {
    release?.loseContext()
    throw error
  }

  const makeCadence = (profile: string, limit: number) =>
    new Cadence(profile, limit, sharedAutoTier, 1500)

  let props = initial
  let cadence = makeCadence(props.settings.profile, props.settings.limit)
  const climate = new RoomUniforms()
  let request: number | undefined
  let stopped = false
  let drawn = false

  function cancel() {
    if (request !== undefined) cancelAnimationFrame(request)
    request = undefined
  }

  function onVisibility() {
    refresh()
  }

  function dispose() {
    if (stopped) return
    stopped = true
    cancel()
    canvas.removeEventListener('webglcontextlost', fail)
    document.removeEventListener('visibilitychange', onVisibility)
    timer?.dispose()
    pipeline.dispose()
    release?.loseContext()
  }

  function fail() {
    if (stopped) return
    dispose()
    props.onUnavailable()
  }

  function paint(now: number, measureCadence: boolean) {
    const { settings } = props
    const uniforms = climate.sample(
      settings,
      cadence.tier,
      now / 1000,
      pipeline.inputs[1],
      pipeline.inputs[3]
    )
    const measure =
      measureCadence &&
      !settings.still &&
      (settings.diagnostics || settings.profile === 'auto')
    const gpu = measure ? timer?.begin() : undefined
    pipeline.draw(uniforms)
    drawn = true
    if (measure) timer?.end()
    if (measureCadence && !settings.still) {
      cadence.record(now, gpu, settings.diagnostics ? props.onStats : undefined)
      if (settings.profile === 'auto') sharedAutoTier = cadence.tier
    }
  }

  function draw(now: number) {
    request = undefined
    const { settings } = props
    if (stopped || !settings.active || document.hidden) return
    try {
      if (settings.still || cadence.due(now)) paint(now, true)
      if (!settings.still) refresh()
    } catch {
      fail()
    }
  }

  function refresh(drawOnce = false) {
    if (stopped || !pipeline.inputs.length) return
    const { active, profile, limit, still } = props.settings
    if (!active || document.hidden) {
      cancel()
      pipeline.resetHistory()
      cadence = makeCadence(profile, limit)
      if (drawOnce && !document.hidden) {
        try {
          paint(performance.now(), false)
        } catch {
          fail()
        }
      }
      return
    }
    if (!drawn || still) {
      try {
        paint(performance.now(), false)
      } catch {
        fail()
        return
      }
    }
    if (!still && request === undefined) request = requestAnimationFrame(draw)
  }

  function configure(next: Props) {
    const prev = props.settings
    const { profile, limit, still } = next.settings
    const appearanceChanged =
      prev.time !== next.settings.time ||
      prev.season !== next.settings.season ||
      prev.weather !== next.settings.weather ||
      prev.still !== still ||
      prev.lampX !== next.settings.lampX ||
      prev.lampY !== next.settings.lampY ||
      prev.lampHeight !== next.settings.lampHeight ||
      prev.flame !== next.settings.flame ||
      prev.openFlame !== next.settings.openFlame ||
      prev.effects !== next.settings.effects ||
      prev.debug !== next.settings.debug ||
      prev.profile !== profile
    if (
      profile !== prev.profile ||
      limit !== prev.limit ||
      still !== prev.still
    )
      cadence = makeCadence(profile, limit)
    props = next
    refresh(appearanceChanged || !drawn)
  }

  function submit(...maps: Parameters<LightHandle['submit']>) {
    if (stopped) return
    try {
      pipeline.submit(...maps)
      refresh(true)
    } catch {
      fail()
    }
  }

  canvas.addEventListener('webglcontextlost', fail)
  document.addEventListener('visibilitychange', onVisibility)
  return { submit, configure, dispose }
}
