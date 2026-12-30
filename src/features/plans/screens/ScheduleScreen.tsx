import { perf } from '@/lib/perf'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { BackHandler, Platform, type ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  BottomTabScreenProps,
  useBottomTabBarHeight,
} from '@react-navigation/bottom-tabs'
import moment from 'moment'
import Animated from 'react-native-reanimated'

import useTheme from '@/contexts/theme'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import i18n from '@/lib/locales'
import { getMonthsReports } from '@/lib/serviceReport'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import useServiceReport from '@/stores/serviceReport'
import { HomeTabStackParamList } from '@/types/homeStack'
import FoldSplit from '@/components/ui/layout/FoldSplit'
import RootHeader from '@/components/RootHeader'
import ScrollAwayHeader, {
  useScrollAwayMotion,
} from '@/components/ui/ScrollAwayHeader'
import useHideBarsOnScroll from '@/hooks/useHideBarsOnScroll'
import useTabReselect from '@/hooks/useTabReselect'
import { renderDaySheetPlanForm } from '@/features/plans/components/PlanDayForm'
import { daySheetPlanDetails } from '@/features/plans/components/DaySheetPlanDetails'
import SelectedDateSheet, {
  SelectedDateSheetState,
} from '@/features/service-reports/components/SelectedDateSheet'
import BuddyPlansForDay from '@/features/buddies/components/BuddyPlansForDay'
import { usePlanBuddiesFooter } from '@/features/buddies/components/PlanBuddiesLine'
import useBuddyCalendarMarkers from '@/features/buddies/hooks/useBuddyCalendarMarkers'
import useSyncBuddiesOnFocus from '@/features/buddies/hooks/useSyncBuddiesOnFocus'
import TodayRouteEntry from '@/features/route-planning/components/TodayRouteEntry'
import MonthGoalEditor from '@/features/plans/components/MonthGoalEditor'
import ScheduleCalendarStage from '@/features/plans/components/ScheduleCalendarStage'
import ScheduleTrailingPanel from '@/features/plans/components/ScheduleTrailingPanel'
import ScheduleViewToggle, {
  type ScheduleView,
} from '@/features/plans/components/ScheduleViewToggle'
import ScheduleDayHeader from '@/features/plans/components/ScheduleDayHeader'
import { timelineOffset } from '@/features/plans/components/DayTimeline'
import { minutesOfDay } from '@/features/plans/lib/planTime'
import ScheduleDayView from '@/features/plans/components/ScheduleDayView'
import useEditableMonthGoal from '@/features/plans/hooks/useEditableMonthGoal'
import useScheduleCalendar from '@/features/plans/hooks/useScheduleCalendar'
import useScheduleDayIndex from '@/features/plans/hooks/useScheduleDayIndex'
import { useFoldColumn } from '@/components/ui/layout/FoldPane'
import { pageFrame, pageLayout } from '@/components/ui/layout/pageLayout'

type Props = BottomTabScreenProps<HomeTabStackParamList, 'Schedule'>

const ScheduleScreen = ({ route, navigation }: Props) => {
  perf.count('render:ScheduleScreen')
  const theme = useTheme()
  const { isWide, hasBottomBar } = useAdaptiveLayout()
  const foldColumn = useFoldColumn(isWide ? null : 720)
  const insets = useSafeAreaInsets()
  const tabBarHeight = useBottomTabBarHeight()
  const serviceReports = useServiceReport((s) => s.serviceReports)
  useSyncBuddiesOnFocus()
  const renderDayPlanFooter = usePlanBuddiesFooter()
  const buddyMarkers = useBuddyCalendarMarkers()
  const index = useScheduleDayIndex()
  const editableGoal = useEditableMonthGoal()
  const bottomInset = (hasBottomBar ? tabBarHeight : insets.bottom) + 40

  const routeMonth =
    route.params?.year !== undefined && route.params.month !== undefined
      ? { year: route.params.year, month: route.params.month }
      : undefined
  const calendar = useScheduleCalendar({
    initial: routeMonth,
    initialDay: route.params?.date,
  })

  const {
    view,
    focusStore,
    changeView,
    showMonth,
    revealDay,
    coverBottom,
    jumpToToday,
    showCurrentServiceYear,
  } = calendar

  const dayScroll = useRef<ScrollView>(null)
  const showToday = () => {
    const now = new Date()
    if (!moment(selectedDate).isSame(now, 'day')) selectDay(now)
    else
      dayScroll.current?.scrollTo({
        y: timelineOffset(minutesOfDay(now)),
        animated: true,
      })
  }
  useTabReselect(() => {
    if (view === 'day') showToday()
    else if (view === 'month') jumpToToday()
    else showCurrentServiceYear()
  })

  const [selectedDateSheet, setSelectedDateSheet] =
    useState<SelectedDateSheetState>({ open: false, date: new Date() })

  const dayInView = useRef(false)
  const layoutChanged = useEffectEvent((wide: boolean) => {
    if (view === 'day') {
      dayInView.current = false
      if (wide) setSelectedDateSheet((current) => ({ ...current, open: false }))
      return
    }
    if (wide) {
      dayInView.current = selectedDateSheet.open
      if (selectedDateSheet.open) {
        setSelectedDateSheet((current) => ({ ...current, open: false }))
        return
      }
      const focused = focusStore.getState().month
      const date = moment(selectedDateSheet.date)
      if (date.year() === focused.year && date.month() === focused.month) return
      const today = moment()
      const shown =
        today.year() === focused.year && today.month() === focused.month
          ? today
          : moment({ year: focused.year, month: focused.month, day: 1 })
      setSelectedDateSheet({ open: false, date: shown.toDate() })
      return
    }
    if (dayInView.current)
      setSelectedDateSheet((current) => ({ ...current, open: true }))
    dayInView.current = false
  })
  const wasWide = useRef(isWide)
  useEffect(() => {
    if (wasWide.current === isWide) return
    wasWide.current = isWide
    layoutChanged(isWide)
  }, [isWide])
  const [goalMonth, setGoalMonth] = useState<CalendarMonth | null>(null)
  const [goalOpen, setGoalOpen] = useState(false)

  const handledRoute = useRef(routeMonth)
  useEffect(() => {
    if (!routeMonth) return
    const previous = handledRoute.current
    if (
      previous?.year === routeMonth.year &&
      previous.month === routeMonth.month
    )
      return
    handledRoute.current = routeMonth
    showMonth(routeMonth)
  })

  useEffect(
    () => navigation.addListener('blur', () => setGoalOpen(false)),
    [navigation]
  )

  useEffect(() => {
    if (Platform.OS !== 'android' || !goalOpen) return
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        setGoalOpen(false)
        return true
      }
    )
    return () => subscription.remove()
  }, [goalOpen])

  const sheetHeight = useRef(0)
  const linkedDate = route.params?.date
  useEffect(() => {
    if (!linkedDate) return
    const date = moment(linkedDate, 'YYYY-MM-DD', true)
    navigation.setParams({ date: undefined })
    if (!date.isValid()) return

    if (
      isWide ||
      view !== 'month' ||
      !revealDay(date.toDate(), sheetHeight.current)
    )
      showMonth({ year: date.year(), month: date.month() })
    if (isWide) dayInView.current = true
    setSelectedDateSheet({ open: !isWide, date: date.toDate() })
  }, [linkedDate, isWide, view, navigation, showMonth, revealDay])

  const bars = useHideBarsOnScroll({
    enabled: view !== 'day',
    paused: selectedDateSheet.open,
  })
  const scrollAway = useScrollAwayMotion(bars.hidden)

  const selectedDate = selectedDateSheet.date
  const selectedMonthReports =
    getMonthsReports(
      serviceReports,
      selectedDate.getMonth(),
      selectedDate.getFullYear()
    ) ?? []

  const selectDay = (date: Date) => {
    dayInView.current = false
    setSelectedDateSheet({ open: false, date })
    calendar.showDay(date)
  }

  const switchView = (next: ScheduleView) => {
    if (next === view) return
    if (next === 'day') {
      const { year, month } = calendar.dayMonth()
      const inMonth = (d: Date) =>
        d.getFullYear() === year && d.getMonth() === month
      const today = new Date()
      selectDay(
        selectedDateSheet.open ||
          (isWide && dayInView.current && view === 'month') ||
          inMonth(selectedDate)
          ? selectedDate
          : inMonth(today)
            ? today
            : new Date(year, month, 1, 12)
      )
      return
    }
    if (view === 'day') {
      setSelectedDateSheet({ open: false, date: selectedDate })
      if (next === 'month') revealDay(selectedDate, 0)
    }
    changeView(next, 'toggle')
  }

  const pressDay = (date: Date) => {
    if (view === 'day') return selectDay(date)
    if (isWide) dayInView.current = true
    setSelectedDateSheet({ open: !isWide, date })
    if (!isWide && sheetHeight.current) revealDay(date, sheetHeight.current)
  }

  const openGoalEditor = (month: CalendarMonth) => {
    setGoalMonth(month)
    setGoalOpen(true)
  }

  const stage = (
    <ScheduleCalendarStage
      calendar={calendar}
      dayView={
        view === 'day' ? (
          <ScheduleDayView
            date={selectedDate}
            index={index}
            onSelectDate={selectDay}
            scroll={dayScroll}
            bottomInset={bottomInset}
          />
        ) : undefined
      }
      index={index}
      buddyMarkers={buddyMarkers}
      selectedKey={
        isWide || selectedDateSheet.open
          ? moment(selectedDate).format('YYYY-MM-DD')
          : undefined
      }
      bottomInset={bottomInset}
      collapsedBottomInset={Math.max(insets.bottom, 12) + 8}
      barsHidden={bars.hidden}
      scrollBars={bars.scrollProps}
      onPressDay={pressDay}
      editableGoal={editableGoal}
      onEditGoal={openGoalEditor}
    />
  )

  const headerContent = isWide
    ? { paddingHorizontal: 0 }
    : [{ maxWidth: 720 }, foldColumn]
  const toggle = (
    <View
      style={
        isWide
          ? { paddingBottom: 10 }
          : [
              {
                width: '100%',
                maxWidth: 720,
                alignSelf: 'center',
                paddingHorizontal: 15,
                paddingBottom: 6,
              },
              foldColumn,
            ]
      }
    >
      <ScheduleViewToggle value={view} onChange={switchView} />
    </View>
  )
  const header = (
    <ScrollAwayHeader hidden={bars.hidden} motion={scrollAway.motion}>
      {view === 'day' ? (
        <ScheduleDayHeader
          date={selectedDate}
          contentStyle={headerContent}
          onSelect={selectDay}
          onToday={showToday}
          onDetails={
            isWide
              ? undefined
              : () => setSelectedDateSheet({ open: true, date: selectedDate })
          }
        >
          {toggle}
        </ScheduleDayHeader>
      ) : (
        <RootHeader title={i18n.t('Schedule')} contentStyle={headerContent}>
          {toggle}
        </RootHeader>
      )}
    </ScrollAwayHeader>
  )

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      {}
      <FoldSplit
        style={[{ flex: 1 }, isWide ? pageFrame : null]}
        paddingHorizontal={isWide ? pageLayout.inset : 0}
        gap={20}
        leadingFraction={0.58}
        leading={
          <View style={{ flex: 1 }}>
            {header}
            <Animated.View
              style={
                isWide
                  ? { flex: 1 }
                  : [
                      {
                        flex: 1,
                        width: '100%',
                        maxWidth: 720,
                        alignSelf: 'center',
                      },
                      foldColumn,
                      scrollAway.contentStyle,
                    ]
              }
            >
              {stage}
            </Animated.View>
          </View>
        }
        trailingStyle={isWide ? { paddingTop: insets.top + 8 } : undefined}
        trailing={
          isWide ? (
            <ScheduleTrailingPanel
              selectedDate={selectedDate}
              selectedMonthReports={selectedMonthReports}
              focusStore={focusStore}
              editableGoal={editableGoal}
              onEditGoal={openGoalEditor}
              onSelectDate={pressDay}
              bottomInset={bottomInset}
            />
          ) : undefined
        }
      />
      {!isWide && (
        <SelectedDateSheet
          sheet={selectedDateSheet}
          setSheet={setSelectedDateSheet}
          thisMonthsReports={selectedMonthReports}
          onHeightChange={(height) => {
            sheetHeight.current = height
            coverBottom(height)
            if (height && view === 'month') revealDay(selectedDate, height)
          }}
          renderPlanForm={renderDaySheetPlanForm}
          renderPlanDetails={daySheetPlanDetails}
          renderFooter={(date, onNavigate) => (
            <>
              <TodayRouteEntry
                date={date}
                surface='schedule_day'
                onNavigate={onNavigate}
              />
              <BuddyPlansForDay date={date} onNavigate={onNavigate} />
            </>
          )}
          renderPlanFooter={renderDayPlanFooter}
        />
      )}
      {goalMonth ? (
        <MonthGoalEditor
          target={goalMonth}
          open={goalOpen}
          onOpenChange={setGoalOpen}
        />
      ) : null}
    </View>
  )
}

export default ScheduleScreen
