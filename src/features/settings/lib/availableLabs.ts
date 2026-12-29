import { labIds } from '@/lib/labs'
import { PixelLight } from '../../../../modules/pixel-light'

export const availableLabs = () =>
  labIds().filter((id) => id !== 'pixelLight' || PixelLight !== null)
