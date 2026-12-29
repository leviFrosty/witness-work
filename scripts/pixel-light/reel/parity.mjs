import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { buildSync } from 'esbuild'
import { capture } from './capture.mjs'
import { frameCount, layers, loadArt } from './scenes.mjs'

const { art } = loadArt(process.cwd())
const { shots, directory, width, height } = capture(false)
const bundle = buildSync({
  stdin: {
    contents: `export { createPipeline } from './modules/pixel-light/web/pipeline'; export { RoomUniforms } from './modules/pixel-light/climate'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  globalName: 'renderer',
  write: false,
})

function webFrame({ packed, settings, fallback }) {
  const canvas = globalThis.document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false })
  if (!gl) throw new Error('WebGL2 unavailable')
  if (fallback) {
    const extension = gl.getExtension.bind(gl)
    gl.getExtension = (name) =>
      name.startsWith('EXT_color_buffer') ? null : extension(name)
  } else if (!gl.getExtension('EXT_color_buffer_float')) {
    throw new Error('Float transport unavailable')
  }
  const pipeline = globalThis.renderer.createPipeline(gl)
  const bytes = Uint8Array.from(atob(packed), (value) => value.charCodeAt(0))
  const size = bytes.length / 11
  const planes = (first, last) => bytes.subarray(first * size, last * size)
  const mask = new Uint8Array(2 * size)
  mask.set(planes(4, 5))
  mask.set(planes(10, 11), size)
  const optics = planes(6, 10)
  pipeline.submit(planes(0, 4), mask, planes(5, 6), optics)
  const uniforms = new globalThis.renderer.RoomUniforms().sample(
    settings,
    2,
    0,
    mask,
    optics
  )
  uniforms[3] = settings.start
  pipeline.draw(uniforms)
  const pixels = new Uint8Array(canvas.width * canvas.height * 4)
  gl.readPixels(
    0,
    0,
    canvas.width,
    canvas.height,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixels
  )
  if (gl.getError() !== gl.NO_ERROR) throw new Error('Readback failed')
  pipeline.dispose()
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  let encoded = ''
  for (let start = 0; start < pixels.length; start += 8192)
    encoded += String.fromCharCode(...pixels.subarray(start, start + 8192))
  return {
    encoded: btoa(encoded),
    uniforms: [...new Uint8Array(uniforms.buffer)],
  }
}

function vulkanRenderer() {
  const sdk = process.env.ANDROID_HOME
  assert(sdk, 'Set ANDROID_HOME before running --vulkan')
  const ndk = process.env.ANDROID_NDK_HOME ?? `${sdk}/ndk/27.1.12297006`
  const loader = `${sdk}/emulator/lib64/vulkan`
  const source = 'modules/pixel-light/android/src/main/cpp'
  const build = resolve('.verify/lighting-vulkan')
  const tools = `${sdk}/cmake/3.22.1/bin`
  execFileSync(`${tools}/cmake`, [
    '-S',
    'modules/pixel-light/android',
    '-B',
    build,
    '-G',
    'Ninja',
    `-DCMAKE_MAKE_PROGRAM=${tools}/ninja`,
    `-DCMAKE_TOOLCHAIN_FILE=${ndk}/build/cmake/android.toolchain.cmake`,
    '-DANDROID_ABI=arm64-v8a',
    '-DANDROID_PLATFORM=android-26',
    '-DCMAKE_BUILD_TYPE=Release',
  ])
  execFileSync(`${tools}/cmake`, ['--build', build, '-j', '2'])
  const binary = `${build}/capture`
  const library = `${build}/libvulkan.1.dylib`
  if (!existsSync(library)) symlinkSync(`${loader}/libvulkan.dylib`, library)
  execFileSync('clang++', [
    '-std=c++17',
    '-DVK_USE_PLATFORM_ANDROID_KHR',
    '-idirafter',
    `${ndk}/toolchains/llvm/prebuilt/darwin-x86_64/sysroot/usr/include`,
    `-I${build}`,
    `-I${source}`,
    `-Wl,-rpath,${build}`,
    library,
    `${source}/RoomPipelines.cpp`,
    'scripts/pixel-light/reel/vulkan.cpp',
    '-o',
    binary,
  ])
  return (frame, uniforms) => {
    const size = frame.length / 11
    const mask = Buffer.alloc(2 * size)
    for (let index = 0; index < size; index++) {
      mask[index * 2] = frame[4 * size + index]
      mask[index * 2 + 1] = frame[10 * size + index]
    }
    const input = Buffer.concat([
      Buffer.from(uniforms),
      frame.subarray(0, 4 * size),
      mask,
      frame.subarray(5 * size, 10 * size),
    ])
    return execFileSync(binary, [], {
      input,
      timeout: 60000,
      env: {
        ...process.env,
        VK_DRIVER_FILES: `${loader}/vk_swiftshader_icd.json`,
      },
    })
  }
}

function compare(metal, actual, bottomUp, label) {
  assert.equal(actual.length, width * height * 4)
  const errors = []
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const top = 4 * (row * width + column)
      const offset = bottomUp ? 4 * ((height - row - 1) * width + column) : top
      for (let channel = 0; channel < 3; channel++)
        errors.push(
          Math.abs(metal[top + 2 - channel] - actual[offset + channel])
        )
    }
  }
  errors.sort((left, right) => left - right)
  const mean = errors.reduce((sum, value) => sum + value, 0) / errors.length
  const p95 = errors[Math.floor(errors.length * 0.95)]
  console.log(label, { mean, p95 })
  assert(mean < 2 && p95 < 8, `${label}: renderer mismatch`)
}

const vulkan = process.argv.includes('--vulkan') && vulkanRenderer()
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  for (const shot of shots) {
    if (!['candle', 'shafts', 'cottage', 'aurora'].includes(shot.name)) continue
    const { lamp, season, mode, openFlame, start, hour } = shot.settings
    const [lampX, lampY, flame, lampHeight] = lamp
    const settings = {
      ...art.lampProfile(shot.scene.room.lamp),
      lampX,
      lampY,
      flame,
      lampHeight,
      openFlame,
      season,
      start,
      weather: mode,
      time: 'live',
      effects: 8191,
      debug: 0,
      still: false,
    }
    await page.clock.setFixedTime(new Date(1767225600000 + hour * 3600000))
    const frames = layers(art, shot, false)
    const first = frames.subarray(0, frames.length / frameCount)
    const packed = first.toString('base64')
    const metal = readFileSync(`${directory}/${shot.name}.bgra`)
    for (const fallback of [false, true]) {
      const { encoded, uniforms } = await page.evaluate(webFrame, {
        packed,
        settings,
        fallback,
      })
      const label = `${shot.name} WebGL ${fallback ? 'RGBA8' : 'RGBA16F'}`
      compare(metal, Buffer.from(encoded, 'base64'), true, label)
      if (vulkan && !fallback)
        compare(metal, vulkan(first, uniforms), false, `${shot.name} Vulkan`)
    }
  }
} finally {
  await browser.close()
}
