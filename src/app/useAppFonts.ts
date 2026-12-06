import { useEffect, useState } from 'react'
import * as Font from 'expo-font'
import { loadFonts } from '@/lib/fonts/loadFonts'

const Inter_400Regular =
  require('@expo-google-fonts/inter/Inter_400Regular.ttf') as number
const Inter_500Medium =
  require('@expo-google-fonts/inter/Inter_500Medium.ttf') as number
const Inter_600SemiBold =
  require('@expo-google-fonts/inter/Inter_600SemiBold.ttf') as number
const Inter_700Bold =
  require('@expo-google-fonts/inter/Inter_700Bold.ttf') as number

export const APP_FONTS: Record<string, number> = {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  Inter: Inter_500Medium,
  InterBold: Inter_700Bold,
}

export const appFontsLoaded = () =>
  Object.keys(APP_FONTS).every(
    (family) => Font.isLoaded(family) && !Font.isLoading(family)
  )

export function useAppFonts() {
  const [settled, setSettled] = useState(appFontsLoaded)

  useEffect(() => {
    if (settled) return
    let active = true
    const settle = () => {
      if (active) setSettled(true)
    }
    loadFonts(APP_FONTS).then(settle, settle)
    return () => {
      active = false
    }
  }, [settled])

  return settled
}
