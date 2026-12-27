import { Platform } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

export default function usePetSheetInsets() {
  const insets = useSafeAreaInsets()
  return Platform.select({
    ios: { top: 24, bottom: 8 },
    android: { top: insets.top + 12, bottom: Math.max(insets.bottom, 20) },
    web: {
      top: Math.max(insets.top + 12, 24),
      bottom: Math.max(insets.bottom, 20),
    },
    default: { top: insets.top + 12, bottom: Math.max(insets.bottom, 20) },
  })
}
