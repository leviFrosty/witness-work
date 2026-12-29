import { useEffect, useRef } from 'react'
import { Dimensions } from 'react-native'
import { StackActions, useIsFocused } from '@react-navigation/native'
import { getAdaptiveLayout } from '@/lib/sidebarLayout'
import TerritoriesScreen from '@/features/territories/screens/TerritoriesScreen'
import { navigationRef } from '@/features/contacts/lib/linking'

export default function TerritoriesTabScreen() {
  const isFocused = useIsFocused()
  const focused = useRef(isFocused)

  useEffect(() => {
    focused.current = isFocused
  }, [isFocused])

  useEffect(
    () => () => {
      const { width, fontScale } = Dimensions.get('window')
      const { hasSidebar } = getAdaptiveLayout(width, fontScale, 0, false)
      if (!focused.current || hasSidebar) return
      requestAnimationFrame(() => {
        if (navigationRef.isReady())
          navigationRef.dispatch(StackActions.push('Territories'))
      })
    },
    []
  )

  return <TerritoriesScreen asTab />
}
