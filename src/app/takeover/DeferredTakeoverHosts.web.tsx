import { type ComponentProps, lazy, Suspense } from 'react'
import { useAfterLaunch } from '@/app/launch/useAfterLaunch'
import type TakeoverHosts from '@/app/takeover/TakeoverHosts'

const LazyTakeoverHosts = lazy(() => import('@/app/takeover/TakeoverHosts'))

export default function DeferredTakeoverHosts(
  props: ComponentProps<typeof TakeoverHosts>
) {
  const ready = useAfterLaunch('idle')
  if (!ready && !props.launchReveal && props.whatsNewSince === undefined)
    return null
  return (
    <Suspense fallback={null}>
      <LazyTakeoverHosts {...props} />
    </Suspense>
  )
}
