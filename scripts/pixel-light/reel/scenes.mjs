import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  stdin: {
    contents: `export * from '@/features/pet/art'; export { DEFAULT_ROOM, PET_SPECIES_IDS } from '@/types/pet'`,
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
const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 }
const duo = [{ species: 'dog', coat: 'gold' }]
const crowd = art.VISITOR_SPOTS.map((_, index) => ({
  species: art.PET_SPECIES_IDS[index % art.PET_SPECIES_IDS.length],
  coat: 'default',
}))

export const fps = 30
export const frameCount = 3 * fps
export const viewport = art.VIEW_CARD

function shot(name, time, season, hour, mode, lampLevel, visitors = duo) {
  const room = {
    ...art.DEFAULT_ROOM,
    time,
    season,
    lamp: 'candle',
    floor: name === 'aurora' ? 'koi' : art.DEFAULT_ROOM.floor,
    study: 'bookcase',
    shelf: 'books',
    bed: 'cushion',
    wallPattern: name === 'aurora' ? 'aurora' : 'plain',
    wallColor: time === 'night' ? 'sky' : 'sand',
  }
  return {
    name,
    scene: { room, lampLevel, pet, visitors, sign: art.DEMO_SIGN_DATA },
    settings: {
      fps,
      viewport,
      season,
      hour,
      mode,
      lamp: [
        ...art.lampLightOrigin(room.lamp, lampLevel),
        lampLevel / 5,
        art.lampLightHeight(room.lamp, lampLevel),
      ],
      openFlame: lampLevel > 0 && !!art.LAMPS[room.lamp].openFlame,
    },
  }
}

export const shots = [
  shot('mist', 'dawn', 'spring', 7, 'fog', 2),
  shot('shafts', 'day', 'summer', 9, 'clear', 1),
  shot('buddies', 'day', 'spring', 14, 'clear', 3, crowd),
  shot('golden-hour', 'dusk', 'autumn', 17.75, 'clear', 3),
  shot('storm', 'dusk', 'summer', 19, 'thunder', 3),
  shot('snow', 'night', 'winter', 21, 'blizzard', 4),
  shot('aurora', 'night', 'winter', 23, 'clear', 3),
]

export function layers(scene, start) {
  const maps = art.createRoomSurfaces()
  const bytes = Buffer.alloc(frameCount * art.SCENE_W * art.SCENE_H * 10)
  let offset = 0
  let pixels
  for (let frame = 0; frame < frameCount; frame++) {
    const ms = (start + frame / fps) * 1000
    pixels = art.composeScene(scene, ms, pixels, undefined, maps)
    for (const image of [pixels, maps.material, maps.relief, maps.optics]) {
      bytes.set(image.data, offset)
      offset += image.data.length
    }
  }
  assert.equal(offset, bytes.length)
  return bytes
}
