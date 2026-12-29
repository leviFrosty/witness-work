import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildSync } from 'esbuild'

export const baseline = '.verify/lighting-baseline'

export function loadArt(root) {
  const bundle = buildSync({
    absWorkingDir: root,
    stdin: {
      contents: `export * from '@/features/pet/art'; export { DEFAULT_ROOM, PET_SPECIES_IDS } from '@/types/pet'`,
      resolveDir: root,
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
  return { art: box.exports, source: bundle.outputFiles[0].contents }
}

export const fps = 30
export const frameCount = 3 * fps
export const viewport = [22, 8, 146, 90]

export function makeShots(art) {
  assert.deepEqual(art.VIEW_CARD, viewport)
  const pet = { species: 'cat', coat: 'orange', mood: 'happy', seed: 41 }
  const duo = [{ species: 'dog', coat: 'gold' }]
  const crowd = art.VISITOR_SPOTS.map((_, index) => ({
    species: art.PET_SPECIES_IDS[index % art.PET_SPECIES_IDS.length],
    coat: 'default',
  }))

  function shot(
    name,
    title,
    time,
    season,
    hour,
    mode,
    lampLevel,
    decor = {},
    visitors = duo
  ) {
    const room = {
      ...art.DEFAULT_ROOM,
      time,
      season,
      lamp: 'candle',
      study: 'bookcase',
      shelf: 'books',
      bed: 'cushion',
      wallColor: time === 'night' ? 'sky' : 'sand',
      ...decor,
    }
    return {
      name,
      title,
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

  return [
    shot('candle', 'Candlelight', 'night', 'autumn', 21, 'clear', 5, {
      wallColor: 'sand',
      wallPattern: 'trellis',
      shelf: 'tea',
    }),
    shot('mist', 'Morning mist', 'dawn', 'spring', 7, 'fog', 2, {
      wallPattern: 'leaves',
      lamp: 'lantern',
    }),
    shot('shafts', 'Daylight shafts', 'day', 'summer', 9, 'clear', 1),
    shot('buddies', 'A full house', 'day', 'spring', 14, 'clear', 3, {}, crowd),
    shot('golden-hour', 'Golden hour', 'dusk', 'autumn', 17.75, 'clear', 3, {
      lamp: 'stand',
      wallPattern: 'stripes',
    }),
    shot('storm', 'Summer lightning', 'dusk', 'summer', 19, 'thunder', 3, {
      lamp: 'hurricane',
    }),
    shot('beacon', 'Lighthouse', 'night', 'summer', 22, 'clear', 5, {
      lamp: 'lighthouse',
      floor: 'shore',
      wallPattern: 'clouds',
    }),
    shot(
      'campfire',
      'Around the fire',
      'night',
      'autumn',
      20,
      'clear',
      5,
      {
        lamp: 'campfire',
        floor: 'forest',
        wallPattern: 'mountains',
        bed: 'leafpile',
      },
      crowd
    ),
    shot('snow', 'Snowbound', 'night', 'winter', 21, 'blizzard', 4, {
      lamp: 'stove',
      wallColor: 'cream',
    }),
    shot(
      'cottage',
      'Cottage windows',
      'night',
      'winter',
      22,
      'clear',
      1,
      { hat: 'cottage', wallPattern: 'dots' },
      []
    ),
    shot('carousel', 'Carousel lights', 'night', 'spring', 20, 'clear', 1, {
      hat: 'carousel',
      lamp: 'streetlamp',
      wallColor: 'rose',
    }),
    shot(
      'dome',
      'Planetarium',
      'night',
      'summer',
      23,
      'clear',
      0,
      { hat: 'dome', study: 'none' },
      []
    ),
    shot('meadow', 'Firefly meadow', 'night', 'spring', 21, 'clear', 4, {
      hat: 'meadow',
      lamp: 'mushroom',
      floor: 'grass',
      wallColor: 'sage',
      wallPattern: 'leaves',
    }),
    shot('aurora', 'Aurora over koi', 'night', 'winter', 23, 'clear', 3, {
      lamp: 'jellyfish',
      floor: 'koi',
      wallPattern: 'aurora',
    }),
  ].map((shot, index) => {
    const start = 10 + (index * frameCount) / fps
    shot.settings.start = start
    if (shot.name === 'carousel' || shot.name === 'dome') {
      shot.scene.hatPatMs = start * 1000
      shot.scene.hatCoinsMs = start * 1000 + 700
    }
    return shot
  })
}

export function layers(art, { scene, settings: { start } }, before) {
  const maps = art.createRoomSurfaces()
  const bytes = Buffer.alloc(
    frameCount * art.SCENE_W * art.SCENE_H * (before ? 10 : 11)
  )
  let active = 0
  let offset = 0
  let pixels
  for (let frame = 0; frame < frameCount; frame++) {
    const ms = (start + frame / fps) * 1000
    pixels = art.composeScene(scene, ms, pixels, undefined, maps, 'gpu')
    const images = [pixels, maps.material, maps.relief, maps.optics]
    if (!before) images.push(maps.underlay)
    if (['cottage', 'carousel', 'dome'].includes(scene.room.hat)) {
      const { data } = maps.optics
      for (let offset = 0; offset < data.length; offset += 4) {
        if (
          data[offset + 3] === 6 &&
          (data[offset] || data[offset + 1] || data[offset + 2])
        ) {
          active++
          break
        }
      }
    }
    for (const image of images) {
      bytes.set(image.data, offset)
      offset += image.data.length
    }
  }
  assert.equal(offset, bytes.length)
  if (['cottage', 'carousel', 'dome'].includes(scene.room.hat)) {
    assert(
      active >= fps,
      `No sustained emission from ${scene.room.hat}: ${active} active frames`
    )
  }
  return bytes
}
