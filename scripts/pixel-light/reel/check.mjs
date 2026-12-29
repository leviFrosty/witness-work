import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { output } from './capture.mjs'
import {
  fps,
  frameCount,
  layers,
  loadArt,
  makeShots,
  viewport,
} from './scenes.mjs'

const { art } = loadArt(process.cwd())
const shots = makeShots(art)
const [left, top, columns, rows] = viewport
const width = columns * 2
const height = rows * 2
const frameBytes = width * height * 4
const all = 8191
const shafts = 2
const emission = 256
const mist = 512
const video = process.argv.includes('--video')
const panels = {
  candle: { 'Lamp light': 14, Bloom: 12, 'Volume scattering': 9 },
  shafts: { 'Window light': 13, 'Direct light': 7, 'Air density': 8 },
  buddies: { Surfaces: 1, 'Layered depth': 10, Normals: 11 },
  carousel: { 'Light sources': 4, 'Emitted radiance': 6, 'Bounce light': 15 },
  aurora: { 'Lighting difference': 2, 'Ambient occlusion': 3, 'Rim light': 5 },
}

mkdirSync(output, { recursive: true })
const scratch = mkdtempSync(`${output}/check-`)
const binary = `${scratch}/capture`

function renderer(shot) {
  const packed = layers(art, shot, false)
  const stride = packed.length / frameCount
  const settings = {
    ...shot.settings,
    ...art.lampProfile(shot.scene.room.lamp),
    firstFrame: fps,
  }
  return (debug = 0, options = {}, count = 1) => {
    const params = { ...settings, debug, ...options }
    const start = params.firstFrame * stride
    const input = packed.subarray(start, start + count * stride)
    const size =
      count * ((params.tier ?? 2) === 2 ? frameBytes : frameBytes / 4)
    const path = `${scratch}/layers.bin`
    writeFileSync(path, input)
    const descriptor = openSync(path, 'r')
    try {
      const frames = execFileSync(binary, [JSON.stringify(params)], {
        stdio: [descriptor, 'pipe', 'inherit'],
        maxBuffer: size + frameBytes,
        timeout: 60000,
      })
      assert.equal(frames.length, size, shot.name)
      return frames
    } finally {
      closeSync(descriptor)
    }
  }
}

function litPixels(frame) {
  let lit = 0
  for (let offset = 0; offset < frame.length; offset += 4) {
    if (frame[offset] || frame[offset + 1] || frame[offset + 2]) lit++
  }
  return lit
}

function redDelta(on, off, lamp) {
  const changes = []
  for (let pixel = 0; pixel < width * height; pixel++) {
    const col = left + ((pixel % width) + 0.5) / 2
    const row = top + (Math.floor(pixel / width) + 0.5) / 2
    if (lamp && Math.hypot(col - lamp[0], row - lamp[1]) > 20) continue
    const red = pixel * 4 + 2
    changes.push(on[red] - off[red])
  }
  changes.sort((first, second) => first - second)
  const middle = Math.floor(changes.length / 2)
  return {
    median: (changes[middle] + changes.at(-middle - 1)) / 2,
    peak: changes.at(-1),
    brighter: changes.filter((delta) => delta > 0).length,
    samples: changes.length,
  }
}

function checkEffects(shot, render, scene) {
  const { name, settings } = shot
  const lit = litPixels(render(14))
  assert.equal(lit > 0, shot.scene.lampLevel > 0, `${name}: lamp light`)
  if (name === 'candle' || name === 'golden-candle') {
    const off = render(0, { effects: all & ~mist })
    const delta = redDelta(scene, off, settings.lamp)
    console.log(`${name}: mist, red Δ within 20 logical px`, delta)
    assert(delta.median >= 3 && delta.peak > 10, `${name}: weak local mist`)
    assert.equal(litPixels(render(8, { effects: all & ~mist })), 0)
  }
  if (name === 'shafts') {
    const off = render(0, { effects: all & ~shafts })
    const delta = redDelta(scene, off)
    console.log('Daylight shafts: whole-frame red Δ', delta)
    assert(delta.peak > 1 && delta.brighter > 100, 'Missing daylight shafts')
  }
  if (name === 'candle') {
    for (const tier of [0, 1, 2]) {
      const still = render(0, { tier, still: true })
      assert(litPixels(still) > 0, `Blank still at tier ${tier}`)
      const later = render(0, { tier, still: true, start: settings.start + 2 })
      assert(still.equals(later), `Still responds to clock at tier ${tier}`)
      assert(!still.equals(render(0, { tier })), 'No motion on candle')
    }
    console.log('Low, medium, high: repeatable stills distinct from live')
  }
  if (
    ['cottage', 'carousel', 'dome', 'campfire', 'aurora', 'meadow'].includes(
      name
    )
  ) {
    const radiance = litPixels(render(6))
    const disabled = litPixels(render(6, { effects: all & ~emission }))
    console.log(`${name}: radiance ${radiance} px, disabled ${disabled} px`)
    assert(radiance > 0 && disabled === 0, `${name}: emission toggle`)
  }
}

function goldenCandle() {
  const shot = structuredClone(shots.find(({ name }) => name === 'golden-hour'))
  shot.name = 'golden-candle'
  const { room, lampLevel } = shot.scene
  room.lamp = 'candle'
  room.wallPattern = 'plain'
  shot.settings.start = 19
  shot.settings.openFlame = true
  shot.settings.lamp = [
    ...art.lampLightOrigin(room.lamp, lampLevel),
    lampLevel / 5,
    art.lampLightHeight(room.lamp, lampLevel),
  ]
  return shot
}

try {
  const ios = 'modules/pixel-light/ios'
  const sources = readdirSync(ios)
    .filter((name) => /^Room.*\.swift$/.test(name))
    .map((name) => `${ios}/${name}`)
  execFileSync(
    'swiftc',
    ['-O', ...sources, 'scripts/pixel-light/reel/main.swift', '-o', binary],
    { stdio: 'inherit' }
  )
  const clips = []
  for (const shot of [...shots, goldenCandle()]) {
    const { name } = shot
    const render = renderer(shot)
    const count = video && panels[name] ? frameCount - fps : 1
    const scene = render(0, {}, count)
    const first = scene.subarray(0, frameBytes)
    assert(litPixels(first) > 0, `${name}: blank composite`)
    checkEffects(shot, render, first)
    if (!panels[name]) continue
    const frames = [scene]
    for (const [label, debug] of Object.entries(panels[name])) {
      const pass = render(debug, {}, count)
      const sample = pass.subarray(0, frameBytes)
      const varied = sample.some((value, index) => value !== sample[index % 4])
      assert(varied && !sample.equals(first), `${name}: ${label}`)
      frames.push(pass)
    }
    console.log(`${name}: ${Object.keys(panels[name]).join(', ')}`)
    if (video) clips.push(await encodePanel(shot, frames))
  }
  if (video) {
    writeFileSync(`${scratch}/clips.txt`, clips.join('\n'))
    ffmpeg(
      '-f',
      'concat',
      '-i',
      `${scratch}/clips.txt`,
      '-c',
      'copy',
      '-movflags',
      '+faststart',
      `${output}/diagnostics.mp4`
    )
    console.log(`After-only diagnostics: ${resolve(output, 'diagnostics.mp4')}`)
  }
  console.log('Metal checks passed')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

function ffmpeg(...args) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' })
}

async function encodePanel({ name, title }, frames) {
  const { default: sharp } = await import('sharp')
  const labels = ['Composite', ...Object.keys(panels[name])]
  const inputs = []
  const filter = []
  const captions = []
  for (const [index, frame] of frames.entries()) {
    const path = `${scratch}/${index}.bgra`
    writeFileSync(path, frame)
    inputs.push(
      '-f',
      'rawvideo',
      '-pixel_format',
      'bgra',
      '-video_size',
      `${width}x${height}`,
      '-framerate',
      String(fps),
      '-i',
      path
    )
    const left = 24 + (index % 2) * 608
    const top = 96 + Math.floor(index / 2) * 408
    captions.push(`<text x="${left}" y="${top - 12}">${labels[index]}</text>`)
    filter.push(
      `[${index}:v]scale=584:360:flags=neighbor,format=rgb24[pass${index}]`
    )
    filter.push(
      `[${index ? `mix${index}` : '4:v'}][pass${index}]overlay=${left}:${top}:format=rgb:shortest=1[mix${index + 1}]`
    )
  }
  const slate = `${scratch}/slate.png`
  await sharp(
    Buffer.from(`<svg width="1216" height="888" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#101620"/>
    <g font-family="Helvetica Neue, sans-serif" font-size="22" font-weight="bold" fill="#c3ccda">
      <text x="24" y="42" font-size="32" fill="#f7f8fa">${title}</text>
      <text x="1192" y="40" text-anchor="end" fill="#79dec9">METAL DIAGNOSTICS   /   AFTER ONLY</text>
      ${captions.join('')}
    </g></svg>`)
  )
    .png()
    .toFile(slate)
  ffmpeg(
    ...inputs,
    '-loop',
    '1',
    '-framerate',
    String(fps),
    '-i',
    slate,
    '-filter_complex',
    filter.join(';'),
    '-map',
    '[mix4]',
    '-an',
    '-c:v',
    'libx264',
    '-crf',
    '12',
    '-pix_fmt',
    'yuv420p',
    `${scratch}/${name}.mp4`
  )
  return `file '${name}.mp4'`
}
