import {
  composeScene,
  createRoomSurfaces,
  SCENE_H,
  SCENE_W,
  type SceneInput,
} from '@/features/pet/art'
import { roomFrame, roomLightSettings } from '@/features/pet/render/roomFrame'
import type { Props } from '../../../modules/pixel-light/types'
import type { PixelBuffer } from '@/lib/pixelArt'

export type WidgetGraphics = Pick<
  Props['settings'],
  'profile' | 'weather' | 'tracing' | 'effects'
>

export type SnapshotRoom = (
  settings: Props['settings'],
  dateMs: number,
  ...frame: ReturnType<typeof roomFrame>
) => Promise<Uint8Array | null>

export async function lightWidgetScene(
  input: SceneInput,
  liveTime: boolean,
  graphics: WidgetGraphics,
  dateMs: number,
  snapshot: SnapshotRoom
): Promise<PixelBuffer | null> {
  const surfaces = createRoomSurfaces()
  const scene = composeScene(input, 0, undefined, undefined, surfaces, 'gpu')
  const bytes = await snapshot(
    {
      ...graphics,
      ...roomLightSettings({ ...input, liveTime }),
      active: false,
      still: true,
      diagnostics: false,
      debug: 0,
      limit: 0,
    },
    dateMs,
    ...roomFrame(scene, surfaces)
  )
  if (!bytes) return null
  const scale = bytes.byteLength === SCENE_W * SCENE_H * 4 ? 1 : 2
  const width = SCENE_W * scale
  const height = SCENE_H * scale
  if (bytes.byteLength !== width * height * 4) return null
  return {
    width,
    height,
    data: new Uint8ClampedArray(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength
    ),
  }
}
