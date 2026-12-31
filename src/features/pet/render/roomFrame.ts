import type { PixelBuffer } from '@/lib/pixelArt'
import {
  lampLightHeight,
  lampLightOrigin,
  lampProfile,
  LAMPS,
  SCENE_H,
  SCENE_W,
  type PlayerInput,
} from '@/features/pet/art'
import type { RoomSurfaces } from '@/features/pet/art/roomSurfaces'

export function roomLightSettings(
  input: Pick<PlayerInput, 'lampLevel' | 'room' | 'liveTime'>
) {
  const { lamp, time, season } = input.room
  const level = Math.min(5, Math.max(0, Math.round(input.lampLevel)))
  const [lampX, lampY] = lampLightOrigin(lamp, level)
  return {
    ...lampProfile(lamp),
    time: input.liveTime ? 'live' : time,
    season,
    lampX,
    lampY,
    lampHeight: lampLightHeight(lamp, level),
    flame: level / 5,
    openFlame: level > 0 && !!LAMPS[lamp].openFlame,
  }
}

export function roomFrame(
  buffer: PixelBuffer,
  surfaces: RoomSurfaces,
  layers: Uint8Array = new Uint8Array(2 * SCENE_W * SCENE_H)
) {
  layers.set(surfaces.material.data)
  layers.set(surfaces.underlay.data, SCENE_W * SCENE_H)
  return [
    new Uint8Array(buffer.data.buffer),
    layers,
    surfaces.relief.data,
    new Uint8Array(surfaces.optics.data.buffer),
  ] as const
}
