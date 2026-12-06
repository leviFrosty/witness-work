import { useEffect, useState } from 'react'
import * as Font from 'expo-font'
import { fonts, type Fonts } from '@/constants/theme'
import { boldTextFonts, EXTRA_BOLD_FONT } from '@/lib/boldTextFonts'
import { loadFonts } from '@/lib/fonts/loadFonts'
import useBoldTextEnabled from '@/hooks/useBoldTextEnabled'

const Inter_800ExtraBold =
  require('@expo-google-fonts/inter/Inter_800ExtraBold.ttf') as number

export default function useBoldTextFonts(): Fonts {
  const boldText = useBoldTextEnabled()
  const [extraBoldLoaded, setExtraBoldLoaded] = useState(() =>
    Font.isLoaded(EXTRA_BOLD_FONT)
  )

  useEffect(() => {
    if (!boldText || extraBoldLoaded) return
    loadFonts({ [EXTRA_BOLD_FONT]: Inter_800ExtraBold }).then(
      () => setExtraBoldLoaded(true),

      () => {}
    )
  }, [boldText, extraBoldLoaded])

  return boldText ? boldTextFonts(fonts, extraBoldLoaded) : fonts
}
