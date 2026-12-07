import { Platform } from 'react-native'

export const WEB_MIN_INPUT_FONT_SIZE = 16

export const inputFontSize = (size: number): number =>
  Platform.OS === 'web' ? Math.max(size, WEB_MIN_INPUT_FONT_SIZE) : size
