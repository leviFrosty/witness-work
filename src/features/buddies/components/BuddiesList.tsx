import { ActivityIndicator, View } from 'react-native'
import { useState } from 'react'
import {
  UserRoundPlus,
  ChevronDown,
  ChevronUp,
  Clock3,
} from 'lucide-react-native'
import SearchField from '@/components/ui/SearchField'
import BuddiesEmpty from '@/features/buddies/components/BuddiesEmpty'
import type { AddBuddyMenu } from '@/features/buddies/components/AddBuddySheet'
import useBuddyPlanSummaries from '@/features/buddies/hooks/useBuddyPlanSummaries'
import {
  activeBuddiesForList,
  unusedInvitesForList,
} from '@/features/buddies/lib/buddyList'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import BuddiesSection from '@/features/buddies/components/BuddiesSection'
import BuddyRequestRow from '@/features/buddies/components/BuddyRequestRow'
import BuddyRow from '@/features/buddies/components/BuddyRow'
import WaitingForReplies from './WaitingForReplies'
import PendingInviteRow from '@/features/buddies/components/PendingInviteRow'
import ReconnectRequestRow from '@/features/buddies/components/ReconnectRequestRow'
import {
  occupiedBuddySpots,
  pendingReconnects,
} from '@/features/buddies/lib/state'
import { useBuddyLimits } from '@/features/buddies/lib/currentBuddyLimits'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

export default function BuddiesList({
  onAdd,
  inviting,
  loading,
}: {
  onAdd: (menu: AddBuddyMenu) => void

  inviting: boolean

  loading?: boolean
}) {
  const theme = useTheme()
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const { maxBuddies, maxOpenInvites } = useBuddyLimits()
  const incomingClaims = useBuddies((state) => state.incomingClaims)
  const buddies = useBuddies((state) => state.buddies)
  const outgoingInvites = useBuddies((state) => state.outgoingInvites)
  const reconnectOffers = useBuddies((state) => state.reconnectOffers)
  const unpaired = pendingReconnects(
    { reconnectOffers, buddies },
    Date.now()
  ).filter((pending) => !pending.buddy)
  const requests = incomingClaims.length + unpaired.length
  const active = activeBuddiesForList(buddies, query)
  const summaries = useBuddyPlanSummaries(buddies)
  const waiting = buddies.filter((buddy) => buddy.status !== 'active')

  if (buddies.length === 0 && requests === 0 && outgoingInvites.length === 0) {
    if (loading)
      return (
        <ActivityIndicator
          color={theme.colors.textAlt}
          accessibilityLabel={i18n.t('buddies_loading')}
          style={{ paddingVertical: 40 }}
        />
      )
    return <BuddiesEmpty onAdd={onAdd} inviting={inviting} />
  }
  const total = buddies.length - waiting.length
  const unused = unusedInvitesForList(outgoingInvites, incomingClaims)
  const pending = waiting.length + unused.length
  const showPending = expanded ?? total === 0
  const used = occupiedBuddySpots({ buddies, outgoingInvites })
  const full = used >= maxBuddies
  const searching = total > 0 && !!query.trim()
  return (
    <View style={{ gap: 20 }}>
      <View style={{ gap: 8 }}>
        {total > 0 && (
          <SearchField
            query={query}
            onChangeQuery={setQuery}
            placeholder={i18n.t('buddies_search')}
            testID='buddies-search'
          />
        )}
        {!full && (
          <Button
            accessibilityRole='button'
            onPress={() => onAdd('add')}
            disabled={inviting}
            loading={inviting}
            style={{
              alignSelf: 'flex-start',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: 12,
              minHeight: 44,
            }}
          >
            <LucideIcon
              icon={UserRoundPlus}
              size={22}
              color={theme.colors.accent}
            />
            <Text
              style={{
                flexShrink: 1,
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.accent,
              }}
            >
              {i18n.t('buddies_add')}
            </Text>
          </Button>
        )}
        {!searching &&
          (full ||
            used >= maxBuddies - 2 ||
            outgoingInvites.length >= maxOpenInvites) && (
            <Text
              style={{
                paddingHorizontal: 12,
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {full
                ? i18n.t('buddies_codeFull', { max: maxBuddies })
                : outgoingInvites.length >= maxOpenInvites
                  ? i18n.t('buddies_openInvitesLimit', { max: maxOpenInvites })
                  : i18n.t('buddies_spots', { count: used, max: maxBuddies })}
            </Text>
          )}
      </View>
      {searching && !active.length && (
        <Text
          accessibilityLiveRegion='polite'
          style={{ textAlign: 'center', color: theme.colors.textAlt }}
        >
          {i18n.t('buddies_noResults')}
        </Text>
      )}
      {!searching && requests > 0 && (
        <BuddiesSection title={i18n.t('buddies_requestsSection')}>
          {unpaired.map(({ from }, index) => (
            <ReconnectRequestRow
              key={from}
              from={from}
              last={index === requests - 1}
            />
          ))}
          {incomingClaims.map((claim, index) => (
            <BuddyRequestRow
              key={claim.inviteId}
              claim={claim}
              last={unpaired.length + index === requests - 1}
            />
          ))}
        </BuddiesSection>
      )}
      {!searching && total > 0 && <WaitingForReplies />}
      {active.length > 0 && (
        <BuddiesSection
          title={i18n.t('buddies_buddiesSection', {
            count: active.length,
          })}
        >
          {active.map((buddy, index) => (
            <BuddyRow
              key={buddy.inboxId}
              buddy={buddy}
              subtitle={summaries.get(buddy.inboxId)}
              last={index === active.length - 1}
            />
          ))}
        </BuddiesSection>
      )}
      {!searching && pending > 0 && (
        <BuddiesSection>
          <Button
            accessibilityRole='button'
            accessibilityState={{ expanded: showPending }}
            onPress={() => setExpanded(!showPending)}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingHorizontal: 16,
              minHeight: 54,
              paddingVertical: 12,
            }}
          >
            <LucideIcon icon={Clock3} size={18} color={theme.colors.textAlt} />
            <Text style={{ flex: 1, fontFamily: theme.fonts.semiBold }}>
              {i18n.t('buddies_pending', { count: pending })}
            </Text>
            <LucideIcon
              icon={showPending ? ChevronUp : ChevronDown}
              size={18}
              color={theme.colors.textAlt}
            />
          </Button>
          {showPending && (
            <View
              style={{ borderTopWidth: 1, borderColor: theme.colors.border }}
            >
              {waiting.map((buddy, index) => (
                <BuddyRow
                  key={buddy.inboxId}
                  buddy={buddy}
                  last={index === pending - 1}
                />
              ))}
              {unused.map((invite, index) => (
                <PendingInviteRow
                  key={invite.inviteId}
                  invite={invite}
                  last={index === unused.length - 1}
                />
              ))}
            </View>
          )}
        </BuddiesSection>
      )}
    </View>
  )
}
