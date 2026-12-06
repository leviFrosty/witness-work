import { lazy, Suspense } from 'react'
import { useAfterLaunch } from '@/app/launch/useAfterLaunch'
import { usePreferences } from '@/stores/preferences'

const LazyRuntimes = lazy(() => import('@/app/PostLaunchRuntimesInner.web'))

export default function PostLaunchRuntimes() {
  const onboardingComplete = usePreferences((s) => s.onboardingComplete)
  const ready = useAfterLaunch(onboardingComplete ? 'idle' : 'firstScreen')
  if (!ready) return null
  return (
    <Suspense fallback={null}>
      <LazyRuntimes />
    </Suspense>
  )
}
