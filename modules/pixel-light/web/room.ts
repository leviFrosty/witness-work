import { RoomUniforms } from '../climate'
import type { LightHandle, Props } from '../types'
import { Cadence } from './cadence'
import { createPipeline } from './pipeline'
import { gpuTimer } from './timer'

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

  let props = initial
  let cadence = new Cadence(props.settings.profile, props.settings.limit)
  let climate = new RoomUniforms()
  let request: number | undefined
  let stopped = false

  function cancel() {
    if (request !== undefined) cancelAnimationFrame(request)
    request = undefined
  }

  function dispose() {
    if (stopped) return
    stopped = true
    cancel()
    canvas.removeEventListener('webglcontextlost', fail)
    document.removeEventListener('visibilitychange', refresh)
    timer?.dispose()
    pipeline.dispose()
    release?.loseContext()
  }

  function fail() {
    if (stopped) return
    dispose()
    props.onUnavailable()
  }

  function draw(now: number) {
    request = undefined
    const { settings } = props
    if (stopped || !settings.active || document.hidden) return
    try {
      if (settings.still || cadence.due(now)) {
        const uniforms = climate.sample(
          settings,
          cadence.tier,
          now / 1000,
          pipeline.inputs[1],
          pipeline.inputs[3]
        )
        const measure =
          !settings.still &&
          (settings.diagnostics || settings.profile === 'auto')
        const gpu = measure ? timer?.begin() : undefined
        pipeline.draw(uniforms)
        if (measure) timer?.end()
        if (!settings.still)
          cadence.record(
            now,
            gpu,
            settings.diagnostics ? props.onStats : undefined
          )
      }
      if (!settings.still) refresh()
    } catch {
      fail()
    }
  }

  function refresh() {
    if (stopped || !pipeline.inputs.length) return
    const { active, profile, limit } = props.settings
    if (!active || document.hidden) {
      cancel()
      pipeline.resetHistory()
      climate = new RoomUniforms()
      cadence = new Cadence(profile, limit)
    } else if (request === undefined) request = requestAnimationFrame(draw)
  }

  function configure(next: Props) {
    const { profile, limit, still } = next.settings
    if (
      profile !== props.settings.profile ||
      limit !== props.settings.limit ||
      still !== props.settings.still
    )
      cadence = new Cadence(profile, limit)
    props = next
    refresh()
  }

  function submit(...maps: Parameters<LightHandle['submit']>) {
    if (stopped) return
    try {
      pipeline.submit(...maps)
      refresh()
    } catch {
      fail()
    }
  }

  canvas.addEventListener('webglcontextlost', fail)
  document.addEventListener('visibilitychange', refresh)
  return { submit, configure, dispose }
}
