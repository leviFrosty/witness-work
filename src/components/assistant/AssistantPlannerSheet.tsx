import { useCallback, useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import {
  ChevronDown as ChevronDownIcon,
  ChevronUp as ChevronUpIcon,
  RotateCcw as RotateCcwIcon,
  X as XIcon,
} from 'lucide-react-native'
import * as Crypto from 'expo-crypto'
import moment from 'moment'
import { useShallow } from 'zustand/react/shallow'
import Sheet from '@/components/ui/Sheet'
import Text from '@/components/ui/MyText'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Switch from '@/components/ui/Switch'
import ServiceDayPicker from '@/components/assistant/ServiceDayPicker'
import MonthPlanCalendar from '@/components/assistant/MonthPlanCalendar'
import useTheme from '@/contexts/theme'
import useMonthPlan from '@/hooks/useMonthPlan'
import useStartOfWeek from '@/hooks/useStartOfWeek'
import { analytics } from '@/lib/analytics'
import { formatDisplay } from '@/lib/dates'
import Haptics from '@/lib/haptics'
import i18n, { TranslationKey } from '@/lib/locales'
import {
  orderedWeekdays,
  otherWeekdays,
  PLAN_DAY_DEFAULT_MINUTES,
} from '@/lib/monthPlanner'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import { noteUserAction } from '@/lib/userAction'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { toast } from '@/stores/toasts'
import { tracking } from '@/lib/tracking'

const WEEKDAY_KEYS: readonly TranslationKey[] = [
  'availability.weekday.sun',
  'availability.weekday.mon',
  'availability.weekday.tue',
  'availability.weekday.wed',
  'availability.weekday.thu',
  'availability.weekday.fri',
  'availability.weekday.sat',
]

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: CalendarMonth
  onApplied?: () => void
}

const AssistantPlannerSheet = ({
  open,
  onOpenChange,
  target,
  onApplied,
}: Props) => {
  const theme = useTheme()
  const startOfWeek = useStartOfWeek()
  const addDayPlan = useServiceReport((s) => s.addDayPlan)
  const {
    offDays,
    storedMeetingDays,
    hasSeenAvailabilityOnboarding,
    planAlwaysNotify,
    setOffDays,
    setMeetingDays,
    setHasSeenAvailabilityOnboarding,
    recordAssistantEvent,
    setHasDismissedRecommendationHash,
  } = usePreferences(
    useShallow((s) => ({
      offDays: s.offDays,
      storedMeetingDays: s.meetingDays,
      hasSeenAvailabilityOnboarding: s.hasSeenAvailabilityOnboarding,
      planAlwaysNotify: s.planAlwaysNotify,
      setOffDays: s.setOffDays,
      setMeetingDays: s.setMeetingDays,
      setHasSeenAvailabilityOnboarding: s.setHasSeenAvailabilityOnboarding,
      recordAssistantEvent: s.recordAssistantEvent,
      setHasDismissedRecommendationHash: s.setHasDismissedRecommendationHash,
    }))
  )

  const initialServiceDays = useCallback(
    () =>
      hasSeenAvailabilityOnboarding || offDays.length > 0
        ? otherWeekdays(offDays)
        : [],
    [hasSeenAvailabilityOnboarding, offDays]
  )

  const [serviceDays, setServiceDays] = useState<number[]>(initialServiceDays)
  const [meetingDays, setLocalMeetingDays] =
    useState<number[]>(storedMeetingDays)
  const [meetingDaysOpen, setMeetingDaysOpen] = useState(false)
  const [edits, setEdits] = useState<ReadonlyMap<number, number>>(
    () => new Map()
  )
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [notifyMe, setNotifyMe] = useState<boolean>(planAlwaysNotify)

  useEffect(() => {
    if (!open) return
    setServiceDays(initialServiceDays())
    setLocalMeetingDays(storedMeetingDays)
    setMeetingDaysOpen(false)
    setEdits(new Map())
    setSelectedDay(null)
    setNotifyMe(planAlwaysNotify)
  }, [
    open,
    target.year,
    target.month,
    initialServiceDays,
    storedMeetingDays,
    planAlwaysNotify,
  ])

  const plan = useMonthPlan({
    target,
    serviceDays,
    meetingDays,
    edits,
    includePastDays: false,
  })

  const monthName = formatDisplay({ ...target, day: 1 }, 'MMMM')

  const toggleServiceDay = useCallback((weekday: number) => {
    Haptics.selection()
    setServiceDays((days) =>
      days.includes(weekday)
        ? days.filter((day) => day !== weekday)
        : [...days, weekday]
    )
  }, [])

  const toggleMeetingDay = useCallback((weekday: number) => {
    Haptics.selection()
    setLocalMeetingDays((days) =>
      days.includes(weekday)
        ? days.filter((day) => day !== weekday)
        : [...days, weekday]
    )
  }, [])

  const setDayMinutes = useCallback((day: number, minutes: number) => {
    setEdits((current) => new Map(current).set(day, minutes))
  }, [])

  const selectDay = useCallback(
    (day: number | null) => {
      setSelectedDay(day)
      if (day !== null && !plan.plans.some((p) => p.day === day)) {
        setDayMinutes(day, PLAN_DAY_DEFAULT_MINUTES)
      }
    },
    [plan.plans, setDayMinutes]
  )

  const resetEdits = useCallback(() => {
    Haptics.selection()
    setEdits(new Map())
    setSelectedDay(null)
  }, [])

  const handleApply = useCallback(() => {
    if (plan.plans.length === 0) return
    const shape = plan.recommendation?.shape ?? 'distributed'
    const newIds: string[] = []
    noteUserAction('plan')
    for (const { day, minutes, fromAssistant } of plan.plans) {
      const id = Crypto.randomUUID()
      newIds.push(id)
      addDayPlan({
        id,
        date: moment({ ...target, day }).toDate(),
        minutes,
        notifyMe,
        source: fromAssistant ? 'recommendation' : 'manual',
      })
    }

    if (serviceDays.length > 0) {
      setOffDays(otherWeekdays(serviceDays))
    }
    setMeetingDays(meetingDays.slice().sort((a, b) => a - b))
    setHasSeenAvailabilityOnboarding(true)
    recordAssistantEvent({
      shape,
      action: 'accepted',
      at: Date.now(),
    })
    setHasDismissedRecommendationHash(undefined)
    analytics.capture('assistant_recommendation_accepted', {
      source: 'schedule',
      shape,
      plan_count: newIds.length,
      edited_day_count: edits.size,
      service_day_count: serviceDays.length,
      reaches_goal: plan.reachesGoal,
      reminder_enabled: notifyMe,
    })
    Haptics.success()
    onApplied?.()
    onOpenChange(false)
    toast.undo({
      title: i18n.t('assistant.snackbar.addedPlans', { count: newIds.length }),
      durationMs: 6000,
      onUndo: () => {
        const { deleteDayPlan } = useServiceReport.getState()
        for (const id of newIds) {
          deleteDayPlan(id)
        }
        usePreferences.getState().replaceLastAssistantEvent({
          shape,
          action: 'dismissed',
          at: Date.now(),
        })
        analytics.capture('assistant_recommendation_undone', {
          plan_count: newIds.length,
        })
      },
    })
  }, [
    plan.plans,
    plan.recommendation,
    plan.reachesGoal,
    target,
    addDayPlan,
    notifyMe,
    serviceDays,
    meetingDays,
    edits.size,
    setOffDays,
    setMeetingDays,
    setHasSeenAvailabilityOnboarding,
    recordAssistantEvent,
    setHasDismissedRecommendationHash,
    onApplied,
    onOpenChange,
  ])

  const meetingSummary =
    meetingDays.length === 0
      ? i18n.t('none')
      : orderedWeekdays(startOfWeek)
          .filter((d) => meetingDays.includes(d))
          .map((d) => i18n.t(WEEKDAY_KEYS[d]))
          .join(', ')

  const canApply = plan.plans.length > 0

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      accessibilityLabel={i18n.t('assistant.planner.title', {
        month: monthName,
      })}
      testID='assistant-planner-sheet'
    >
      <View style={{ flexShrink: 1 }}>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingHorizontal: 20,
            paddingTop: 18,
            paddingBottom: 12,
            gap: 8,
          }}
        >
          <Text
            accessibilityRole='header'
            style={{
              fontSize: theme.fontSize('xl'),
              fontFamily: theme.fonts.bold,
              flexShrink: 1,
            }}
          >
            {i18n.t('assistant.planner.title', { month: monthName })}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {edits.size > 0 ? (
              <IconButton
                frame
                noTransform
                icon={RotateCcwIcon}
                size='sm'
                color={theme.colors.textAlt}
                onPress={resetEdits}
                accessibilityLabel={i18n.t('assistant.planner.resetEdits')}
              />
            ) : null}
            <IconButton
              frame
              noTransform
              icon={XIcon}
              onPress={() => onOpenChange(false)}
              accessibilityLabel={i18n.t('close')}
            />
          </View>
        </View>

        <Sheet.ScrollView
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingBottom: 16,
            gap: 14,
          }}
          showsVerticalScrollIndicator={false}
        >
          <View style={{ gap: 8 }}>
            <Text
              style={{
                fontSize: theme.fontSize('xs'),
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.textAlt,
                textTransform: 'uppercase',
                letterSpacing: tracking(0.5),
              }}
            >
              {i18n.t('assistant.planner.serviceDaysLabel')}
            </Text>
            <ServiceDayPicker
              selected={serviceDays}
              startOfWeek={startOfWeek}
              meetingDays={meetingDays}
              onToggle={toggleServiceDay}
              testIDPrefix='assistant-service-day'
            />
          </View>

          <MonthPlanCalendar
            target={target}
            plan={plan}
            serviceDays={serviceDays}
            startOfWeek={startOfWeek}
            selectedDay={selectedDay}
            onSelectDay={selectDay}
            onChangeDay={setDayMinutes}
            testIDPrefix='assistant-calendar'
          />

          <View
            style={{
              borderRadius: theme.numbers.borderRadiusMd,
              backgroundColor: theme.colors.card,
              overflow: 'hidden',
            }}
          >
            <Pressable
              testID='assistant-meeting-days-toggle'
              onPress={() => {
                Haptics.selection()
                setMeetingDaysOpen((prev) => !prev)
              }}
              accessibilityRole='button'
              accessibilityState={{ expanded: meetingDaysOpen }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                minHeight: 48,
                paddingHorizontal: 14,
                paddingVertical: 12,
                gap: 12,
              }}
            >
              <Text
                style={{
                  fontSize: theme.fontSize('sm'),
                  color: theme.colors.text,
                  flexShrink: 1,
                }}
              >
                {i18n.t('availability.onboarding.meetingDaysTitle')}
              </Text>
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
              >
                <Text
                  style={{
                    fontSize: theme.fontSize('sm'),
                    color:
                      meetingDays.length > 0
                        ? theme.colors.warnText
                        : theme.colors.textAlt,
                    fontFamily:
                      meetingDays.length > 0 ? theme.fonts.semiBold : undefined,
                  }}
                >
                  {meetingSummary}
                </Text>
                <LucideIcon
                  icon={meetingDaysOpen ? ChevronUpIcon : ChevronDownIcon}
                  size={16}
                  color={theme.colors.textAlt}
                />
              </View>
            </Pressable>
            {meetingDaysOpen ? (
              <View
                style={{
                  paddingHorizontal: 14,
                  paddingBottom: 14,
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    fontSize: theme.fontSize('xs'),
                    color: theme.colors.textAlt,
                    lineHeight: theme.fontSize('xs') * 1.4,
                  }}
                >
                  {i18n.t('availability.onboarding.meetingDaysBody')}
                </Text>
                <ServiceDayPicker
                  tone='warn'
                  selected={meetingDays}
                  startOfWeek={startOfWeek}
                  onToggle={toggleMeetingDay}
                  testIDPrefix='assistant-meeting-day'
                />
              </View>
            ) : null}
          </View>

          <View
            style={{
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'center',
              minHeight: 44,
              paddingHorizontal: 4,
            }}
          >
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
                flexShrink: 1,
              }}
            >
              {i18n.t('assistant.preview.notifyMe')}
            </Text>
            <Switch
              accessibilityLabel={i18n.t('assistant.preview.notifyMe')}
              value={notifyMe}
              onValueChange={setNotifyMe}
            />
          </View>
        </Sheet.ScrollView>

        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 12,
            paddingBottom: 20,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
          }}
        >
          <Button
            testID='assistant-apply-plan'
            disabled={!canApply}
            onPress={handleApply}
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 48,
              borderRadius: 999,
              backgroundColor: theme.colors.accent,
              opacity: canApply ? 1 : 0.4,
              paddingHorizontal: 20,
            }}
          >
            <Text
              style={{
                color: theme.colors.textInverse,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {canApply
                ? i18n.t('assistant.button.addCountToSchedule', {
                    count: plan.plans.length,
                  })
                : i18n.t('assistant.button.addToSchedule')}
            </Text>
          </Button>
        </View>
      </View>
    </Sheet>
  )
}

export default AssistantPlannerSheet
