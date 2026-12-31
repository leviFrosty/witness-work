import type { ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { StyleSheet, View, type ViewStyle } from 'react-native'

export const PortalProvider = ({
  children,
}: {
  children: ReactNode
}): ReactElement => <>{children}</>

export const Portal = ({
  children,
  zIndex,
}: {
  children: ReactNode
  zIndex?: number
}): ReactElement | null => {
  if (typeof document === 'undefined') return null
  return createPortal(
    <View
      pointerEvents='box-none'
      style={[
        StyleSheet.absoluteFill,
        { position: 'fixed' as ViewStyle['position'], zIndex },
      ]}
    >
      {children}
    </View>,
    document.body
  )
}
