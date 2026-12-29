import { useEffect, useEffectEvent, type ReactNode } from 'react'
import { useIsFocused } from '@react-navigation/native'
import Animated, {
  Easing,
  FadeOut,
  LinearTransition,
} from 'react-native-reanimated'
import {
  BriefHighlightOverlay,
  useBriefHighlight,
} from '@/components/ui/BriefHighlight'
import { type SavedRowKind, takeSavedRow, useSavedRow } from '@/stores/savedRow'
import useTheme from '@/contexts/theme'

export const rowTransition = LinearTransition.duration(220).easing(
  Easing.out(Easing.cubic)
)
const exit = FadeOut.duration(110)

type Props = {
  kind: SavedRowKind
  id: string
  children: ReactNode
  radius?: number
}

export default function ListRowMotion({ kind, id, children, radius }: Props) {
  const theme = useTheme()
  const focused = useIsFocused()
  const saved = useSavedRow(({ pending }) =>
    pending?.kind === kind && pending.id === id ? pending : null
  )
  const { progress, play, reducedMotion } = useBriefHighlight()
  const confirmSave = useEffectEvent(() => play('save'))
  useEffect(() => {
    if (!focused || !saved) return
    const timer = setTimeout(() => {
      if (takeSavedRow(saved)) confirmSave()
    }, 180)
    return () => clearTimeout(timer)
  }, [focused, saved])
  return (
    <Animated.View
      layout={reducedMotion ? undefined : rowTransition}
      exiting={reducedMotion ? undefined : exit}
    >
      {children}
      <BriefHighlightOverlay
        progress={progress}
        borderRadius={radius ?? theme.numbers.borderRadiusLg}
      />
    </Animated.View>
  )
}
