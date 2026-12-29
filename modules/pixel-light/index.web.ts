import { PixelRoom } from './web/PixelRoom'

export type { LightHandle, Props, RoomStats } from './types'

export const PixelLight =
  typeof WebGL2RenderingContext === 'undefined' ? null : PixelRoom
