import { analytics } from '@/lib/analytics'
import { attendanceLabel, attendanceSummary } from '@/lib/buddyAttendanceText'
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import moment from 'moment'
import {
  CalendarDays as CalendarDaysIcon,
  UserRound as UserRoundIcon,
} from 'lucide-react-native'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import ContextMenu, {
  type ContextMenuEntries,
} from '@/components/ui/ContextMenu'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import { formatStartTime, formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { formatMinutes } from '@/lib/minutes'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'
import useReplyDelivery from '@/features/buddies/hooks/useReplyDelivery'
import type { ShareReply } from '@/features/buddies/lib/schemas'
import { shareRefFromKey } from '@/features/buddies/lib/state'
import { isTogether, type TogetherItem } from '@/features/buddies/lib/together'

export default function BuddyTogetherRow({
  item,
  buddyName,
  avatar,
  last,
  busy,
  onAnswer,
}: {
  item: TogetherItem
  buddyName: string

  avatar?: ReactNode
  last: boolean
  busy: boolean
  onAnswer: (reply: ShareReply) => void
}) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const { timeDisplayFormat, dataProtectionMode } = usePreferences()
  const { details } = item
  const isFollowUp = item.type === 'followUp'

  const title = isFollowUp
    ? details.firstName && !dataProtectionMode
      ? i18n.t('buddies_followUpWith', { name: details.firstName })
      : i18n.t('buddies_followUp')
    : details.title || i18n.t('buddies_plan')
  const when = [
    formatWeekdayMonthDayCompact(moment(details.d, 'YYYY-MM-DD')),
    details.s === undefined ? undefined : formatStartTime(details.s),
    details.m === undefined
      ? undefined
      : formatMinutes(details.m, timeDisplayFormat).formatted,
  ]
    .filter(Boolean)
    .join(' · ')

  const going = isTogether(item)
  const single =
    item.direction === 'outgoing' && item.attendees.length === 1
      ? item.attendees[0]
      : undefined
  const declined =
    item.direction === 'incoming'
      ? item.status === 'declined'
      : item.attendees.every((person) => person.status === 'declined')
  const replyDelivery = useReplyDelivery(
    item.direction === 'incoming' ? item.shareKey : undefined
  ).label
  const status =
    item.direction === 'incoming'
      ? i18n.t(going ? 'buddies_answeredGoing' : 'buddies_answeredDeclined')
      : !single
        ? attendanceSummary(item.attendees)
        : single.status === 'going' || single.status === 'declined'
          ? i18n.t(
              going ? 'buddies_notifReplyGoing' : 'buddies_notifReplyDeclined',
              { name: buddyName }
            )
          : [avatar ? buddyName : undefined, attendanceLabel(single.status)]
              .filter(Boolean)
              .join(' · ')

  const { planId } = item
  const recurringPlanId =
    item.direction === 'outgoing' ? item.recurringPlanId : undefined
  const visitId = item.direction === 'outgoing' ? item.visitId : undefined

  const share =
    item.direction === 'incoming' ? shareRefFromKey(item.shareKey) : undefined
  const navigate =
    share && isFollowUp
      ? () => navigation.navigate('Follow-Up Invitation', share)
      : recurringPlanId
        ? () =>
            navigation.navigate('Plan Details', {
              recurringPlanId,
              date: moment(details.d, 'YYYY-MM-DD').hour(12).toISOString(),
            })
        : planId || share
          ? () =>
              navigation.navigate('Plan Details', { dayPlanId: planId, share })
          : visitId
            ? () => navigation.navigate('Visit Details', { visitId })
            : undefined

  const open =
    navigate &&
    (() => {
      if (item.direction === 'outgoing') {
        analytics.capture('buddy_attendance_opened', {
          type: item.type,
          group: item.attendees.length > 1,
          has_going: going,
          awaiting_reply: item.attendees.some(
            (person) => person.status === 'invited'
          ),
          has_unsent: item.attendees.some(
            (person) => person.status === 'unsent'
          ),
        })
      }
      navigate()
    })

  const changeAnswer: ContextMenuEntries =
    item.direction === 'incoming'
      ? [
          going
            ? {
                id: 'declined',
                title: i18n.t('buddies_cantMakeIt'),
                systemImage: 'xmark.circle',
                onPress: () => onAnswer('declined'),
              }
            : {
                id: 'going',
                title: i18n.t('buddies_going'),
                systemImage: 'checkmark.circle',
                onPress: () => onAnswer('going'),
              },
        ]
      : []

  return (
    <XView
      style={{
        borderBottomWidth: last ? 0 : 1,
        borderColor: theme.colors.border,
        opacity: declined ? 0.6 : 1,
      }}
    >
      <ContextMenu
        style={{ flex: 1 }}
        onPress={open}
        actions={[
          open && {
            id: 'open',
            title: i18n.t('open'),
            systemImage: 'arrow.up.forward.app',
            onPress: open,
          },
          ...changeAnswer,
        ]}
        accessibilityLabel={[
          avatar && item.direction === 'incoming' ? buddyName : undefined,
          title,
          when,
          status,
          replyDelivery,
        ]
          .filter(Boolean)
          .join(', ')}
      >
        <XView
          style={{
            gap: 12,
            paddingVertical: 12,
            paddingLeft: 15,
            paddingRight: item.direction === 'incoming' ? 0 : 15,
          }}
        >
          {avatar ?? (
            <LucideIcon
              icon={isFollowUp ? UserRoundIcon : CalendarDaysIcon}
              size={18}
              color={theme.colors.textAlt}
            />
          )}
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              numberOfLines={1}
              style={{ fontFamily: theme.fonts.semiBold }}
            >
              {title}
            </Text>
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {when}
            </Text>
            <Text
              style={{
                color: going ? theme.colors.accent : theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {status}
              {replyDelivery ? (
                <Text
                  style={{
                    color: theme.colors.textAlt,
                    fontSize: theme.fontSize('sm'),
                  }}
                >
                  {` · ${replyDelivery}`}
                </Text>
              ) : null}
            </Text>
          </View>
          {open ? (
            <LucideIcon
              icon={ChevronForwardIcon}
              size={18}
              color={theme.colors.textAlt}
            />
          ) : null}
        </XView>
      </ContextMenu>
      {item.direction === 'incoming' ? (
        <View
          style={{ paddingLeft: 12, paddingRight: 15 }}
          pointerEvents={busy ? 'none' : 'auto'}
        >
          <PullDownMenu
            actions={changeAnswer}
            accessibilityLabel={i18n.t('buddies_changeAnswer')}
            triggerSize={16}
          />
        </View>
      ) : null}
    </XView>
  )
}
