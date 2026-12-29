import Animated from 'react-native-reanimated'
import ListRowMotion, { rowTransition } from '@/components/ui/ListRowMotion'
import {
  BellOff as BellOffIcon,
  Check as CheckIcon,
  Clock as ClockIcon,
  TriangleAlert as TriangleAlertIcon,
} from 'lucide-react-native'
import moment from 'moment'
import { RefObject } from 'react'
import { View } from 'react-native'
import { AppIcon } from '@/components/ui/LucideIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { withAlpha } from '@/lib/color'
import { formatDate, formatMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { Visit } from '@/types/visit'
import VisitOutcomeMarker from '@/features/contacts/components/VisitOutcomeMarker'
import VisitTimelineCard from '@/features/contacts/components/VisitTimelineCard'
import useProgressiveCount from '@/features/contacts/hooks/useProgressiveCount'
import { visitDayLabel } from '@/lib/visitDates'
import {
  FollowUpState,
  followUpState,
  gapBetween,
  visitOutcome,
} from '@/features/contacts/lib/visitTimeline'

const RAIL = 26
const NODE = 24

const FIRST_CARDS = 8

const LONG_GAP_DAYS = 28
const CARD_BATCH = 8

const FOLLOW_UP: Record<
  FollowUpState,
  {
    icon: AppIcon
    label:
      | 'followUpUpcoming'
      | 'followUpKept'
      | 'followUpMissed'
      | 'followUpDismissed'
  }
> = {
  upcoming: { icon: ClockIcon, label: 'followUpUpcoming' },
  kept: { icon: CheckIcon, label: 'followUpKept' },
  missed: { icon: TriangleAlertIcon, label: 'followUpMissed' },
  dismissed: { icon: BellOffIcon, label: 'followUpDismissed' },
}

const FollowUpNode = ({ state }: { state: FollowUpState }) => {
  const theme = useTheme()
  const filled =
    state === 'missed'
      ? theme.colors.warn
      : state === 'dismissed'
        ? null
        : theme.colors.text
  return (
    <View
      style={{
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: filled ?? theme.colors.card,
        borderWidth: filled ? 3 : 1.5,
        borderStyle: filled ? 'solid' : 'dashed',
        borderColor: filled ? withAlpha(filled, 0x40) : theme.colors.textAlt,
      }}
    >
      <LucideIcon
        icon={FOLLOW_UP[state].icon}
        size={10}
        color={filled ? theme.colors.card : theme.colors.textAlt}
      />
    </View>
  )
}

const RailConnector = ({
  visit,
  newer,
  state,
}: {
  visit: Visit
  newer?: Visit
  state: FollowUpState | null
}) => {
  const theme = useTheme()
  const gap =
    newer &&
    moment(newer.date).diff(moment(visit.date), 'days') >= LONG_GAP_DAYS
      ? gapBetween(new Date(newer.date), new Date(visit.date))
      : null
  if (!gap && !state) return <View style={{ height: 10 }} />
  const followUp = visit.followUp
  const labelColor =
    state === 'missed'
      ? theme.colors.warnText
      : state === 'dismissed'
        ? theme.colors.textAlt
        : theme.colors.text
  const textStyle = { fontSize: theme.fontSize('sm'), lineHeight: 18 }
  return (
    <View style={{ flexDirection: 'row', paddingVertical: 9, minHeight: 30 }}>
      <View style={{ width: RAIL, alignItems: 'center' }}>
        {state && <FollowUpNode state={state} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4, paddingLeft: 21 }}>
        {gap && (
          <Text
            style={{
              fontSize: theme.fontSize('xs') + 1,
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('contactDetails.gapEarlier', { gap })}
          </Text>
        )}
        {state && followUp && (
          <Text style={textStyle}>
            <Text
              style={{
                ...textStyle,
                fontFamily: theme.fonts.semiBold,
                color: labelColor,
              }}
            >
              {i18n.t(`contactDetails.${FOLLOW_UP[state].label}`)}
            </Text>
            <Text style={{ ...textStyle, color: theme.colors.textAlt }}>
              {` · ${
                state === 'upcoming'
                  ? visitDayLabel(followUp.date)
                  : formatMonthDayCompact(moment(followUp.date))
              }`}
            </Text>
            {followUp.topic?.trim() ? (
              <Text style={textStyle}>{` · ${followUp.topic.trim()}`}</Text>
            ) : null}
          </Text>
        )}
      </View>
    </View>
  )
}

type Props = {
  visits: Visit[]

  featuredVisitId?: string
  highlightedVisitId?: string
  highlightedRef: RefObject<View | null>
  showAuthor?: boolean
  myMemberId?: string
}

const VisitTimeline = ({
  visits,
  featuredVisitId,
  highlightedVisitId,
  highlightedRef,
  showAuthor = false,
  myMemberId,
}: Props) => {
  const theme = useTheme()
  const now = new Date()
  const oldest = visits[visits.length - 1]

  const shown = useProgressiveCount(visits.length, {
    first: FIRST_CARDS,
    batch: CARD_BATCH,
    atLeast: visits.findIndex((visit) => visit.id === highlightedVisitId) + 1,
  })

  return (
    <View>
      <View
        style={{
          position: 'absolute',
          left: RAIL / 2 - 1,
          top: 12,
          bottom: 30,
          width: 2,
          backgroundColor: theme.colors.border,
        }}
      />
      {visits.slice(0, shown).map((visit, index) => {
        const raw = followUpState(visit, visits, now)

        const state = featuredVisitId === visit.id ? null : raw
        const newer = index > 0 ? visits[index - 1] : undefined
        const highlighted = visit.id === highlightedVisitId
        return (
          <Animated.View layout={rowTransition} key={visit.id}>
            {(newer || state) && (
              <RailConnector visit={visit} newer={newer} state={state} />
            )}
            <View
              ref={highlighted ? highlightedRef : undefined}
              style={{ flexDirection: 'row' }}
            >
              <View
                style={{ width: RAIL, alignItems: 'center', paddingTop: 13 }}
              >
                <VisitOutcomeMarker
                  outcome={visitOutcome(visit)}
                  size={NODE}
                  withIcon
                />
              </View>
              <View style={{ flex: 1, minWidth: 0, paddingLeft: 6 }}>
                <ListRowMotion kind='visit' id={visit.id}>
                  <VisitTimelineCard
                    visit={visit}
                    highlighted={highlighted}
                    showAuthor={showAuthor}
                    myMemberId={myMemberId}
                  />
                </ListRowMotion>
              </View>
            </View>
          </Animated.View>
        )
      })}
      {oldest && visits.length > FIRST_CARDS && shown >= visits.length && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            marginTop: 14,
            gap: 9,
            paddingLeft: RAIL / 2 - 4.5,
          }}
        >
          <View
            style={{
              width: 9,
              height: 9,
              borderRadius: 2,
              transform: [{ rotate: '45deg' }],
              backgroundColor: theme.colors.textAlt,
            }}
          />
          <Text
            style={{
              fontSize: theme.fontSize('xs') + 1,
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('contactDetails.firstVisit', {
              date: formatDate(oldest.date, { style: 'medium' }),
            })}
          </Text>
        </View>
      )}
    </View>
  )
}

export default VisitTimeline
