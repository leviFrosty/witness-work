import { useMemo, useState } from 'react'
import { View } from 'react-native'
import moment from 'moment'
import {
  CalendarDays,
  ChevronDown,
  ChevronUp,
  TriangleAlert,
} from 'lucide-react-native'
import PlanLocationLink from '@/components/PlanLocationLink'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import useReadableAccent from '@/hooks/useReadableAccent'
import { formatTime } from '@/lib/dates'
import { alignText } from '@/lib/direction'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import { useFormattedMinutesConcise } from '@/lib/minutes'
import { formatPlanWhen } from '@/lib/planWhen'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import { invitationPreview } from '../lib/invitationPreview'
import type { InvitationConflict } from '../lib/invitationConflicts'
import { organizerMinutes } from '../lib/linkedPlans'
import type { IncomingShare } from '../lib/state'
import { useBuddies } from '../stores/buddiesStore'

const label = (item: InvitationConflict) =>
  item.title ||
  i18n.t(
    item.kind === 'followUp'
      ? 'buddies_followUp'
      : item.kind === 'invitation'
        ? 'buddies_conflictInvitation'
        : 'plan'
  )

function when(day: string, start?: number, minutes?: number) {
  return formatPlanWhen({
    date: moment(day, 'YYYY-MM-DD').toDate(),
    startTimeInMinutes: start,
    anytime: start === undefined,
    minutes,
  })
}

type Preview = ReturnType<typeof invitationPreview>

function Timeline({ title, preview }: { title: string; preview: Preview }) {
  const { colors, fonts, numbers } = useTheme()
  const accent = useReadableAccent()
  const { ticks, from, height, scale, blocks } = preview
  const gutter = 60
  return (
    <View
      testID='invitation-timeline'
      style={{
        height: height + 24,
        borderRadius: numbers.borderRadiusMd,
        borderCurve: 'continuous',
        backgroundColor: colors.card,
        overflow: 'hidden',
      }}
    >
      {ticks.map((time) => (
        <View
          key={time}
          style={{
            position: 'absolute',
            top: ((time - from) / 60000) * scale,
            start: 0,
            end: 0,
            height: 24,
            alignItems: 'center',
            flexDirection: 'row',
          }}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              width: gutter,
              paddingHorizontal: 6,
              textAlign: alignText('end'),
              color: colors.textAlt,
              fontSize: 11,
            }}
          >
            {formatTime(time).replace(':00', '')}
          </Text>
          <View
            style={{ flex: 1, height: 1, backgroundColor: colors.border }}
          />
          {scale * 60 >= 50 && (
            <View
              style={{
                position: 'absolute',
                start: gutter,
                end: 0,
                top: 12 + 30 * scale,
                borderTopWidth: 1,
                borderColor: colors.border,
                borderStyle: 'dashed',
              }}
            />
          )}
        </View>
      ))}
      <View
        style={{
          position: 'absolute',
          start: gutter,
          end: 4,
          top: 12,
          height,
          borderStartWidth: 1,
          borderColor: colors.border,
        }}
      >
        {blocks.map(({ item, s, m, start, end, column, columns }) => {
          const name = item ? label(item) : title
          const size = m * scale
          const color = item ? colors.text : accent
          return (
            <View
              key={item?.key ?? 'invitation'}
              accessible
              accessibilityLabel={
                item
                  ? [name, when(item.day, item.start, item.minutes)].join(', ')
                  : name
              }
              style={{
                position: 'absolute',
                top: s * scale,
                height: Math.max(5, size),
                start: `${(column * 100) / columns}%`,
                width: `${100 / columns}%`,
                padding: 1,
              }}
            >
              <View
                style={{
                  flex: 1,
                  overflow: 'hidden',
                  borderRadius: numbers.borderRadiusSm,
                  borderCurve: 'continuous',
                  backgroundColor: item ? colors.border : colors.accentBubble,
                  borderStartWidth: 4,
                  borderStartColor: item ? colors.textAlt : accent,
                  paddingHorizontal: 6,
                  paddingTop: size >= 38 ? 6 : 0,
                  justifyContent: size >= 38 ? 'flex-start' : 'center',
                }}
              >
                {size >= 20 && (
                  <Text
                    numberOfLines={size >= 48 ? 2 : 1}
                    style={{ fontSize: 12, fontFamily: fonts.semiBold, color }}
                  >
                    {name}
                  </Text>
                )}
                {size >= 66 && (
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    style={{ fontSize: 11, color }}
                  >
                    {i18n.t('planDetails_timeRange', {
                      start: formatTime(start),
                      end: formatTime(end),
                    })}
                  </Text>
                )}
              </View>
            </View>
          )
        })}
      </View>
    </View>
  )
}

export default function InvitationPreview({ share }: { share: IncomingShare }) {
  const { colors, fonts, fontSize } = useTheme()
  const accent = useReadableAccent()
  const { now } = useNow()
  const [expanded, setExpanded] = useState(true)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const visits = useConversations((s) => s.conversations)
  const incomingShares = useBuddies((s) => s.incomingShares)
  const includeShared = useLab('buddyPlanning')
  const preview = useMemo(
    () =>
      invitationPreview(share, {
        dayPlans,
        recurringPlans,
        visits,
        incomingShares,
        now,
        includeShared,
      }),
    [
      share,
      dayPlans,
      recurringPlans,
      visits,
      incomingShares,
      now,
      includeShared,
    ]
  )
  const { title, location, d, s } = share.details
  const name = title || i18n.t('plan')
  const minutes = organizerMinutes(share)
  const duration = useFormattedMinutesConcise(minutes)
  const subtitle = [when(d, s, minutes), duration].join(' · ')
  const hasPreview = s !== undefined || preview.list.length > 0
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 18, gap: 12 }}>
      <Button
        testID='invitation-summary'
        accessibilityRole={hasPreview ? 'button' : 'header'}
        accessibilityLabel={[name, subtitle].join(', ')}
        accessibilityState={hasPreview ? { expanded } : undefined}
        disabled={!hasPreview}
        onPress={() => setExpanded(!expanded)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 48,
        }}
      >
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 18,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.accentBubble,
          }}
        >
          <LucideIcon icon={CalendarDays} size={20} color={accent} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text
            style={{ fontSize: fontSize('lg'), fontFamily: fonts.semiBold }}
          >
            {name}
          </Text>
          <Text style={{ fontSize: fontSize('sm'), color: colors.textAlt }}>
            {subtitle}
          </Text>
        </View>
        {hasPreview && (
          <LucideIcon
            icon={expanded ? ChevronUp : ChevronDown}
            size={20}
            color={colors.textAlt}
          />
        )}
      </Button>
      {expanded && s !== undefined && (
        <Timeline title={name} preview={preview} />
      )}
      {expanded &&
        preview.list.map((item) => (
          <View key={item.key} style={{ gap: 2 }}>
            <Text style={{ fontFamily: fonts.medium }}>{label(item)}</Text>
            <Text style={{ fontSize: fontSize('sm'), color: colors.textAlt }}>
              {when(item.day, item.start, item.minutes)}
            </Text>
          </View>
        ))}
      {preview.conflicts.length > 0 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <LucideIcon icon={TriangleAlert} size={16} color={colors.warnText} />
          <Text
            style={{
              flex: 1,
              fontSize: fontSize('sm'),
              color: colors.warnText,
              fontFamily: fonts.medium,
            }}
          >
            {i18n.t('buddies_conflictTitle')}
          </Text>
        </View>
      )}
      {location && <PlanLocationLink location={location} />}
    </View>
  )
}
