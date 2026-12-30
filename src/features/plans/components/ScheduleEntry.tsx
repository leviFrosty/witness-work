import { useNavigation } from '@react-navigation/native'
import { Clock, Repeat, Users, CalendarDays, MapPin } from 'lucide-react-native'
import { Alert, View } from 'react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import LucideIcon from '@/components/ui/LucideIcon'
import useTheme from '@/contexts/theme'
import useOpenContact from '@/hooks/useOpenContact'
import useReadableAccent from '@/hooks/useReadableAccent'
import { analytics } from '@/lib/analytics'
import { formatStartTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { useFormattedMinutesConcise } from '@/lib/minutes'
import { planTypeLabel } from '@/lib/planTypeLabel'
import useCategories from '@/stores/categories'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'
import type { CalendarEntry } from '../lib/calendarEntries'
import { clockLabel } from '../lib/planTime'

function useOpenEntry(entry: CalendarEntry) {
  const navigation = useNavigation<RootStackNavigation>()
  const openContact = useOpenContact()
  return () => {
    const { target } = entry
    analytics.capture('schedule_day_entry_opened', { source: target.kind })
    switch (target.kind) {
      case 'day':
        return navigation.navigate('Plan Details', { dayPlanId: target.id })
      case 'recurring':
        return navigation.navigate('Plan Details', {
          recurringPlanId: target.id,
          date: target.date.toISOString(),
        })
      case 'report':
        if (target.report.rollover)
          return Alert.alert(
            i18n.t('timeRollover_cantEdit_title'),
            i18n.t('timeRollover_cantEdit_description')
          )
        return navigation.navigate('Add Time', {
          existingReport: JSON.stringify(target.report),
        })
      case 'followUp':
        if (target.contact.shared?.scope === 'followUp')
          return openContact({ id: target.contact.id })
        return navigation.navigate('Visit Details', {
          visitId: target.visit.id,
        })
      case 'share': {
        const { from, shareId, type } = target.share
        if (type === 'followUp')
          return navigation.navigate('Follow-Up Invitation', { from, shareId })
        return navigation.navigate('Plan Details', { share: { from, shareId } })
      }
    }
  }
}

export default function ScheduleEntry({
  entry,
  height,
}: {
  entry: CalendarEntry
  height?: number
}) {
  const { colors, fonts, numbers } = useTheme()
  const accent = useReadableAccent()
  const categories = useCategories((s) => s.categories)
  const protectedMode = usePreferences((s) => s.dataProtectionMode)
  const onPress = useOpenEntry(entry)
  const { target, start, minutes } = entry
  const followUp =
    target.kind === 'followUp' ||
    (target.kind === 'share' && target.share.type === 'followUp')
  const pending = target.kind === 'share' && target.share.status === 'pending'
  const report = target.kind === 'report'
  const duration = useFormattedMinutesConcise(minutes ?? 0)
  const title = followUp
    ? target.kind === 'followUp' && !protectedMode
      ? i18n.t('buddies_followUpWith', { name: target.contact.name })
      : i18n.t('buddies_followUp')
    : report && target.report.rollover
      ? i18n.t('timeRollover_rowLabel')
      : entry.title ||
        (entry.categoryId
          ? planTypeLabel(entry, categories)
          : i18n.t(report ? 'timeReports' : 'plan'))
  const when =
    start === undefined
      ? [!report && i18n.t('planAnytime'), duration].filter(Boolean).join(' · ')
      : minutes
        ? i18n.t('planDetails_timeRange', {
            start: formatStartTime(start),
            end: clockLabel(start + minutes),
          })
        : formatStartTime(start)
  const detail = pending
    ? i18n.t('buddies_conflictInvitation') + ' · ' + when
    : when
  const icon = followUp
    ? MapPin
    : report
      ? Clock
      : target.kind === 'recurring'
        ? Repeat
        : target.kind === 'share'
          ? Users
          : CalendarDays
  const tint = followUp ? colors.purple : pending ? colors.orange : accent
  const compact = height !== undefined && height < 58
  return (
    <Button
      noTransform
      pointerEffect='tint'
      onPress={onPress}
      testID={'calendar-' + entry.key}
      accessibilityLabel={[title, detail].join(', ')}
      style={{
        ...(height
          ? { flex: 1, marginVertical: 2 }
          : { minHeight: 54, maxWidth: 260, paddingVertical: 7 }),
        borderRadius: numbers.borderRadiusSm,
        borderCurve: 'continuous',
        overflow: 'hidden',
        backgroundColor: followUp
          ? colors.purpleAlt
          : pending
            ? colors.orangeTranslucent
            : colors.accentBubble,
        borderStartWidth: 4,
        borderStartColor: tint,
        paddingHorizontal: 10,
        justifyContent: compact ? 'center' : 'flex-start',
        paddingTop: compact ? 0 : height ? 10 : 7,
        gap: 3,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <LucideIcon icon={icon} color={tint} size={14} />
        <Text
          numberOfLines={height && height >= 88 ? 2 : 1}
          style={{
            flexShrink: 1,
            fontFamily: fonts.semiBold,
            fontSize: 14,
            color: colors.text,
          }}
        >
          {title}
        </Text>
        {compact && (
          <Text
            numberOfLines={1}
            style={{ color: colors.text, fontSize: 12, flexShrink: 1 }}
          >
            {detail}
          </Text>
        )}
      </View>
      {!compact && (
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          style={{ fontSize: 12, color: colors.text }}
        >
          {detail}
        </Text>
      )}
    </Button>
  )
}
