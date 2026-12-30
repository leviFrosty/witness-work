import AvatarGroup, { AvatarGroupCount } from '@/components/ui/AvatarGroup'
import { useState } from 'react'
import { useNavigation } from '@react-navigation/native'
import moment from 'moment'
import { ChevronDown, ChevronUp, Clock3 } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import LucideIcon from '@/components/ui/LucideIcon'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import { analytics } from '@/lib/analytics'
import { formatStartTime, formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import useBuddiesTogether from '../hooks/useBuddiesTogether'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'
import useAskToJoin from '../hooks/useAskToJoin'
import { buddyDisplayName } from '../lib/buddyProfile'
import { cardPlanLabel } from '../lib/cardPlanLabel'
import { joinRequestUnsent } from '../lib/joinRequests'
import { waitingForReplies, groupWaitingDates } from '../lib/waitingForReplies'
import { useBuddies } from '../stores/buddiesStore'
import BuddyListRow from './BuddyListRow'
import BuddyAvatar from './BuddyAvatar'
import BuddiesSection from './BuddiesSection'

export default function WaitingForReplies() {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const { now } = useNow()
  const [expandedSeries, setExpandedSeries] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const buddies = useBuddies((s) => s.buddies)
  const askedToJoin = useBuddies((s) => s.askedToJoin)
  const { together } = useBuddiesTogether()
  const { timeDisplayFormat, dataProtectionMode } = usePreferences()
  const { withdraw } = useAskToJoin('waiting')
  const rows = waitingForReplies({
    buddies,
    askedToJoin,
    together,
    now,
    hideVisits: dataProtectionMode,
  })
  const visible = groupWaitingDates(rows, expandedSeries)
  if (!rows.length) return null
  return (
    <BuddiesSection>
      <Button
        accessibilityRole='button'
        accessibilityState={{ expanded }}
        onPress={() => {
          if (!expanded) analytics.capture('buddy_waiting_opened')
          setExpanded(!expanded)
        }}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 52,
          paddingHorizontal: 16,
        }}
      >
        <LucideIcon icon={Clock3} size={18} color={theme.colors.textAlt} />
        <Text style={{ flex: 1, fontFamily: theme.fonts.semiBold }}>
          {i18n.t('buddies_waiting', {
            count: rows.reduce((n, r) => n + r.people.length, 0),
          })}
        </Text>
        <LucideIcon
          icon={expanded ? ChevronUp : ChevronDown}
          size={18}
          color={theme.colors.textAlt}
        />
      </Button>
      {expanded &&
        visible.map(({ row, id: series, count }, index) => {
          const { people, d, s, t, m } = row
          const buddy = people[0]
          const name = people.map(buddyDisplayName).join(', ')
          const ask = row.kind === 'ask'
          const event = ask
            ? joinRequestUnsent(row.request)
              ? i18n.t('buddies_askedToJoinUnsent')
              : undefined
            : row.item.type === 'followUp'
              ? i18n.t('buddies_followUp')
              : row.item.details.title
          const group = people.length > 1
          const subtitle = [
            group ? undefined : event,
            formatWeekdayMonthDayCompact(moment(d)),
            m
              ? cardPlanLabel({ s, m, t }, timeDisplayFormat)
              : s !== undefined
                ? formatStartTime(s)
                : undefined,
            group ? name : undefined,
          ]
            .filter(Boolean)
            .join(' · ')
          const id = series
            ? 'series:' + series
            : ask
              ? row.request.id
              : row.item.key
          const onPress = () => {
            if (series)
              return setExpandedSeries(
                series === expandedSeries ? undefined : series
              )
            if (row.kind === 'ask') return withdraw(buddy, row.request.id)
            const { visitId, planId, recurringPlanId } = row.item
            if (visitId) navigation.navigate('Visit Details', { visitId })
            else if (recurringPlanId)
              navigation.navigate('Plan Details', {
                recurringPlanId,
                date: moment(d).hour(12).toISOString(),
              })
            else if (planId)
              navigation.navigate('Plan Details', { dayPlanId: planId })
          }
          return (
            <BuddyListRow
              key={[row.kind, id, buddy.inboxId].join(':')}
              title={
                series
                  ? (event ?? i18n.t('planInvite_series'))
                  : group
                    ? (event ?? i18n.t('plan'))
                    : i18n.t(
                        ask ? 'buddies_askedName' : 'buddies_invitedName',
                        {
                          name,
                        }
                      )
              }
              subtitle={
                series
                  ? [
                      i18n.t('buddies_seriesDates', { count }),
                      formatWeekdayMonthDayCompact(moment(d)),
                    ].join(' · ')
                  : subtitle
              }
              last={index === visible.length - 1}
              onPress={onPress}
              leading={
                group ? (
                  <AvatarGroup size={32}>
                    {people.slice(0, 2).map((person) => (
                      <BuddyAvatar
                        key={person.inboxId}
                        name={buddyDisplayName(person)}
                        avatar={person.avatar}
                        color={person}
                      />
                    ))}
                    {people.length > 2 && (
                      <AvatarGroupCount count={people.length - 2} />
                    )}
                  </AvatarGroup>
                ) : (
                  <BuddyAvatar
                    name={name}
                    avatar={buddy.avatar}
                    color={buddy}
                  />
                )
              }
              accessory={
                ask ? (
                  <Text
                    style={{
                      color: theme.colors.accent,
                      fontSize: theme.fontSize('sm'),
                    }}
                  >
                    {i18n.t('buddies_withdrawShort')}
                  </Text>
                ) : (
                  <LucideIcon
                    icon={
                      series
                        ? series === expandedSeries
                          ? ChevronUp
                          : ChevronDown
                        : ChevronForwardIcon
                    }
                    size={16}
                    color={theme.colors.textAlt}
                  />
                )
              }
            />
          )
        })}
    </BuddiesSection>
  )
}
