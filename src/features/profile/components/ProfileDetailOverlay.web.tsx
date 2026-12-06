import { lazy, Suspense } from 'react'
import type { OverlayProps } from '@/features/profile/components/ProfileDetailSheet'
import { useProfileOverlay } from '@/stores/profileOverlay'

const LazyProfileDetailSheet = lazy(
  () => import('@/features/profile/components/ProfileDetailSheet')
)

const ProfileDetailOverlay = ({ renderBuddies }: OverlayProps) => {
  const origin = useProfileOverlay((s) => s.origin)

  if (!origin) return null
  return (
    <Suspense fallback={null}>
      <LazyProfileDetailSheet origin={origin} renderBuddies={renderBuddies} />
    </Suspense>
  )
}

export default ProfileDetailOverlay
