import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'
import { buildSync } from 'esbuild'

const output = '.verify/playground'
const ios = 'modules/pixel-light/ios'
const columns = 12
const rows = 8
const names = ['duo', 'crowd']
mkdirSync(output, { recursive: true })
const bundle = buildSync({
  stdin: {
    contents: `export * from '@/features/pet/art'; export { OPTIC } from '@/features/pet/art/optics'; export { LAMPS, lampSprite } from '@/features/pet/art/room/lamp'; export { DEFAULT_ROOM, PET_SPECIES_IDS } from '@/types/pet'`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  write: false,
})
const box = { exports: {} }
new Function('module', 'require', bundle.outputFiles[0].text)(
  box,
  createRequire(import.meta.url)
)
const art = box.exports
const candle = art.lampSprite('candle', 3, 1000)
const [left, top] = art.lampLightOrigin('candle', 3)
const anchor = [
  left - art.LAMPS.candle.ox,
  Math.round(top - art.LAMPS.candle.oy),
]
art.LAMPS.candle.ox = -200
const room = {
  ...art.DEFAULT_ROOM,
  time: 'night',
  season: 'autumn',
  lamp: 'candle',
  study: 'bookcase',
  shelf: 'books',
  wallPattern: 'aurora',
  wallColor: 'sky',
  bed: 'cushion',
}
const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 }
const crowd = art.VISITOR_SPOTS.map((_, index) => ({
  species: art.PET_SPECIES_IDS[(index + 1) % art.PET_SPECIES_IDS.length],
  coat: 'default',
}))
for (const name of names) {
  const surfaces = art.createRoomSurfaces()
  const visitors = name === 'duo' ? [{ species: 'dog', coat: 'gold' }] : crowd
  const scene = art.composeScene(
    { room, pet, visitors, lampLevel: 2, sign: art.DEMO_SIGN_DATA },
    1000,
    undefined,
    { ...art.petFrame(pet, 1000), origin: [52, 52] },
    surfaces,
    'gpu'
  )
  for (const [layer, image] of Object.entries({ art: scene, ...surfaces })) {
    writeFileSync(`${output}/${name}.${layer}`, image.data)
  }
}
const sources = readdirSync(ios)
  .filter((file) => /^Room.*\.swift$/.test(file))
  .map((file) => `${ios}/${file}`)
execFileSync('swiftc', [
  '-O',
  ...sources,
  'scripts/pixel-light/main.swift',
  '-o',
  `${output}/sample`,
])
const catchlightGain = Number(
  execFileSync(`${output}/sample`, [
    output,
    String(columns),
    String(rows),
    ...names,
  ])
)
const sampleCount = 2 + columns * rows

function checkReflection(frames, pixel, contrast, narrow) {
  const dark = contrast(sampleCount)
  const ambient = contrast(0)
  const moon = contrast(1)
  const center = Math.floor(rows / 2) * columns + Math.floor(columns / 2)
  const candle = contrast(2 + center)
  const mixed = contrast(sampleCount + 1)
  assert(dark.every((value) => Math.abs(value) <= 1))
  assert(ambient[1] > dark[1] && Math.max(...ambient) < 12)
  assert(moon[2] > moon[0] && candle[0] > candle[2])
  assert(mixed[2] > candle[2] && mixed[0] > moon[0])
  for (let frame = 0; frame < sampleCount; frame++) {
    const start = (frame * 146 * 90 + pixel) * 4
    for (let channel = 0; channel < 3; channel++) {
      const offset = start + channel
      for (const delta of narrow ? [146] : [1, 146, 147]) {
        assert(
          frames[offset + 4 * delta] <= frames[offset] + 1,
          `Glint moved at pixel ${pixel}, frame ${frame}`
        )
      }
    }
  }
}

function eyeSamples(name, frames) {
  const optics = readFileSync(`${output}/${name}.optics`)
  const scene = readFileSync(`${output}/${name}.art`)
  const eyes = []
  for (let top = 0; top < 89; top++) {
    for (let left = 0; left < 146; left++) {
      const index = (top + 8) * 180 + left + 22
      const tag = optics[index * 4 + 3]
      if ((tag & 7) !== art.OPTIC.eye) continue
      const matches = (delta) => optics[(index + delta) * 4 + 3] === tag
      if (matches(-1) || !matches(180)) continue
      const narrow = !matches(1)
      if (!narrow && (left === 145 || !matches(181))) continue
      if (
        narrow &&
        scene.readUInt32LE(index * 4) !== scene.readUInt32LE((index + 180) * 4)
      )
        continue
      const neighbor = 4 * (narrow ? 146 : 1)
      const pixel = top * 146 + left
      const limit = [0, 1, 2].map((channel) => {
        const offset = index * 4 + channel
        const pupil = narrow
          ? scene[offset]
          : Math.min(scene[offset], scene[offset + 4])
        return catchlightGain * (255 - pupil)
      })
      const contrast = (frame) => {
        const start = (frame * 146 * 90 + pixel) * 4
        return [2, 1, 0].map((channel) => {
          const offset = start + channel
          return frames[offset] - frames[offset + neighbor]
        })
      }
      if (name === 'duo') checkReflection(frames, pixel, contrast, narrow)
      const extractIncidentLight = (frame) => {
        const start = (frame * 146 * 90 + pixel) * 4
        const lift = contrast(frame).map((value, channel) =>
          Math.max(0, value / limit[channel])
        )
        frames.copyWithin(start, start + neighbor, start + neighbor + 3)
        const inverse =
          1 / Math.sqrt(Math.max(0.05, 1 - Math.hypot(...lift) ** 2))
        return lift.map((value) => value * inverse)
      }
      const ambient = extractIncidentLight(0)
      const sky = extractIncidentLight(1).map((value, channel) =>
        Math.max(0, value - ambient[channel])
      )
      const lamp = Buffer.alloc(columns * rows)
      for (let sample = 0; sample < lamp.length; sample++) {
        const red = extractIncidentLight(2 + sample)[0] - ambient[0]
        lamp[sample] = Math.min(255, Math.max(0, Math.round(64 * red)))
      }
      eyes.push({ pixel, limit, ambient, sky, lamp: lamp.toString('base64') })
    }
  }
  if (name === 'duo') assert.equal(eyes.length, 4)
  return eyes
}

function encode(name) {
  const frames = readFileSync(`${output}/${name}.bgra`)
  const pixels = 146 * 90
  assert.equal(frames.length, (sampleCount + 2) * pixels * 4)
  const eyes = eyeSamples(name, frames)
  const packed = Buffer.alloc((6 + columns * rows) * pixels)
  for (let pixel = 0; pixel < 2 * pixels; pixel++) {
    for (let channel = 0; channel < 3; channel++) {
      packed[3 * pixel + channel] = frames[4 * pixel + 2 - channel]
    }
  }
  for (let pixel = 0; pixel < columns * rows * pixels; pixel++) {
    const red = frames[4 * (pixel + 2 * pixels) + 2]
    const base = frames[4 * (pixel % pixels) + 2]
    packed[6 * pixels + pixel] = Math.round((red - base) / 3)
  }
  assert(
    !packed
      .subarray(0, 3 * pixels)
      .equals(packed.subarray(3 * pixels, 6 * pixels))
  )
  assert(packed.subarray(6 * pixels).some(Boolean))
  for (let index = packed.length - 1; index >= 7 * pixels; index--)
    packed[index] -= packed[index - pixels]
  return { eyes, sample: deflateSync(packed, { level: 9 }).toString('base64') }
}
const data = {
  columns,
  rows,
  anchor,
  crowd: crowd.length,
  candle: [
    candle.width,
    candle.height,
    Buffer.from(candle.data).toString('base64'),
  ],
  samples: names.map(encode),
}
console.log(
  'Sample sizes',
  data.samples.map((value) => value.sample.length),
  data.crowd,
  'visitors'
)
const template = readFileSync('scripts/pixel-light/playground.html', 'utf8')
const html = template.replace(/(['"])__SAMPLES__\1/, () => JSON.stringify(data))
assert(html.length > template.length && Buffer.byteLength(html) < 1_000_000)
writeFileSync(`${output}/pixel-light.html`, html)
