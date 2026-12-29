import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import moment from 'moment'
import { Users as UsersIcon } from 'lucide-react-native'
import HomeShortcutCard from '@/components/ui/HomeShortcutCard'
import useTheme from '@/contexts/theme'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import { analytics } from '@/lib/analytics'
import { formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import type { RootStackNavigation } from '@/types/rootStack'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import useBuddiesAvailability from '@/features/buddies/hooks/useBuddiesAvailability'
import useBuddiesTogether from '@/features/buddies/hooks/useBuddiesTogether'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

const AVATAR_SIZE = 24
const MAX_AVATARS = 2

export default function BuddiesShortcutCard() {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const { hasSidebar } = useAdaptiveLayout()
  const availability = useBuddiesAvailability()
  const buddies = useBuddies((state) => state.buddies)
  const requests = useBuddies((state) => state.incomingClaims.length)
  const { needsAnswer, together } = useBuddiesTogether()

  if (availability === 'hidden') return null
  const disabled = availability === 'disabled'
  const active = buddies.filter((buddy) => buddy.status === 'active')
  const next = together.find((item) => item.status !== 'declined')

  const subtitle =
    requests > 0
      ? i18n.t('buddies_requestsWaiting')
      : needsAnswer.length > 0
        ? i18n.t('buddies_needsAnswer')
        : next
          ? i18n.t('buddies_nextTogether', {
              date: formatWeekdayMonthDayCompact(
                moment(next.details.d, 'YYYY-MM-DD')
              ),
            })
          : active.length > 0
            ? i18n.t('buddies_sharingPlans')
            : i18n.t('buddies_shortcutEmpty')

  const waiting = !disabled && (requests > 0 || needsAnswer.length > 0)

  const open = () => {
    analytics.capture('buddies_opened', {
      source: 'home_together',
      has_requests: requests > 0,
    })
    if (hasSidebar) navigation.navigate('Root', { screen: 'Buddies' } as never)
    else navigation.navigate('Buddies')
  }

  const leading =
    active.length > 0 ? (
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {active.slice(0, MAX_AVATARS).map((buddy, index) => (
          <View
            key={buddy.inboxId}
            style={{
              marginStart: index === 0 ? 0 : -8,
              borderRadius: AVATAR_SIZE,
              borderWidth: 2,
              borderColor: theme.colors.card,
            }}
          >
            <BuddyAvatar
              avatar={buddy.avatar}
              name={buddyDisplayName(buddy)}
              color={buddy}
              size={AVATAR_SIZE}
            />
          </View>
        ))}
      </View>
    ) : undefined

  return (
    <HomeShortcutCard
      icon={UsersIcon}
      leading={leading}
      title={i18n.t('buddies_title')}
      subtitle={subtitle}
      subtitleAccent={waiting}
      badge={waiting}
      disabled={disabled}
      accessibilityLabel={
        disabled
          ? i18n.t('buddies_unavailableA11y')
          : `${i18n.t('buddies_title')}, ${subtitle}`
      }
      testID='home-shortcut-buddies'
      onPress={open}
    />
  )
}
