import { useLab } from '@/lib/labs'
import { PixelLight } from '../../../../modules/pixel-light'

export function useRoomLighting() {
  return useLab('pixelLight') && PixelLight !== null
}
