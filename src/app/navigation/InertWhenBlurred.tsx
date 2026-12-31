import type { ReactNode } from 'react'
import { Platform, View } from 'react-native'
import { useIsFocused } from '@react-navigation/native'

function WebInertWhenBlurred({ children }: { children: ReactNode }) {
  const focused = useIsFocused()
  const inert = { inert: !focused } as object
  return (
    <View style={{ flex: 1 }} {...inert}>
      {children}
    </View>
  )
}

export default function InertWhenBlurred({
  children,
}: {
  children: ReactNode
}) {
  if (Platform.OS !== 'web') return <>{children}</>
  return <WebInertWhenBlurred>{children}</WebInertWhenBlurred>
}
