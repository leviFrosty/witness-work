import { roomShaders } from '../shaders'

const width = 180
const height = 100
const shadows = 1
const bounce = 4
const occlusion = 32
const emission = 256
const cachedEffects = shadows | bounce | occlusion | emission
const lampXY = [0, 1]
const skyYW = [5, 7]
const lampHeight = 13
const rearWall = 24
const geometry = [...lampXY, ...skyYW, lampHeight, rearWall]
const samplers = [
  'art',
  'surface',
  'relief',
  'optics',
  'shadows',
  'directMap',
  'bounceMap',
]

function allocated<Resource>(resource: Resource | null) {
  if (!resource) throw new Error('WebGL allocation failed')
  return resource
}

function check(gl: WebGL2RenderingContext) {
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)
    throw new Error('WebGL rendering failed')
}

function programs(gl: WebGL2RenderingContext) {
  const sources = roomShaders(false)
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

function texture(gl: WebGL2RenderingContext, unit: number, single: boolean) {
  const image = allocated(gl.createTexture())
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, image)
  gl.texStorage2D(gl.TEXTURE_2D, 1, single ? gl.R8 : gl.RGBA8, width, height)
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

function snapshot(previous: Uint8Array | undefined, bytes: Uint8Array) {
  if (!previous) return bytes.slice()
  for (let index = 0; index < bytes.length; index++) {
    if (previous[index] !== bytes[index]) return bytes.slice()
  }
  return previous
}

export function createPipeline(gl: WebGL2RenderingContext) {
  gl.disable(gl.DITHER)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  const passes = programs(gl)
  const light = allocated(gl.createBuffer())
  const previous = new Float32Array(36)
  const previousFlags = new Uint32Array(previous.buffer, 64, 2)
  gl.bindBuffer(gl.UNIFORM_BUFFER, light)
  gl.bufferData(gl.UNIFORM_BUFFER, previous.byteLength, gl.DYNAMIC_DRAW)
  gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, light)
  const images = samplers.map((_, index) =>
    texture(gl, index + 1, index === 1 || index === 2)
  )
  const targets = images.slice(4).map((image) => target(gl, image))
  check(gl)

  const inputs: Uint8Array[] = []
  let firstPass = 0
  function submit(...maps: Uint8Array[]) {
    maps.forEach((bytes, index) => {
      const single = index === 1 || index === 2
      if (bytes.byteLength !== width * height * (single ? 1 : 4))
        throw new Error('Incorrect room map size')
      const next = snapshot(inputs[index], bytes)
      if (next === inputs[index]) return
      inputs[index] = next
      firstPass = index === 0 ? Math.min(firstPass, 1) : 0
      gl.activeTexture(gl.TEXTURE0 + index + 1)
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        width,
        height,
        single ? gl.RED : gl.RGBA,
        gl.UNSIGNED_BYTE,
        next
      )
    })
  }

  function draw(uniforms: Float32Array) {
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, uniforms)
    const [tier, effects] = new Uint32Array(
      uniforms.buffer,
      uniforms.byteOffset + 64,
      2
    )
    if (
      tier !== previousFlags[0] ||
      ((effects ^ previousFlags[1]) & cachedEffects) !== 0 ||
      uniforms[2] > 0 !== previous[2] > 0 ||
      geometry.some((index) => uniforms[index] !== previous[index])
    )
      firstPass = 0
    if (firstPass < targets.length) {
      previous.set(uniforms)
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
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    }
    gl.useProgram(passes[3])
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (firstPass < targets.length) check(gl)
    firstPass = targets.length
  }

  function dispose() {
    gl.useProgram(null)
    for (const program of passes) gl.deleteProgram(program)
    for (const buffer of targets) gl.deleteFramebuffer(buffer)
    for (const image of images) gl.deleteTexture(image)
    gl.deleteBuffer(light)
  }

  return { submit, draw, dispose, inputs }
}
