import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import {
  baseline,
  frameCount,
  layers,
  loadArt,
  makeShots,
  viewport,
} from './scenes.mjs'

export const output = '.verify/lighting-reel'

export function capture(before, reference) {
  const root = resolve(before ? baseline : '.')
  const { art, source } = loadArt(root)
  const shots = makeShots(art)
  if (reference) assert.deepEqual(shots, reference.shots)
  const ios = `${root}/modules/pixel-light/ios`
  const files = readdirSync(ios)
    .filter((name) => /^Room.*\.swift$/.test(name))
    .map((name) => `${ios}/${name}`)
  files.push(`${root}/scripts/pixel-light/reel/main.swift`)
  const hash = createHash('sha256')
    .update(source)
    .update(readFileSync(new URL('./scenes.mjs', import.meta.url)))
  for (const file of files) hash.update(readFileSync(file))
  const side = before ? 'before' : 'after'
  const directory = `${output}/${side}-${hash.digest('hex').slice(0, 16)}`
  mkdirSync(directory, { recursive: true })
  const binary = `${directory}/capture`
  if (!statSync(binary, { throwIfNoEntry: false })) {
    console.log(`Compiling ${side}`)
    execFileSync('swiftc', ['-O', ...files, '-o', binary], { stdio: 'inherit' })
  }
  const scale = before ? 1 : 2
  const width = viewport[2] * scale,
    height = viewport[3] * scale
  const frameBytes = width * height * 4
  for (const shot of shots) {
    const path = `${directory}/${shot.name}.bgra`
    if (
      statSync(path, { throwIfNoEntry: false })?.size ===
      frameBytes * frameCount
    )
      continue
    console.log(`Rendering ${side}: ${shot.name}`)
    const profile = before ? {} : art.lampProfile(shot.scene.room.lamp)
    const frames = execFileSync(
      binary,
      [JSON.stringify({ ...shot.settings, ...profile })],
      {
        input: layers(art, shot, before),
        maxBuffer: (frameCount + 2) * frameBytes,
      }
    )
    assert.equal(frames.length, (frameCount + (before ? 1 : 0)) * frameBytes)
    writeFileSync(`${path}.tmp`, frames.subarray(0, frameCount * frameBytes))
    renameSync(`${path}.tmp`, path)
  }
  console.log(`${side}: ${shots.length} shots ready in ${directory}`)
  return { shots, directory, width, height }
}
