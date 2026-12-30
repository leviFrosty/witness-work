import {
  Check as CheckIcon,
  X as XIcon,
  Clock as ClockIcon,
  CircleAlert as AlertIcon,
} from 'lucide-react-native'
import { AvatarBadge } from '@/components/ui/Avatar'
import useTheme from '@/contexts/theme'
import type { Attendance } from '@/lib/buddyAttendance'

export default function ShareReplyBadge({
  status,
  ringColor,
}: {
  status?: Attendance
  ringColor?: string
}) {
  const theme = useTheme()
  if (!status) return null
  const badges = {
    going: { color: theme.colors.accent, icon: CheckIcon },
    declined: { color: theme.colors.error, icon: XIcon },
    invited: { color: theme.colors.textAlt, icon: ClockIcon },
    unsent: { color: theme.colors.error, icon: AlertIcon },
  }
  return <AvatarBadge {...badges[status]} ringColor={ringColor} />
}
