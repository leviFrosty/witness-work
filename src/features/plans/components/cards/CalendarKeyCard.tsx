import { View } from 'react-native'
import useTheme from '@/contexts/theme'
import useBuddyCalendarMarkers from '@/features/buddies/hooks/useBuddyCalendarMarkers'
import CalendarKey from '@/features/plans/components/CalendarKey'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function CalendarKeyCard({ month, year }: ScheduleCardProps) {
  const theme = useTheme()
  const buddyMarkers = useBuddyCalendarMarkers()
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`
  const hasBuddyDots = Object.entries(buddyMarkers).some(
    ([key, marker]) =>
      key.startsWith(prefix) &&
      (marker.withBuddies.length > 0 || marker.goingOut.length > 0)
  )

  return (
    <View
      style={{
        paddingVertical: 14,
        paddingHorizontal: 16,
        borderRadius: theme.numbers.borderRadiusMd,
        backgroundColor: theme.colors.card,
      }}
    >
      <CalendarKey showBuddiesOut={hasBuddyDots} />
    </View>
  )
}
