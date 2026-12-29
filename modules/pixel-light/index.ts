import { Platform } from 'react-native'
import { requireNativeView, requireOptionalNativeModule } from 'expo'
import type { Props } from './types'

export type { LightHandle, RoomStats } from './types'

export const PixelLight =
  (Platform.OS === 'ios' || Platform.OS === 'android') &&
  requireOptionalNativeModule('PixelLight')
    ? requireNativeView<Props>('PixelLight')
    : null
