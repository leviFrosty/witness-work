import type { ComponentProps } from 'react'
import { View } from 'react-native'
import useNow from '@/hooks/useNow'
import usePublisher from '@/hooks/usePublisher'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import useServiceStreak from '@/hooks/useServiceStreak'
import useUser from '@/hooks/useUser'
import i18n from '@/lib/locales'
import { dayPlansOnLocalDay } from '@/lib/dayPlansByDay'
import { localDayKey, storedDayKey } from '@/lib/normalizeDate'
import { plannedMinutesForDay } from '@/lib/recurrence'
import {
  adjustedMinutesForSpecificMonth,
  getMonthsReports,
  isCountableEntry,
} from '@/lib/serviceReport'
import { usePreferences } from '@/stores/preferences'
import { useServiceReport } from '@/stores/serviceReport'
import GreetingText from '@/features/profile/components/GreetingText'
import HomeStreakChip from '@/features/profile/components/HomeStreakChip'
import { pickGreeting } from '@/features/profile/lib/greeting'
import { useShallow } from 'zustand/react/shallow'

const HomeGreeting = ({
  buddyStreaks,
}: Pick<ComponentProps<typeof HomeStreakChip>, 'buddyStreaks'>) => {
  const now = new Date(useNow().now)
  const month = now.getMonth()
  const year = now.getFullYear()
  const { type: role, showsTimeEntry } = usePublisher({ month, year })
  const { effectiveGoalHours } = useMonthlyGoal({ month, year })
  const { overrideCreditLimit, customCreditLimitHours, showStreaks } =
    usePreferences(
      useShallow((s) => ({
        overrideCreditLimit: s.overrideCreditLimit,
        customCreditLimitHours: s.customCreditLimitHours,
        showStreaks: s.showStreaks,
      }))
    )
  const { name } = useUser()
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const entries = getMonthsReports(serviceReports, month, year)
  const today = localDayKey(now)
  const loggedToday = entries.some(
    (entry) => isCountableEntry(entry) && storedDayKey(entry.date) === today
  )
  const serviceStreak = useServiceStreak()

  const goalReached =
    showsTimeEntry &&
    effectiveGoalHours > 0 &&
    adjustedMinutesForSpecificMonth(entries, month, year, role, {
      enabled: overrideCreditLimit,
      customLimitHours: customCreditLimitHours,
    }).value >=
      effectiveGoalHours * 60

  const greeting = pickGreeting({
    now,
    name,
    streak: showStreaks ? serviceStreak : null,
    loggedToday,
    plannedToday:
      !loggedToday &&
      plannedMinutesForDay(
        now,
        dayPlansOnLocalDay(dayPlans, now),
        recurringPlans
      ) > 0,
    goalReached,
  })

  const message = i18n.t(greeting.key, greeting.params)

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 32,
        gap: 12,
        marginHorizontal: 4,
        marginBottom: 10,
      }}
    >
      <GreetingText key={message}>{message}</GreetingText>
      <HomeStreakChip streak={serviceStreak} buddyStreaks={buddyStreaks} />
    </View>
  )
}

export default HomeGreeting
