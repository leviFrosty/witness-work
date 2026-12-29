import { roomShaders } from '../shaders'
import { height, RoomMaps, width } from './maps'

const cropWidth = 146
const cropHeight = 90
const shadows = 1
const bounce = 4
const occlusion = 32
const emission = 256
const cachedEffects = shadows | bounce | occlusion | emission
const lampXY = [0, 1]
const skyYW = [5, 7]
const lampHeight = 13
const rearWall = 24
const sourceRadius = 25
const beam = 26
const geometry = [...lampXY, ...skyYW, lampHeight, rearWall, sourceRadius, beam]
const samplers = [
  'art',
  'surface',
  'relief',
  'optics',
  'shadows',
  'directMap',
  'bounceMap',
  'historyMap',
]
const historyUnit = samplers.indexOf('historyMap') + 1

function allocated<Resource>(resource: Resource | null) {
  if (!resource) throw new Error('WebGL allocation failed')
  return resource
}

function check(gl: WebGL2RenderingContext) {
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
    throw new Error('WebGL rendering failed')
}

function programs(gl: WebGL2RenderingContext, floatTransport: boolean) {
  const sources = roomShaders(false, floatTransport)
  const compile = (type: number, source: string) => {
    const shader = allocated(gl.createShader(type))
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    return shader
  }
  const vertex = compile(gl.VERTEX_SHADER, sources.vertex)
  const passes = [sources.shadow, sources.direct, sources.bounce, sources.final]
  const linked = passes.map((source) => {
    const fragment = compile(gl.FRAGMENT_SHADER, source)
    const program = allocated(gl.createProgram())
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    gl.deleteShader(fragment)
    return program
  })
  gl.deleteShader(vertex)
  for (const program of linked) {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) || 'WebGL link failed')
    gl.useProgram(program)
    const block = gl.getUniformBlockIndex(program, 'Light')
    if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(program, block, 0)
    samplers.forEach((name, index) => {
      const location = gl.getUniformLocation(program, name)
      if (location !== null) gl.uniform1i(location, index + 1)
    })
  }
  return linked
}

function texture(
  gl: WebGL2RenderingContext,
  unit: number,
  format: number,
  columns = width,
  rows = height
) {
  const image = allocated(gl.createTexture())
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, image)
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, columns, rows)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return image
}

function target(gl: WebGL2RenderingContext, image: WebGLTexture) {
  const buffer = allocated(gl.createFramebuffer())
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer)
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    image,
    0
  )
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw new Error('Incomplete room framebuffer')
  return buffer
}

export function createPipeline(gl: WebGL2RenderingContext) {
  gl.disable(gl.DITHER)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const floatTransport = Boolean(
    gl.getExtension('EXT_color_buffer_float') ||
      gl.getExtension('EXT_color_buffer_half_float')
  )
  const passes = programs(gl, floatTransport)
  const light = allocated(gl.createBuffer())
  const previous = new Float32Array(36)
  const previousFlags = new Uint32Array(previous.buffer, 64, 4)
  gl.bindBuffer(gl.UNIFORM_BUFFER, light)
  gl.bufferData(gl.UNIFORM_BUFFER, previous.byteLength, gl.DYNAMIC_DRAW)
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, light)
  const precision = floatTransport ? gl.RGBA16F : gl.RGBA8
  const formats = [gl.RGBA, gl.RG, gl.RED, gl.RGBA]
  const images = [
    gl.RGBA8,
    gl.RG8,
    gl.R8,
    gl.RGBA8,
    precision,
    precision,
    precision,
  ].map((format, index) => texture(gl, index + 1, format))
  const targets = images.slice(4).map((image) => target(gl, image))
  const history = [0, 1].map(() => {
    const image = texture(
      gl,
      historyUnit,
      precision,
      2 * cropWidth,
      2 * cropHeight
    )
    return { image, buffer: target(gl, image) }
  })
  check(gl)

  const scene = new RoomMaps()
  let firstPass = 0
  let read = 0
  let valid = false
  function submit(...maps: Uint8Array[]) {
    maps.forEach((bytes, index) => {
      const update = scene.update(index, bytes)
      if (!update) return
      valid = false
      const affected = update.geometryChanged ? 0 : index === 0 ? 2 : 1
      firstPass = Math.min(firstPass, affected)
      gl.activeTexture(gl.TEXTURE0 + index + 1)
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        update.start,
        width,
        update.end - update.start,
        formats[index],
        gl.UNSIGNED_BYTE,
        update.data
      )
    })
  }

  function draw(uniforms: Float32Array) {
    const [tier, effects, , debug] = new Uint32Array(
      uniforms.buffer,
      uniforms.byteOffset + 64,
      4
    )
    if (
      tier !== previousFlags[0] ||
      ((effects ^ previousFlags[1]) & cachedEffects) !== 0 ||
      uniforms[2] > 0 !== previous[2] > 0 ||
      geometry.some((index) => uniforms[index] !== previous[index])
    ) {
      firstPass = 0
      valid = false
    }
    const live = tier > 0 && debug === 0 && uniforms[3] > 0
    const elapsed = uniforms[3] - previous[3]
    const reuse =
      live &&
      valid &&
      effects === previousFlags[1] &&
      elapsed > 0 &&
      elapsed <= 0.11
    previous.set(uniforms)
    previousFlags[2] = Number(reuse)
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, previous)
    const scale = tier === 2 ? 2 : 1
    const columns = cropWidth * scale
    const rows = cropHeight * scale
    if (gl.canvas.width !== columns || gl.canvas.height !== rows) {
      gl.canvas.width = columns
      gl.canvas.height = rows
    }
    if (firstPass < targets.length) {
      const count =
        tier && effects & bounce ? 3 : effects & (shadows | occlusion) ? 1 : 0
      gl.viewport(0, 0, width, height)
      for (let pass = firstPass; pass < count; pass++) {
        gl.activeTexture(gl.TEXTURE0 + 5 + pass)
        gl.bindTexture(gl.TEXTURE_2D, null)
        gl.bindFramebuffer(gl.FRAMEBUFFER, targets[pass])
        gl.useProgram(passes[pass])
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.bindTexture(gl.TEXTURE_2D, images[4 + pass])
      }
    }
    gl.viewport(0, 0, columns, rows)
    gl.activeTexture(gl.TEXTURE0 + historyUnit)
    gl.bindTexture(gl.TEXTURE_2D, history[read].image)
    gl.bindFramebuffer(gl.FRAMEBUFFER, live ? history[1 - read].buffer : null)
    gl.useProgram(passes[3])
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (live) {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
      gl.blitFramebuffer(
        0,
        0,
        columns,
        rows,
        0,
        0,
        columns,
        rows,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST
      )
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
      read = 1 - read
    }
    valid = live
    if (firstPass < targets.length) check(gl)
    firstPass = targets.length
  }

  function dispose() {
    gl.useProgram(null)
    for (const program of passes) gl.deleteProgram(program)
    for (const buffer of targets) gl.deleteFramebuffer(buffer)
    for (const image of images) gl.deleteTexture(image)
    for (const { image, buffer } of history) {
      gl.deleteFramebuffer(buffer)
      gl.deleteTexture(image)
    }
    gl.deleteBuffer(light)
  }

  function resetHistory() {
    valid = false
  }

  return { submit, draw, dispose, resetHistory, inputs: scene.inputs }
}
