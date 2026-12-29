import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync } from 'node:fs'
import { fps, frameCount, layers, shots, viewport } from './scenes.mjs'

const output = '.verify/atmosphere-reel'
const ios = 'modules/pixel-light/ios'
const [, , width, height] = viewport
const frameBytes = width * height * 4
mkdirSync(output, { recursive: true })
execFileSync('swiftc', [
  '-O',
  ...readdirSync(ios)
    .filter((name) => /^Room.*\.swift$/.test(name))
    .map((name) => `${ios}/${name}`),
  'scripts/pixel-light/reel/main.swift',
  '-o',
  `${output}/capture`,
])

function encode(input, name, options) {
  const format = `-f rawvideo -pixel_format bgra -video_size ${width}x${height} -framerate ${fps}`
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      ...format.split(' '),
      '-i',
      'pipe:0',
      '-vf',
      'scale=iw*8:ih*8:flags=neighbor',
      ...options.split(' '),
      `${output}/${name}`,
    ],
    { input }
  )
}

const clips = shots.map(({ name, scene, settings }, index) => {
  console.log(`Rendering ${name}`)
  const start = 10 + (index * frameCount) / fps
  const frames = execFileSync(
    `${output}/capture`,
    [JSON.stringify({ ...settings, start })],
    {
      input: layers(scene, start),
      maxBuffer: (frameCount + 2) * frameBytes,
    }
  )
  assert.equal(frames.length, (frameCount + 1) * frameBytes)
  const before = frames.subarray(frameCount * frameBytes)
  const after = frames.subarray(fps * frameBytes, (fps + 1) * frameBytes)
  assert(!before.equals(after), `No atmospheric change in ${name}`)
  encode(before, `${name}-before.png`, '-frames:v 1 -pix_fmt rgb24')
  encode(after, `${name}-after.png`, '-frames:v 1 -pix_fmt rgb24')
  return frames.subarray(0, frameCount * frameBytes)
})
encode(
  Buffer.concat(clips),
  'atmosphere.mp4',
  '-an -c:v libx264 -crf 12 -pix_fmt yuv420p -movflags +faststart'
)
console.log(`Saved ${output}/atmosphere.mp4 and matched stills`)
