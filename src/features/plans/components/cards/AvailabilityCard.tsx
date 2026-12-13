import { SlidersHorizontal as AvailabilityIcon } from 'lucide-react-native'
import moment from 'moment'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { useShallow } from 'zustand/react/shallow'
import AvailabilityOnboardingSheet from '@/components/AvailabilityOnboardingSheet'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useLocalDay from '@/hooks/useLocalDay'
import useStartOfWeek from '@/hooks/useStartOfWeek'
import i18n from '@/lib/locales'
import { formatNumber } from '@/lib/numbers'
import { usePreferences } from '@/stores/preferences'
import { computeMonthAvailability } from '@/features/plans/lib/scheduleCardStats'
import ScheduleStatCard from '@/features/plans/components/cards/ScheduleStatCard'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

export default function AvailabilityCard({
  month,
  year,
  size,
  editing,
}: ScheduleCardProps) {
  const theme = useTheme()
  const today = useLocalDay()
  const startOfWeek = useStartOfWeek()
  const { offDays, meetingDays } = usePreferences(
    useShallow((s) => ({
      offDays: s.offDays,
      meetingDays: s.meetingDays,
    }))
  )
  const [sheetOpen, setSheetOpen] = useState(false)

  const stats = computeMonthAvailability({
    month,
    year,
    today,
    offDays,
    meetingDays,
  })

  const weekdaysMin = moment.weekdaysMin()
  const orderedDays = Array.from({ length: 7 }, (_, i) => (startOfWeek + i) % 7)
  const wide = size === 'wide'

  const shownCount =
    stats.tense === 'past' ? stats.totalOpenDays : stats.openDaysRemaining
  const unconfigured = offDays.length === 0 && meetingDays.length === 0

  const legend = [
    {
      key: 'available',
      label: i18n.t('scheduleCards.availability.legendAvailable'),
      color: theme.colors.accent,
    },
    {
      key: 'meeting',
      label: i18n.t('scheduleCards.availability.legendMeeting'),
      color: theme.colors.warn,
    },
    {
      key: 'unavailable',
      label: i18n.t('scheduleCards.availability.legendUnavailable'),
      color: theme.colors.textAlt,
    },
  ]

  const unitLabel = i18n.t(
    stats.tense === 'past'
      ? 'scheduleCards.availability.openDaysUnit'
      : 'scheduleCards.availability.openDaysLeftUnit',
    { count: shownCount }
  )

  const card = (
    <ScheduleStatCard
      icon={AvailabilityIcon}
      title={i18n.t('scheduleCards.availability.title')}
      value={formatNumber(shownCount)}
      suffix={unitLabel}
      caption={
        unconfigured ? i18n.t('scheduleCards.availability.tapToSet') : undefined
      }
      size={size}
      headerTrailing={
        !editing ? (
          <LucideIcon
            icon={ChevronForwardIcon}
            size={12}
            color={theme.colors.textAlt}
          />
        ) : undefined
      }
      footer={
        wide ? (
          <View style={{ gap: 10, paddingTop: 4 }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {orderedDays.map((day) => {
                const isOff = offDays.includes(day)
                const isMeeting = meetingDays.includes(day)
                const bg = isOff
                  ? theme.colors.backgroundLighter
                  : isMeeting
                    ? theme.colors.warnTranslucent
                    : theme.colors.accentTranslucent
                const fg = isOff
                  ? theme.colors.textAlt
                  : isMeeting
                    ? theme.colors.warnText
                    : theme.colors.accent
                return (
                  <View
                    key={day}
                    style={{
                      flex: 1,
                      alignItems: 'center',
                      paddingVertical: 6,
                      borderRadius: theme.numbers.borderRadiusSm,
                      backgroundColor: bg,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: theme.fontSize('xs'),
                        fontFamily: theme.fonts.semiBold,
                        color: fg,
                      }}
                    >
                      {weekdaysMin[day]}
                    </Text>
                  </View>
                )
              })}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              {legend.map((item) => (
                <View
                  key={item.key}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
                >
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      backgroundColor: item.color,
                    }}
                  />
                  <Text
                    style={{
                      fontSize: theme.fontSize('xs'),
                      color: theme.colors.textAlt,
                    }}
                  >
                    {item.label}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ) : undefined
      }
    />
  )

  return (
    <>
      {editing ? (
        card
      ) : (
        <Pressable
          onPress={() => setSheetOpen(true)}
          accessibilityRole='button'
          accessibilityLabel={`${i18n.t('scheduleCards.availability.title')}. ${formatNumber(shownCount)} ${unitLabel}`}
          style={({ pressed }) => [
            { flex: 1 },
            pressed ? { opacity: 0.75 } : null,
          ]}
        >
          {card}
        </Pressable>
      )}
      <AvailabilityOnboardingSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
      />
    </>
  )
}
