import {
  Check as CheckIcon,
  Minus as MinusIcon,
  X as XIcon,
} from 'lucide-react-native'
import { View } from 'react-native'
import { useCallback, useMemo } from 'react'
import moment from 'moment'
import useTheme from '@/contexts/theme'
import Text from '@/components/ui/MyText'
import { FlashList } from '@shopify/flash-list'
import useServiceReport from '@/stores/serviceReport'
import { usePreferences } from '@/stores/preferences'
import usePublisher from '@/hooks/usePublisher'
import { useNavigation } from '@react-navigation/native'
import IconButton from '@/components/ui/IconButton'
import Button from '@/components/ui/Button'
import { getMonthsReports, isCountableEntry } from '@/lib/serviceReport'
import { HomeTabStackNavigation } from '@/types/homeStack'

export interface MonthRoutineState {
  isCurrentMonth: boolean
  monthHasPassed: boolean
  monthInFuture: boolean
  monthWasBeforeInstalled: boolean
  didNotGoOutInService: boolean
  hasNotGoneOutTheCurrentMonth: boolean
}

export const getMonthRoutineState = ({
  month,
  year,
  installedOn,
  shared,
  now = new Date(),
}: {
  month: number
  year: number
  installedOn: moment.MomentInput
  shared: boolean
  now?: moment.MomentInput
}): MonthRoutineState => {
  const current = moment(now)
  const toDisplay = moment({ year, month })
  const isCurrentMonth = current.isSame(toDisplay, 'month')
  const monthHasPassed = current.isAfter(toDisplay, 'month')
  const monthInFuture = current.isBefore(toDisplay, 'month')
  const monthWasBeforeInstalled = toDisplay.isBefore(installedOn, 'month')

  return {
    isCurrentMonth,
    monthHasPassed,
    monthInFuture,
    monthWasBeforeInstalled,
    didNotGoOutInService: monthHasPassed && !shared,
    hasNotGoneOutTheCurrentMonth: isCurrentMonth && !shared,
  }
}

const Month = ({
  month,
  year,
  onBeforeNavigate,
}: {
  month: number
  year: number
  onBeforeNavigate?: () => void
}) => {
  const theme = useTheme()
  const navigation = useNavigation<HomeTabStackNavigation>()
  const installedOn = usePreferences((s) => s.installedOn)
  const { showsYearTabs } = usePublisher()
  const { serviceReports } = useServiceReport()
  const monthReports = useMemo(
    () => getMonthsReports(serviceReports, month, year),
    [month, serviceReports, year]
  )

  const shared = monthReports.some(isCountableEntry)
  const {
    isCurrentMonth,
    monthInFuture,
    monthWasBeforeInstalled,
    didNotGoOutInService,
    hasNotGoneOutTheCurrentMonth,
  } = getMonthRoutineState({
    month,
    year,
    installedOn,
    shared,
  })
  const monthLabel = moment({ year, month }).format('MMM')

  return (
    <Button
      onPress={
        showsYearTabs
          ? () => {
              onBeforeNavigate?.()
              navigation.navigate('Progress', {
                month,
                year,
              })
            }
          : undefined
      }
      style={{
        gap: 4,
        backgroundColor: isCurrentMonth ? theme.colors.text : undefined,
        borderRadius: theme.numbers.borderRadiusSm,
        padding: 5,
      }}
    >
      <View
        style={{
          backgroundColor: theme.colors.backgroundLighter,
          padding: 6,
          borderRadius: theme.numbers.borderRadiusSm,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        <IconButton
          iconStyle={{
            color: shared
              ? theme.colors.accent
              : hasNotGoneOutTheCurrentMonth ||
                  monthInFuture ||
                  monthWasBeforeInstalled
                ? theme.colors.textAlt
                : theme.colors.error,
          }}
          icon={
            !didNotGoOutInService
              ? CheckIcon
              : monthWasBeforeInstalled
                ? MinusIcon
                : XIcon
          }
        />
      </View>
      <Text
        style={{
          textAlign: 'center',
          color: isCurrentMonth
            ? theme.colors.textInverse
            : theme.colors.textAlt,
        }}
      >
        {monthLabel}
      </Text>
    </Button>
  )
}

interface MonthlyRoutineProps {
  onBeforeNavigate?: () => void
}

const MonthlyRoutine = ({ onBeforeNavigate }: MonthlyRoutineProps = {}) => {
  const surroundingMonths = useCallback(() => {
    const currentMonth = moment().startOf('month')

    const months = [currentMonth]
    for (let i = 1; i < 6; i++) {
      months.push(currentMonth.clone().add(i, 'months'))
      months.unshift(currentMonth.clone().subtract(i, 'months'))
    }
    return months
  }, [])

  return (
    <View style={{ minHeight: 60 }}>
      <FlashList
        horizontal
        initialScrollIndex={5}
        keyExtractor={(item) => item.format()}
        data={surroundingMonths()}
        renderItem={({ item }) => {
          const month = item.month()
          const year = item.year()
          return (
            <Month
              month={month}
              year={year}
              onBeforeNavigate={onBeforeNavigate}
            />
          )
        }}
        showsHorizontalScrollIndicator={false}
      />
    </View>
  )
}

export default MonthlyRoutine
