import ProfileDetailSheet, {
  type OverlayProps,
} from '@/features/profile/components/ProfileDetailSheet'
import { useProfileOverlay } from '@/stores/profileOverlay'

const ProfileDetailOverlay = ({ renderBuddies }: OverlayProps) => {
  const origin = useProfileOverlay((s) => s.origin)

  if (!origin) return null
  return <ProfileDetailSheet origin={origin} renderBuddies={renderBuddies} />
}

export default ProfileDetailOverlay
