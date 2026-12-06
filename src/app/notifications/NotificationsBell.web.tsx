import { lazy, Suspense } from 'react'
import { View } from 'react-native'
import { useAfterLaunch } from '@/app/launch/useAfterLaunch'

const LazyNotificationsBell = lazy(
  () => import('@/app/notifications/NotificationsBellInner')
)

const placeholder = <View style={{ width: 44, height: 44 }} />

export default function NotificationsBell() {
  const ready = useAfterLaunch('idle')
  if (!ready) return placeholder
  return (
    <Suspense fallback={placeholder}>
      <LazyNotificationsBell />
    </Suspense>
  )
}
