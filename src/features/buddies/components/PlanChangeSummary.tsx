import moment from 'moment'
import { View } from 'react-native'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { formatStartTime, formatWeekdayMonthDayCompact } from '@/lib/dates'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import { formatMinutes } from '@/lib/minutes'
import { formatPlanLocation } from '@/lib/placeSearch'
import { usePreferences } from '@/stores/preferences'
import type { PlanChange } from '@/features/buddies/lib/planChanges'
import type { ShareDetails } from '@/features/buddies/lib/schemas'

export default function PlanChangeSummary({
  change,
  details,
  inset,
}: {
  change?: PlanChange
  details: ShareDetails
  inset?: boolean
}) {
  const theme = useTheme()
  const enabled = useLab('buddyPlanning')
  const format = usePreferences((state) => state.timeDisplayFormat)
  if (!change || (!enabled && !change.reconfirm)) return null

  const { before } = change
  const whenChanged = before.d !== details.d || before.s !== details.s
  const placeChanged =
    JSON.stringify(before.location) !== JSON.stringify(details.location)
  const describe = (plan: ShareDetails) => {
    const place = plan.location && formatPlanLocation(plan.location)
    return [
      before.title !== details.title &&
        (plan.title || i18n.t('buddies_noTitle')),
      whenChanged && formatWeekdayMonthDayCompact(moment(plan.d, 'YYYY-MM-DD')),
      whenChanged &&
        (plan.s === undefined
          ? i18n.t('planAnytime')
          : formatStartTime(plan.s)),
      before.m !== details.m &&
        plan.m &&
        formatMinutes(plan.m, format).formatted,
      placeChanged &&
        (place
          ? [place.primary, place.secondary].filter(Boolean).join(', ')
          : i18n.t('buddies_noPlace')),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const oldValue = describe(before)
  const newValue = describe(details)
  const muted = { color: theme.colors.textAlt, fontSize: theme.fontSize('sm') }
  return (
    <View
      style={{
        gap: 4,
        paddingHorizontal: inset ? 16 : 0,
        paddingTop: inset ? 16 : 0,
      }}
    >
      {oldValue ? (
        <Text style={muted}>
          {i18n.t('buddies_previousPlan', { value: oldValue })}
        </Text>
      ) : null}
      {newValue ? (
        <Text style={{ fontFamily: theme.fonts.semiBold }}>
          {i18n.t('buddies_updatedPlan', { value: newValue })}
        </Text>
      ) : null}
      {change.noteChanged ? (
        <Text style={muted}>{i18n.t('buddies_noteChanged')}</Text>
      ) : null}
      {change.reconfirm ? <Text>{i18n.t('buddies_reconfirmPlan')}</Text> : null}
    </View>
  )
}
