import moment from 'moment'
import { View } from 'react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import {
  formatDateTime,
  formatTime,
  formatWeekdayMonthDayCompact,
} from '@/lib/dates'
import i18n from '@/lib/locales'
import type { FollowUpProposal } from '@/types/visit'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'

function formatCompactWhen(date: Date, sameYear: boolean): string {
  if (!sameYear) return formatDateTime(date, { style: 'medium' })
  return `${formatWeekdayMonthDayCompact(moment(date))}, ${formatTime(date)}`
}

export default function FollowUpProposalCallout({
  proposal,
  currentDate,
  currentTopic,
  proposerColor,
  onAccept,
  onDecline,
  onCounter,
}: {
  proposal: FollowUpProposal
  currentDate: Date
  currentTopic?: string
  proposerColor?: string
  onAccept?: (proposal: FollowUpProposal) => void
  onDecline?: (proposal: FollowUpProposal) => void
  onCounter?: (proposal: FollowUpProposal) => void
}) {
  const theme = useTheme()
  const nextTopic = proposal.proposedTopic?.trim()
  const topicChanged =
    Boolean(nextTopic) && nextTopic !== (currentTopic?.trim() ?? '')
  const nowYear = new Date().getFullYear()
  const sameYear =
    currentDate.getFullYear() === nowYear &&
    proposal.proposedDate.getFullYear() === nowYear

  return (
    <View
      testID={`proposal-banner-${proposal.id}`}
      style={{
        marginTop: 6,
        padding: 14,
        borderRadius: 14,
        backgroundColor: theme.colors.backgroundLighter,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <SharedPersonAvatar
          name={proposal.fromName}
          color={proposerColor}
          size={24}
        />
        <Text
          style={{
            flex: 1,
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('sm') + 1,
          }}
        >
          {topicChanged
            ? i18n.t('followUpProposals.bannerTopicTitle', {
                name: proposal.fromName,
              })
            : i18n.t('followUpProposals.bannerTitle', {
                name: proposal.fromName,
              })}
        </Text>
      </View>
      <View style={{ gap: 4 }}>
        <Text style={{ fontSize: theme.fontSize('sm'), lineHeight: 19 }}>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {formatCompactWhen(currentDate, sameYear)}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {' → '}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.text,
            }}
          >
            {formatCompactWhen(proposal.proposedDate, sameYear)}
          </Text>
        </Text>
        {topicChanged && nextTopic ? (
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.text,
            }}
          >
            {nextTopic}
          </Text>
        ) : null}
        {proposal.note ? (
          <Text
            numberOfLines={2}
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {`“${proposal.note}”`}
          </Text>
        ) : null}
      </View>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button
            testID={`proposal-accept-${proposal.id}`}
            onPress={() => onAccept?.(proposal)}
            style={{
              flex: 1,
              minHeight: MIN_TOUCH_TARGET,
              borderRadius: 999,
              paddingHorizontal: 14,
              backgroundColor: theme.colors.accentTranslucent,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.accent,
              }}
            >
              {i18n.t('followUpProposals.acceptChange')}
            </Text>
          </Button>
          <Button
            testID={`proposal-decline-${proposal.id}`}
            onPress={() => onDecline?.(proposal)}
            style={{
              flex: 1,
              minHeight: MIN_TOUCH_TARGET,
              borderRadius: 999,
              paddingHorizontal: 14,
              backgroundColor: theme.colors.card,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.text,
              }}
            >
              {i18n.t('followUpProposals.keepOriginal')}
            </Text>
          </Button>
        </View>
        {onCounter ? (
          <Button
            testID={`proposal-counter-${proposal.id}`}
            onPress={() => onCounter(proposal)}
            style={{
              minHeight: MIN_TOUCH_TARGET,
              borderRadius: 999,
              paddingHorizontal: 14,
              backgroundColor: theme.colors.card,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
              }}
            >
              {i18n.t('followUpProposals.counterWithAnother')}
            </Text>
          </Button>
        ) : null}
      </View>
    </View>
  )
}
