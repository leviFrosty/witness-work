import type { PropsWithChildren } from 'react'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import SafeAreaProvider from '@/components/ui/layout/SafeAreaProvider'
import ToastHost from '@/components/toast/ToastHost'
import { PointerTooltipLayer } from '@/components/ui/PointerTooltip'
import { PopoverTouchShield } from '@/components/ui/popoverTouchShield'
import ThemeProvider from '@/providers/ThemeProvider'
import LaunchSplash from '@/app/launch/LaunchSplash'
import { useAppFonts } from '@/app/useAppFonts'

export default function WebSignInRoot({ children }: PropsWithChildren) {
  const fontsLoaded = useAppFonts()
  if (!fontsLoaded) return <LaunchSplash />
  return (
    <ThemeProvider>
      <SafeAreaProvider>
        <GestureHandlerRootView style={{ flex: 1 }}>
          <PopoverTouchShield>
            {children}
            <ToastHost />
            <PointerTooltipLayer />
          </PopoverTouchShield>
        </GestureHandlerRootView>
      </SafeAreaProvider>
    </ThemeProvider>
  )
}
