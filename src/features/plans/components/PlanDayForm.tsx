import {
  recurringFieldChanges,
  seriesExceptions,
} from '@/features/plans/lib/recurringEdit'
import SegmentedControl from '@/components/ui/SegmentedControl'
import { useLab } from '@/lib/labs'
import {
  changeInvitations,
  firstOccurrence,
  hasRecurringInvitations,
  invitedOn,
  occurrenceId,
} from '@/features/buddies/lib/recurringInvites'
import { markSaved } from '@/stores/savedRow'
import useFormValidation from '@/hooks/useFormValidation'
import { analytics } from '@/lib/analytics'
import { formatTime } from '@/lib/dates'
import {
  Calendar1 as Calendar1Icon,
  Repeat as RepeatIcon,
  X as XIcon,
} from 'lucide-react-native'
import { CornerDownForwardIcon } from '@/components/ui/DirectionalIcon'
import { Modal, Pressable, View } from 'react-native'
import ActionButton from '@/components/ui/ActionButton'
import useServiceReport from '@/stores/serviceReport'
import * as Crypto from 'expo-crypto'
import { Ref, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { toast } from '@/stores/toasts'
import i18n from '@/lib/locales'
import { hasCapability } from '@/lib/platformCapabilities'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useFormAtTopOnWeb from '@/hooks/useFormAtTopOnWeb'
import Button from '@/components/ui/Button'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import ReminderOffsetSelect from '@/components/ReminderOffsetSelect'
import confirmDeletePlan, { deletePlan } from '@/lib/confirmDeletePlan'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import moment from 'moment'
import { useNavigation } from '@react-navigation/native'
import { RecurringPlanFrequencies } from '@/lib/serviceReport'
import {
  combineDateAndStartTime,
  DEFAULT_START_TIME_IN_MINUTES,
  localDayFromUtcCursor,
  localDayKey,
  momentStoredDate,
  preserveOrNormalizeStoredDate,
} from '@/lib/normalizeDate'
import {
  allEventsStartDate,
  planDayFromRouteDate,
  splitPlanDate,
} from '@/features/plans/lib/planDayDates'
import {
  offsetFromMinutes,
  offsetToMinutes,
  reminderFireDate,
} from '@/lib/notificationOffset'
import {
  ANYTIME_PLAN_REMINDER_MINUTES,
  anytimePlanReminderDate,
  reminderRequestId,
  savedReminderOffsetMinutes,
} from '@/lib/reminderSchedule'
import {
  DEFAULT_PLAN_NOTIFICATION_OFFSET,
  usePreferences,
} from '@/stores/preferences'
import useCategories from '@/stores/categories'
import useNotifications from '@/hooks/notifications'

import {
  CUSTOM_TYPE_VALUE,
  STANDARD_TYPE_VALUE,
  type TypeSelection,
} from '@/components/TypeSelectorRow'
import type { RootStackNavigation, RootStackParamList } from '@/types/rootStack'
import type { DayPlan, PlanLocation } from '@/types/timeEntry'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import BuddyPicker from '@/features/buddies/components/BuddyPicker'
import LinkedPlanBanner from '@/features/buddies/components/LinkedPlanBanner'
import useShareAttendance from '@/features/buddies/hooks/useShareAttendance'
import { planShareKey } from '@/features/buddies/lib/shares'
import { organizerMinutes } from '@/features/buddies/lib/linkedPlans'
import { incomingShareKey } from '@/features/buddies/lib/state'
import useBuddiesAvailability from '@/features/buddies/hooks/useBuddiesAvailability'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { placeSearchProvider } from '@/lib/placeSearch'
import PlanDetailsList from '@/features/plans/components/PlanDetailsList'
import type {
  PlanFormDraft,
  PlanFormSlot,
} from '@/features/service-reports/components/DayHistoryView'
import PlanRecurrenceControls from '@/features/plans/components/PlanRecurrenceControls'
import PlanKindToggle from '@/features/plans/components/PlanKindToggle'
import DockedFormLayout from '@/components/ui/layout/DockedFormLayout'
import DurationInput from '@/components/DurationInput'
import PlanDateButton from '@/features/plans/components/PlanDateButton'
import { type PlanStartTime } from '@/features/plans/components/PlanStartTimeRow'
import { noteUserAction } from '@/lib/userAction'
import { useFormattedMinutes } from '@/lib/minutes'
import { richTextImages } from '@/lib/richText/inspect'
import { getNoteDoc, hasNote, noteFields } from '@/lib/richText/notes'
import type { NoteFields } from '@/types/richText'
import { useReloadState } from '@/lib/reloadRestore'

type NotifyMeOffset = {
  amount: number
  unit: moment.unitOfTime.DurationConstructor
}

type RecurringSaveScope = 'instance' | 'future' | 'all'

export type PlanDetailsTarget = RootStackParamList['Plan Details']

const storedDateFor = (date: Date) => preserveOrNormalizeStoredDate(date)

const storedDay = (date: Date) => momentStoredDate(storedDateFor(date))

const localDateForWrite = (date: Date) => localDayFromUtcCursor(storedDay(date))

const MAX_PLAN_HOURS = 23

const sameDay = (a: Date, b: Date) => storedDay(a).isSame(storedDay(b), 'day')

type ScopeOptionConfig = {
  scope: RecurringSaveScope
  title: string
  icon: AppIcon
  dots: [boolean, boolean, boolean]
  lines: [boolean, boolean]
}

const ScopeTimelineDot = (props: { active: boolean }) => {
  const theme = useTheme()

  return (
    <View
      style={{
        width: 10,
        height: 10,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: props.active ? theme.colors.accent : theme.colors.border,
        backgroundColor: props.active ? theme.colors.accent : theme.colors.card,
      }}
    />
  )
}

const ScopeTimelineLine = (props: { active: boolean }) => {
  const theme = useTheme()

  return (
    <View
      style={{
        flex: 1,
        height: 1,
        backgroundColor: props.active
          ? theme.colors.accent
          : theme.colors.border,
      }}
    />
  )
}

const ScopeTimeline = (props: Pick<ScopeOptionConfig, 'dots' | 'lines'>) => (
  <View style={{ marginTop: 9 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      <ScopeTimelineDot active={props.dots[0]} />
      <ScopeTimelineLine active={props.lines[0]} />
      <ScopeTimelineDot active={props.dots[1]} />
      <ScopeTimelineLine active={props.lines[1]} />
      <ScopeTimelineDot active={props.dots[2]} />
    </View>
  </View>
)

const ScopeOption = (props: {
  option: ScopeOptionConfig
  selected: boolean
  onPress: (scope: RecurringSaveScope) => void
}) => {
  const theme = useTheme()
  const [hovered, setHovered] = useState(false)

  return (
    <PointerHover onHoverChange={setHovered}>
      <Pressable
        accessibilityRole='radio'
        accessibilityState={{ selected: props.selected }}
        onPress={() => props.onPress(props.option.scope)}
        style={({ pressed }) => ({
          borderColor: props.selected
            ? theme.colors.accent
            : theme.colors.border,
          borderWidth: 1,
          borderRadius: theme.numbers.borderRadiusMd,
          backgroundColor: props.selected
            ? theme.colors.accentTranslucent
            : theme.colors.backgroundLighter,
          padding: 14,
          opacity: pressed ? 0.78 : 1,
        })}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: theme.numbers.borderRadiusMd,
              borderWidth: 1,
              borderColor: props.selected
                ? theme.colors.accent
                : theme.colors.border,
              backgroundColor: theme.colors.card,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <LucideIcon
              icon={props.option.icon}
              size={18}
              color={
                props.selected ? theme.colors.accent : theme.colors.textAlt
              }
            />
          </View>

          <View style={{ flex: 1 }}>
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
                color: theme.colors.text,
              }}
            >
              {props.option.title}
            </Text>
            <ScopeTimeline
              dots={props.option.dots}
              lines={props.option.lines}
            />
          </View>
        </View>
        <HoverTint
          visible={hovered}
          borderRadius={theme.numbers.borderRadiusMd}
        />
      </Pressable>
    </PointerHover>
  )
}

const RecurringSaveScopeModal = (props: {
  open: boolean
  selectedScope: RecurringSaveScope | null
  setSelectedScope: React.Dispatch<
    React.SetStateAction<RecurringSaveScope | null>
  >
  onCancel: () => void
  onConfirm: () => void
}) => {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const scopeValidation = useFormValidation(
    { scope: !props.selectedScope },
    'plan_save_scope',
    props.open
  )
  const scopeOptions: ScopeOptionConfig[] = [
    {
      scope: 'instance',
      title: i18n.t('saveScope_instance_title'),
      icon: Calendar1Icon,
      dots: [false, true, false],
      lines: [false, false],
    },
    {
      scope: 'future',
      title: i18n.t('saveScope_future_title'),
      icon: CornerDownForwardIcon,
      dots: [false, true, true],
      lines: [false, true],
    },
    {
      scope: 'all',
      title: i18n.t('saveScope_all_title'),
      icon: RepeatIcon,
      dots: [true, true, true],
      lines: [true, true],
    },
  ]

  return (
    <Modal
      visible={props.open}
      transparent
      animationType='fade'
      onRequestClose={props.onCancel}
    >
      <View
        style={{
          flex: 1,
          justifyContent: 'flex-end',
          backgroundColor: 'rgba(0, 0, 0, 0.28)',
        }}
      >
        <Pressable style={{ flex: 1 }} onPress={props.onCancel} />
        <View
          style={{
            backgroundColor: theme.colors.backgroundLighter,
            borderTopStartRadius: theme.numbers.borderRadiusLg,
            borderTopEndRadius: theme.numbers.borderRadiusLg,
            borderColor: theme.colors.border,
            borderTopWidth: 1,
            padding: 20,
            paddingBottom: Math.max(28, insets.bottom + 12),
            gap: 12,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <View style={{ flex: 1, gap: 4 }}>
              <Text
                style={{
                  fontFamily: theme.fonts.bold,
                  fontSize: theme.fontSize('lg'),
                  color: theme.colors.text,
                }}
              >
                {i18n.t('saveRecurringPlanScopeTitle')}
              </Text>
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('sm'),
                }}
              >
                {i18n.t('saveRecurringPlanScopeDescription')}
              </Text>
            </View>
            <Button
              noTransform
              accessibilityLabel={i18n.t('cancel')}
              onPress={props.onCancel}
              style={{ padding: 8 }}
            >
              <LucideIcon icon={XIcon} size={22} color={theme.colors.text} />
            </Button>
          </View>

          <View
            style={{
              gap: 10,
              borderWidth: 1,
              borderRadius: theme.numbers.borderRadiusMd,
              borderColor: scopeValidation.invalid('scope')
                ? theme.colors.error
                : 'transparent',
            }}
          >
            {scopeOptions.map((option) => (
              <ScopeOption
                key={option.scope}
                option={option}
                selected={props.selectedScope === option.scope}
                onPress={props.setSelectedScope}
              />
            ))}
          </View>

          <View style={{ gap: 10, marginTop: 2 }}>
            <ActionButton
              noTransform
              onPress={() => {
                if (scopeValidation.validate()) props.onConfirm()
              }}
            >
              <Text
                style={{
                  color: theme.colors.textInverse,
                  fontFamily: theme.fonts.bold,
                  fontSize: theme.fontSize('lg'),
                }}
              >
                {i18n.t('saveChanges')}
              </Text>
            </ActionButton>
          </View>
        </View>
      </View>
    </Modal>
  )
}

type Props = {
  params: RootStackParamList['PlanDay']

  source: 'plan_form' | 'day_sheet' | 'day_timeline'

  onSaved: (target?: PlanDetailsTarget) => void
  onDeleted: () => void

  layout?: 'docked' | 'inline'

  draftRef?: Ref<PlanFormDraft>
}

const PlanDayForm = ({
  params,
  source,
  onSaved,
  onDeleted,
  layout = 'docked',
  draftRef,
}: Props) => {
  const formAtTop = useFormAtTopOnWeb()
  const insets = useSafeAreaInsets()
  const navigation = useNavigation<RootStackNavigation>()
  const defaultDate = planDayFromRouteDate(params.date)
  const defaultStoredDate = storedDateFor(defaultDate)
  const {
    dayPlans,
    recurringPlans,
    addDayPlan,
    addRecurringPlan,
    updateDayPlan,
    updateRecurringPlan,
    removeRecurringPlanOverride,
    getRecurringPlanForDate,
    deleteSingleEventFromRecurringPlan,
  } = useServiceReport()

  const existingDayPlan = params.existingDayPlanId
    ? dayPlans.find((p) => p.id === params.existingDayPlanId)
    : null
  const existingRecurringPlan = params.existingRecurringPlanId
    ? recurringPlans.find((p) => p.id === params.existingRecurringPlanId)
    : null

  const editingDate =
    existingRecurringPlan && params.recurringPlanDate
      ? planDayFromRouteDate(params.recurringPlanDate)
      : defaultDate
  const editingStoredDate = storedDateFor(editingDate)
  const editingWriteDate = localDateForWrite(editingDate)

  const recurringPlanData = existingRecurringPlan
    ? getRecurringPlanForDate(existingRecurringPlan.id, editingWriteDate)
    : null

  const isEditMode = !!(existingDayPlan || existingRecurringPlan)

  const prefill = isEditMode ? undefined : params.prefill
  const prefillStartTime = prefill?.startTime
    ? moment(prefill.startTime).hours() * 60 +
      moment(prefill.startTime).minutes()
    : undefined
  const prefillRecurrence = prefill?.recurrence
  const initialEndDate = existingRecurringPlan?.recurrence.endDate
    ? localDateForWrite(existingRecurringPlan.recurrence.endDate)
    : prefillRecurrence?.endDate
      ? new Date(prefillRecurrence.endDate)
      : null
  const initialOneTime = existingRecurringPlan
    ? false
    : isEditMode || !params.recurring
  const planMinutes = usePreferences((s) => s.planMinutes)
  const newPlanMinutes = isEditMode ? 0 : (prefill?.minutes ?? planMinutes)

  const initialDate = existingDayPlan
    ? combineDateAndStartTime(
        existingDayPlan.date,
        existingDayPlan.startTimeInMinutes
      )
    : existingRecurringPlan
      ? combineDateAndStartTime(
          editingStoredDate,
          recurringPlanData?.startTimeInMinutes
        )
      : combineDateAndStartTime(defaultStoredDate, prefillStartTime)
  const initialDurationMinutes =
    (existingDayPlan ?? recurringPlanData)?.minutes ?? newPlanMinutes
  const initialHours = Math.floor(initialDurationMinutes / 60)
  const initialMinutes = initialDurationMinutes % 60
  const initialInterval =
    existingRecurringPlan?.recurrence.interval ??
    prefillRecurrence?.interval ??
    1
  const initialFrequency =
    existingRecurringPlan?.recurrence.frequency ??
    prefillRecurrence?.frequency ??
    RecurringPlanFrequencies.WEEKLY
  const initialWeekday =
    existingRecurringPlan?.recurrence.monthlyByWeekdayConfig?.weekday ??
    prefillRecurrence?.weekday ??
    0
  const initialWeekOfMonth =
    existingRecurringPlan?.recurrence.monthlyByWeekdayConfig?.weekOfMonth ??
    prefillRecurrence?.weekOfMonth ??
    1

  const [oneTime, setOneTime] = useReloadState('oneTime', initialOneTime)
  const [date, setDate] = useReloadState('date', initialDate)
  const [endDate, setEndDate] = useReloadState<Date | null>(
    'endDate',
    initialEndDate
  )
  const [willEnd, setWillEnd] = useReloadState('willEnd', !!initialEndDate)
  const [hours, setHours] = useReloadState('hours', initialHours)
  const [minutes, setMinutes] = useReloadState('minutes', initialMinutes)
  const [interval, setInterval] = useReloadState<number>(
    'interval',
    initialInterval
  )
  const [frequency, setFrequency] = useReloadState<RecurringPlanFrequencies>(
    'frequency',
    initialFrequency
  )
  const [weekday, setWeekday] = useReloadState('weekday', initialWeekday)
  const [weekOfMonth, setWeekOfMonth] = useReloadState(
    'weekOfMonth',
    initialWeekOfMonth
  )
  const [saveScopeModalOpen, setSaveScopeModalOpen] = useState(false)
  const [selectedSaveScope, setSelectedSaveScope] =
    useState<RecurringSaveScope | null>(null)

  const { categories } = useCategories()

  const resolveInitialTypeValue = (): string => {
    const categoryId =
      existingDayPlan?.categoryId ??
      existingRecurringPlan?.categoryId ??
      prefill?.categoryId
    if (categoryId && categories.some((c) => c.id === categoryId)) {
      return categoryId
    }
    return STANDARD_TYPE_VALUE
  }
  const [typeValue, setTypeValue] = useReloadState<string>(
    'typeValue',
    resolveInitialTypeValue
  )

  const handleTypeChange = ({ value }: TypeSelection) => {
    setTypeValue(value)
  }

  const existingCategoryId =
    existingDayPlan?.categoryId ?? existingRecurringPlan?.categoryId
  const danglingExistingCategoryId =
    existingCategoryId && !categories.some((c) => c.id === existingCategoryId)
      ? existingCategoryId
      : undefined
  const selectedCategoryId =
    typeValue !== STANDARD_TYPE_VALUE &&
    typeValue !== CUSTOM_TYPE_VALUE &&
    categories.some((c) => c.id === typeValue)
      ? typeValue
      : typeValue === STANDARD_TYPE_VALUE
        ? danglingExistingCategoryId
        : undefined

  const calculateWeekOfMonth = (targetDate: Date): number => {
    const momentDate = moment(targetDate)
    const targetWeekday = momentDate.day()
    const targetDateNum = momentDate.date()
    const firstDayOfMonth = momentDate.clone().startOf('month')
    const firstWeekdayOfMonth = firstDayOfMonth.clone()

    while (firstWeekdayOfMonth.day() !== targetWeekday) {
      firstWeekdayOfMonth.add(1, 'day')
    }

    const weeksBetween = momentDate.diff(firstWeekdayOfMonth, 'weeks')
    const occurrence = weeksBetween + 1
    const lastDayOfMonth = momentDate.clone().endOf('month')
    const daysFromEnd = lastDayOfMonth.date() - targetDateNum
    const isLastWeek = daysFromEnd < 7

    return isLastWeek ? -1 : occurrence
  }

  const handleFrequencyChange = (
    value: React.SetStateAction<RecurringPlanFrequencies>
  ) => {
    const newFrequency = typeof value === 'function' ? value(frequency) : value
    setFrequency(newFrequency)

    if (newFrequency === RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY) {
      const selectedWeekday = moment(date).day()
      const selectedWeekOfMonth = calculateWeekOfMonth(date)

      setWeekday(selectedWeekday)
      setWeekOfMonth(selectedWeekOfMonth)
    }
  }

  const handleDateChange = (value: React.SetStateAction<Date>) => {
    const newDate = typeof value === 'function' ? value(date) : value
    setDate(newDate)

    if (frequency === RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY) {
      const selectedWeekday = moment(newDate).day()
      const selectedWeekOfMonth = calculateWeekOfMonth(newDate)

      setWeekday(selectedWeekday)
      setWeekOfMonth(selectedWeekOfMonth)
    }
  }

  const initialNote = (): NoteFields => {
    const source = existingDayPlan ?? recurringPlanData ?? prefill
    return source ? { note: source.note, noteDoc: source.noteDoc } : {}
  }
  const [note, setNote] = useReloadState<NoteFields>('note', initialNote)

  const savedNote = noteFields(getNoteDoc(note))
  const initialTitle =
    existingDayPlan?.title ??
    existingRecurringPlan?.title ??
    prefill?.title ??
    ''
  const [title, setTitle] = useReloadState('title', initialTitle)
  const initialLocation =
    existingDayPlan?.location ??
    existingRecurringPlan?.location ??
    prefill?.location
  const [location, setLocation] = useReloadState<PlanLocation | undefined>(
    'location',
    initialLocation
  )
  const recurringInvites =
    useLab('buddyPlanning') ||
    !!(existingRecurringPlan && hasRecurringInvitations(existingRecurringPlan))
  const editingDay = localDayKey(editingWriteDate)
  const buddiesAvailability = useBuddiesAvailability()
  const activeBuddies = useBuddies((state) => state.buddies).filter(
    (buddy) => buddy.status === 'active'
  )
  const available = (ids?: string[]) =>
    buddiesAvailability === 'hidden'
      ? []
      : activeBuddies
          .filter((buddy) => ids?.includes(buddy.inboxId))
          .map((buddy) => buddy.inboxId)
  const currentBuddies = existingRecurringPlan
    ? invitedOn(existingRecurringPlan, editingDay)
    : (existingDayPlan?.buddies ?? available(prefill?.buddies))
  const initialInvitedBuddies = params.inviteBuddyIds?.length
    ? [...new Set([...currentBuddies, ...available(params.inviteBuddyIds)])]
    : currentBuddies
  const [inviteScope, setInviteScope] = useReloadState<'instance' | 'all'>(
    'inviteScope',
    prefill?.inviteScope ?? 'instance'
  )
  const [invitedBuddies, setInvitedBuddies] = useReloadState<string[]>(
    'invitedBuddies',
    initialInvitedBuddies
  )

  const linkedShare = existingDayPlan?.buddyShare
  const linkedInvitation = useBuddies((state) =>
    linkedShare
      ? state.incomingShares[
          incomingShareKey(linkedShare.from, linkedShare.shareId)
        ]
      : undefined
  )
  const organizerName = useBuddies((state) => {
    const organizer = linkedShare
      ? state.buddies.find((buddy) => buddy.inboxId === linkedShare.from)
      : undefined
    return organizer ? buddyDisplayName(organizer) : undefined
  })
  const plannedByOrganizer = linkedInvitation
    ? organizerMinutes(linkedInvitation)
    : undefined
  const { formatted: organizerHours } = useFormattedMinutes(
    plannedByOrganizer ?? 0
  )
  const attendance = useShareAttendance(
    existingDayPlan?.buddies?.length
      ? planShareKey(existingDayPlan.id)
      : existingRecurringPlan && currentBuddies.length
        ? planShareKey(occurrenceId(existingRecurringPlan, editingDay))
        : undefined,
    currentBuddies
  )

  const {
    planNotificationOffset,
    planAlwaysNotify,
    planTimeMode,
    set: setPreferences,
  } = usePreferences()

  const initialAnytime = existingDayPlan
    ? !!existingDayPlan.anytime
    : existingRecurringPlan
      ? !!recurringPlanData?.anytime
      : (prefill?.anytime ??
        (prefill?.startTime ? false : planTimeMode === 'hours'))
  const [anytime, setAnytime] = useReloadState('anytime', initialAnytime)
  const { allowed: notificationsAllowed, turnOn: turnOnNotifications } =
    useNotifications()

  const defaultNotifyOffset: NotifyMeOffset = {
    amount:
      planNotificationOffset?.amount ?? DEFAULT_PLAN_NOTIFICATION_OFFSET.amount,
    unit: planNotificationOffset?.unit ?? DEFAULT_PLAN_NOTIFICATION_OFFSET.unit,
  }

  const initialNotifyOffset = (): NotifyMeOffset => {
    const savedMinutes = existingDayPlan
      ? savedReminderOffsetMinutes(
          combineDateAndStartTime(
            existingDayPlan.date,
            existingDayPlan.startTimeInMinutes
          ),
          existingDayPlan
        )
      : existingRecurringPlan?.reminderOffsetMinutes
    if (typeof savedMinutes === 'number')
      return offsetFromMinutes(savedMinutes) ?? { amount: 0, unit: 'minutes' }
    return prefill?.reminderOffset ?? defaultNotifyOffset
  }

  const initialNotifyMe = existingDayPlan
    ? !!existingDayPlan.notifyMe
    : existingRecurringPlan
      ? !!existingRecurringPlan.notifyMe
      : (prefill?.notifyMe ?? planAlwaysNotify)
  const [notifyMe, setNotifyMe] = useReloadState<boolean>(
    'notifyMe',
    initialNotifyMe
  )
  const [notifyMeOffset, setNotifyMeOffset] = useReloadState<NotifyMeOffset>(
    'notifyMeOffset',
    initialNotifyOffset()
  )

  useImperativeHandle(draftRef, () => ({
    params: () => ({
      date: date.toISOString(),
      recurring: !oneTime,
      prefill: {
        anytime,
        startTime: anytime ? undefined : date.toISOString(),
        minutes: hours * 60 + minutes,
        title,
        location,
        ...savedNote,
        categoryId: selectedCategoryId,
        buddies: invitedBuddies,
        inviteScope,
        notifyMe,
        reminderOffset: notifyMeOffset,
        recurrence: {
          frequency,
          interval,
          weekday,
          weekOfMonth,
          endDate: willEnd && endDate ? endDate.toISOString() : undefined,
        },
      },
    }),
  }))

  const reminderMinutes = offsetToMinutes(notifyMeOffset)
  const anytimeReminderAt = new Date(date)
  anytimeReminderAt.setHours(0, ANYTIME_PLAN_REMINDER_MINUTES, 0, 0)
  const reminderPassed = anytime
    ? anytimeReminderAt.getTime() <= Date.now()
    : reminderMinutes !== null &&
      date.getTime() - reminderMinutes * 60_000 <= Date.now()

  const theme = useTheme()

  const editingContext = `${params.existingDayPlanId || 'new'}-${params.existingRecurringPlanId || 'new'}-${params.recurringPlanDate || params.date}-${params.recurring ? 'recurring' : ''}-${JSON.stringify(prefill ?? null)}-${JSON.stringify(params.inviteBuddyIds)}`
  const filledFor = useRef(editingContext)

  useEffect(() => {
    if (filledFor.current === editingContext) return
    filledFor.current = editingContext
    setOneTime(initialOneTime)
    setAnytime(initialAnytime)
    setDate(initialDate)
    setEndDate(initialEndDate)
    setWillEnd(!!initialEndDate)
    setHours(initialHours)
    setMinutes(initialMinutes)
    setInterval(initialInterval)
    setFrequency(initialFrequency)
    setWeekday(initialWeekday)
    setWeekOfMonth(initialWeekOfMonth)
    setNote(initialNote())
    setTitle(initialTitle)
    setLocation(initialLocation)
    setInvitedBuddies(initialInvitedBuddies)
    setInviteScope(prefill?.inviteScope ?? 'instance')
    setNotifyMe(initialNotifyMe)
    setNotifyMeOffset(initialNotifyOffset())
    setTypeValue(resolveInitialTypeValue())
    setSaveScopeModalOpen(false)
    setSelectedSaveScope(null)
  }, [editingContext])

  const planReminderIntent = (
    planId: string,
    planDate: Date,
    startTimeInMinutes: number
  ): Pick<DayPlan, 'notifyMe' | 'reminderOffsetMinutes' | 'notifications'> => {
    if (notifyMe && anytime) {
      return {
        notifyMe,
        reminderOffsetMinutes: undefined,
        notifications: [
          {
            id: reminderRequestId('plan', planId),
            date: anytimePlanReminderDate(planDate),
          },
        ],
      }
    }
    const minutes = notifyMe ? offsetToMinutes(notifyMeOffset) : null
    if (minutes === null)
      return { notifyMe, reminderOffsetMinutes: undefined, notifications: [] }
    const planStart = combineDateAndStartTime(planDate, startTimeInMinutes)
    return {
      notifyMe,
      reminderOffsetMinutes: minutes,

      notifications: [
        {
          id: reminderRequestId('plan', planId),
          date: reminderFireDate(planStart, minutes),
        },
      ],
    }
  }

  const splitPickedDate = () => {
    const { date: planDate, startTimeInMinutes } = splitPlanDate(date)
    return {
      planDate,
      startTimeInMinutes: anytime
        ? DEFAULT_START_TIME_IN_MINUTES
        : startTimeInMinutes,
    }
  }

  const buildRecurringPayload = () => {
    const { planDate, startTimeInMinutes } = splitPickedDate()

    const offsetMinutes = notifyMe ? offsetToMinutes(notifyMeOffset) : null
    return {
      startDate: planDate,
      startTimeInMinutes,
      anytime: anytime || undefined,
      minutes: hours * 60 + minutes,
      categoryId: selectedCategoryId,
      recurrence: {
        endDate,
        frequency,
        interval,
        monthlyByWeekdayConfig:
          frequency === RecurringPlanFrequencies.MONTHLY_BY_WEEKDAY
            ? { weekday, weekOfMonth }
            : undefined,
      },
      title: title.trim() || undefined,
      location,
      ...savedNote,
      notifyMe,
      reminderOffsetMinutes: offsetMinutes ?? undefined,
    }
  }

  const saveExistingRecurringPlan = (
    scope: RecurringSaveScope,
    recipients: string[]
  ): PlanDetailsTarget | undefined => {
    if (!existingRecurringPlan) return

    const payload = buildRecurringPayload()
    const fields = recurringFieldChanges(
      existingRecurringPlan,
      editingWriteDate,
      payload
    )
    const invitations = changeInvitations(
      existingRecurringPlan,
      editingDay,
      recipients,
      scope === 'instance' ? 'instance' : 'all'
    )
    const editedDate = {
      recurringPlanId: existingRecurringPlan.id,
      date: payload.startDate.toISOString(),
    }
    const instanceDate = editingWriteDate
    const categoryChanged =
      (payload.categoryId ?? undefined) !==
      (existingRecurringPlan.categoryId ?? undefined)

    const detailsChanged =
      payload.title !== existingRecurringPlan.title ||
      JSON.stringify(payload.location) !==
        JSON.stringify(existingRecurringPlan.location) ||
      payload.notifyMe !== !!existingRecurringPlan.notifyMe ||
      (payload.notifyMe &&
        payload.reminderOffsetMinutes !==
          existingRecurringPlan.reminderOffsetMinutes)

    if (scope === 'instance') {
      const selectedDateMatchesInstance = sameDay(
        payload.startDate,
        editingDate
      )

      if (!selectedDateMatchesInstance || categoryChanged || detailsChanged) {
        removeRecurringPlanOverride(existingRecurringPlan.id, instanceDate)
        deleteSingleEventFromRecurringPlan(
          existingRecurringPlan.id,
          instanceDate
        )
        const id = currentBuddies.length
          ? occurrenceId(existingRecurringPlan, editingDay)
          : Crypto.randomUUID()
        addDayPlan({
          id,
          buddies: recipients.length ? recipients : undefined,
          date: payload.startDate,
          startTimeInMinutes: payload.startTimeInMinutes,
          anytime: payload.anytime,
          minutes: payload.minutes,
          categoryId: payload.categoryId,
          title: payload.title,
          location: payload.location,
          note: payload.note,
          noteDoc: payload.noteDoc,
          ...planReminderIntent(
            id,
            payload.startDate,
            payload.startTimeInMinutes
          ),
        })

        return { dayPlanId: id }
      }

      const overrides = existingRecurringPlan.overrides ?? []
      updateRecurringPlan({
        id: existingRecurringPlan.id,
        ...invitations,
        ...(fields.changed
          ? {
              overrides: [
                ...overrides.filter((o) => !sameDay(o.date, instanceDate)),
                {
                  date: instanceDate,
                  minutes: payload.minutes,
                  startTimeInMinutes: payload.startTimeInMinutes,
                  anytime,
                  note: payload.note,
                  noteDoc: payload.noteDoc,
                },
              ],
            }
          : {}),
      })
      return editedDate
    }

    const series = { ...payload, ...fields.series, ...invitations }
    if (
      scope === 'future' &&
      !sameDay(editingDate, existingRecurringPlan.startDate)
    ) {
      const lastOldDate = localDayFromUtcCursor(
        storedDay(editingDate).clone().subtract(1, 'day')
      )
      updateRecurringPlan({
        id: existingRecurringPlan.id,
        recurrence: {
          ...existingRecurringPlan.recurrence,
          endDate: lastOldDate,
        },
        ...seriesExceptions(existingRecurringPlan, editingWriteDate, 'before'),
      })
      const id = Crypto.randomUUID()
      addRecurringPlan({
        id,
        ...series,
        buddySeriesId:
          existingRecurringPlan.buddySeriesId ?? existingRecurringPlan.id,
        ...seriesExceptions(
          { ...existingRecurringPlan, ...invitations },
          editingWriteDate,
          'from',
          fields.changed
        ),
      })
      return { ...editedDate, recurringPlanId: id }
    }

    updateRecurringPlan({
      id: existingRecurringPlan.id,
      ...series,
      ...(fields.changed && recurringPlanData?.isOverride
        ? {
            overrides: existingRecurringPlan.overrides?.filter(
              (o) => !sameDay(o.date, instanceDate)
            ),
          }
        : {}),
      startDate: allEventsStartDate(
        existingRecurringPlan.startDate,
        editingDate,
        payload.startDate
      ),
    })
    return editedDate
  }

  const validation = useFormValidation(
    {
      duration: hours * 60 + minutes <= 0,
      category: typeValue === CUSTOM_TYPE_VALUE,
    },
    'plan'
  )

  const savePlan = (scope?: RecurringSaveScope) => {
    if (!validation.validate()) return
    noteUserAction('plan')
    const { planDate, startTimeInMinutes } = splitPickedDate()
    const plannedMinutes = hours * 60 + minutes
    const plannedTitle = title.trim() || undefined

    const { buddies: knownBuddies, removedBuddies } = useBuddies.getState()
    const stillInvited = invitedBuddies.filter(
      (inboxId) =>
        !(inboxId in removedBuddies) ||
        knownBuddies.some(
          (buddy) => buddy.inboxId === inboxId && buddy.status === 'active'
        )
    )
    const plannedBuddies =
      !linkedShare && stillInvited.length > 0 ? stillInvited : undefined

    let detailsTarget: PlanDetailsTarget | undefined
    if (isEditMode) {
      if (existingDayPlan && linkedShare) {
        detailsTarget = { dayPlanId: existingDayPlan.id }

        const current =
          useServiceReport
            .getState()
            .dayPlans.find((plan) => plan.id === existingDayPlan.id)
            ?.buddyShare ?? linkedShare

        const ownMinutes =
          plannedByOrganizer !== undefined
            ? plannedMinutes !== plannedByOrganizer
            : !!current.ownMinutes || plannedMinutes !== existingDayPlan.minutes
        const { ownMinutes: _own, ...link } = current
        updateDayPlan({
          id: existingDayPlan.id,
          minutes: plannedMinutes,
          categoryId: selectedCategoryId,
          buddyShare: ownMinutes ? { ...link, ownMinutes: true } : link,
          ...planReminderIntent(
            existingDayPlan.id,
            planDate,
            startTimeInMinutes
          ),
        })
        analytics.capture('buddy_linked_plan_saved', { own_hours: ownMinutes })
      } else if (existingDayPlan) {
        detailsTarget = { dayPlanId: existingDayPlan.id }
        updateDayPlan({
          id: existingDayPlan.id,
          date: planDate,
          startTimeInMinutes,
          anytime: anytime || undefined,
          minutes: plannedMinutes,
          categoryId: selectedCategoryId,
          title: plannedTitle,
          location,
          ...savedNote,
          buddies: plannedBuddies,
          ...planReminderIntent(
            existingDayPlan.id,
            planDate,
            startTimeInMinutes
          ),
        })
      } else if (existingRecurringPlan && scope) {
        detailsTarget = saveExistingRecurringPlan(scope, stillInvited)
      }

      toast.success(i18n.t('success'), {
        message: i18n.t('updatedPlan'),
        durationMs: 2500,
      })
    } else {
      if (oneTime) {
        const id = Crypto.randomUUID()
        detailsTarget = { dayPlanId: id }
        addDayPlan({
          id,
          date: planDate,
          startTimeInMinutes,
          anytime: anytime || undefined,
          minutes: plannedMinutes,
          categoryId: selectedCategoryId,
          title: plannedTitle,
          location,
          ...savedNote,
          buddies: plannedBuddies,
          ...planReminderIntent(id, planDate, startTimeInMinutes),
        })
      } else {
        const id = Crypto.randomUUID()
        const payload = buildRecurringPayload()
        const first = firstOccurrence({ id, ...payload }) ?? payload.startDate
        detailsTarget = {
          recurringPlanId: id,
          date: first.toISOString(),
        }
        addRecurringPlan({
          id,
          ...payload,
          ...(recurringInvites && plannedBuddies
            ? changeInvitations(
                {},
                localDayKey(first),
                plannedBuddies,
                inviteScope
              )
            : {}),
        })
      }

      setPreferences({ planMinutes: plannedMinutes })

      toast.success(i18n.t('success'), {
        message: i18n.t('addedPlan'),
        durationMs: 2500,
      })
    }

    if (
      !oneTime &&
      recurringInvites &&
      (isEditMode
        ? currentBuddies.some((id) => !stillInvited.includes(id)) ||
          stillInvited.some((id) => !currentBuddies.includes(id))
        : plannedBuddies)
    )
      analytics.capture('buddy_recurring_invites_saved', {
        scope: scope ?? inviteScope,
        creating: !isEditMode,
        invited_buddies: stillInvited.length,
      })

    if (!isEditMode)
      analytics.capture('plan_created', {
        source,
        plan_kind: oneTime ? 'day' : 'recurring',
        scope: scope ?? 'all',
        frequency: oneTime ? undefined : frequency,
        has_category: !!selectedCategoryId,
        has_note: hasNote(savedNote),
        has_formatting: !!savedNote.noteDoc,
        note_photos: savedNote.noteDoc
          ? richTextImages(savedNote.noteDoc.doc).length
          : 0,
        has_title: !!plannedTitle,
        has_location: !!location,
        invited_buddies:
          oneTime || recurringInvites ? (plannedBuddies?.length ?? 0) : 0,
        reminder_enabled: notifyMe,
        time_mode: anytime ? 'hours' : 'span',
        prefilled: !!prefill,
        duration_prefilled:
          prefill?.minutes === undefined && plannedMinutes === planMinutes,
      })
    setSaveScopeModalOpen(false)
    const savedId = detailsTarget?.dayPlanId ?? detailsTarget?.recurringPlanId
    if (savedId) markSaved('plan', savedId)
    onSaved(detailsTarget)
  }

  const handlePrimarySave = () => {
    if (!validation.validate()) return
    if (existingRecurringPlan) {
      setSelectedSaveScope(null)
      setSaveScopeModalOpen(true)
      return
    }

    savePlan()
  }

  const handleRequestDelete = () => {
    confirmDeletePlan({
      recurring: !!existingRecurringPlan,
      onDelete: (scope) => {
        if (existingDayPlan) {
          deletePlan({ kind: 'day', planId: existingDayPlan.id })
        } else if (existingRecurringPlan) {
          deletePlan(
            {
              kind: 'recurring',
              planId: existingRecurringPlan.id,
              date: editingWriteDate,
            },
            scope
          )
        } else {
          return
        }

        toast.success(i18n.t('success'), {
          message: i18n.t('deleted'),
        })
        onDeleted()
      },
    })
  }

  const buddyRequests = useBuddies((state) => state.incomingClaims.length)

  const planHasEnded = anytime
    ? new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate() + 1
      ).getTime() <= Date.now()
    : date.getTime() + (hours * 60 + minutes) * 60 * 1000 <= Date.now()
  const invitedBuddyNames = activeBuddies
    .filter((buddy) => invitedBuddies.includes(buddy.inboxId))
    .map(buddyDisplayName)
    .join(', ')

  const setUpBuddies = () => {
    analytics.capture('buddies_opened', {
      source: 'plan_form',
      has_requests: buddyRequests > 0,
    })
    navigation.navigate('Buddies')
  }

  const buddiesRow =
    (!oneTime && !recurringInvites) ||
    linkedShare ||
    (planHasEnded && (oneTime || !!existingRecurringPlan))
      ? undefined
      : activeBuddies.length && buddiesAvailability !== 'hidden'
        ? {
            summary:
              invitedBuddyNames && !oneTime && !existingRecurringPlan
                ? [
                    i18n.t(
                      inviteScope === 'all'
                        ? 'planInvite_series'
                        : 'planInvite_first'
                    ),
                    invitedBuddyNames,
                  ].join(' · ')
                : invitedBuddyNames || undefined,
            description: !oneTime ? i18n.t('planInvite_window') : undefined,
            picker: (
              <>
                {!oneTime && !existingRecurringPlan && (
                  <SegmentedControl<'instance' | 'all'>
                    variant='pill'
                    options={[
                      { key: 'instance', label: i18n.t('planInvite_first') },
                      { key: 'all', label: i18n.t('planInvite_series') },
                    ]}
                    value={inviteScope}
                    onChange={setInviteScope}
                  />
                )}
                <BuddyPicker
                  chipsOnly
                  value={invitedBuddies}
                  onChange={setInvitedBuddies}
                  attendance={attendance}
                />
              </>
            ),
          }
        : buddiesAvailability === 'enabled'
          ? { setUp: setUpBuddies }
          : undefined

  const handleNotifyMeChange = async (on: boolean) => {
    if (on && !notificationsAllowed && !(await turnOnNotifications())) return
    setNotifyMe(on)
  }

  const handleWillEndChange = () => {
    setEndDate(willEnd ? null : date)
    setWillEnd(!willEnd)
  }

  const saveButton = (
    <ActionButton onPress={handlePrimarySave} testID='plan-save'>
      <Text
        style={{
          color: theme.colors.textInverse,
          fontFamily: theme.fonts.bold,
          fontSize: theme.fontSize('lg'),
        }}
      >
        {isEditMode
          ? i18n.t('save')
          : i18n.t(oneTime ? 'addOneTimePlan' : 'addRecurringPlan')}
      </Text>
    </ActionButton>
  )

  const inline = layout === 'inline'

  const kindControls = (
    <>
      {!isEditMode && (
        <PlanKindToggle oneTime={oneTime} setOneTime={setOneTime} />
      )}
      {!oneTime && (
        <PlanRecurrenceControls
          frequency={frequency}
          setFrequency={handleFrequencyChange}
          weekday={weekday}
          setWeekday={setWeekday}
          weekOfMonth={weekOfMonth}
          setWeekOfMonth={setWeekOfMonth}
        />
      )}
    </>
  )

  const durationControl = (
    <View>
      {linkedShare && (
        <Text
          style={{
            color: theme.colors.textAlt,
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('sm'),
            textAlign: 'center',
            marginBottom: 4,
          }}
        >
          {i18n.t('planForm_yourHours')}
        </Text>
      )}
      <DurationInput
        size={inline ? 'compact' : 'large'}
        hours={hours}
        minutes={minutes}
        setDuration={(nextHours, nextMinutes) => {
          setHours(nextHours)
          setMinutes(nextMinutes)
        }}
        invalid={validation.invalid('duration')}
        label={i18n.t(linkedShare ? 'planForm_yourHours' : 'planForm_duration')}
        maxHours={MAX_PLAN_HOURS}
        testID='plan'
      />
      {linkedShare &&
        organizerName &&
        plannedByOrganizer !== undefined &&
        hours * 60 + minutes !== plannedByOrganizer && (
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: theme.fontSize('sm'),
              textAlign: 'center',
              marginTop: 10,
            }}
          >
            {i18n.t('planForm_organizerPlanned', {
              name: organizerName,
              hours: organizerHours,
            })}
          </Text>
        )}
    </View>
  )

  const startTime: PlanStartTime | undefined = linkedShare
    ? undefined
    : {
        anytime,
        date,
        minutes: hours * 60 + minutes,
        setWhen: (when) => {
          setAnytime(when.anytime)
          setHours(Math.floor(when.minutes / 60))
          setMinutes(when.minutes % 60)
          if (when.startTimeInMinutes !== undefined) {
            const next = new Date(date)
            next.setHours(0, when.startTimeInMinutes, 0, 0)
            setDate(next)
          }
          setPreferences({ planTimeMode: when.anytime ? 'hours' : 'span' })
        },
      }

  const detailsList = (
    <PlanDetailsList
      organizerFields={linkedShare ? 'hidden' : 'editable'}
      startTime={startTime}
      title={title}
      setTitle={setTitle}
      location={
        placeSearchProvider('all')
          ? { value: location, onChange: setLocation }
          : undefined
      }
      note={note}
      setNote={setNote}
      buddies={buddiesRow}
      notifyMe={
        hasCapability('deviceNotifications')
          ? {
              on: notificationsAllowed && notifyMe,
              onToggle: (on) => void handleNotifyMeChange(on),
              description: notificationsAllowed
                ? undefined
                : i18n.t('notifyMe_description'),
              offset: anytime ? (
                <Text style={{ color: theme.colors.textAlt, fontSize: 12 }}>
                  {i18n.t('planForm_anytimeReminder', {
                    time: formatTime(anytimeReminderAt),
                  })}
                </Text>
              ) : (
                <ReminderOffsetSelect
                  value={notifyMeOffset}
                  onChange={setNotifyMeOffset}
                />
              ),

              notice: oneTime && reminderPassed && (
                <Text style={{ color: theme.colors.textAlt, fontSize: 12 }}>
                  {i18n.t('reminderTimePassed')}
                </Text>
              ),
            }
          : undefined
      }
      end={
        oneTime
          ? undefined
          : {
              willEnd,
              onToggle: handleWillEndChange,
              endDate,
              setEndDate,
            }
      }
      type={{
        invalid: validation.invalid('category'),
        value: typeValue,
        onChange: handleTypeChange,
        hint:
          typeValue === CUSTOM_TYPE_VALUE
            ? i18n.t('categoryNeeded')
            : undefined,
      }}
    />
  )

  const saveScopeModal = (
    <RecurringSaveScopeModal
      open={saveScopeModalOpen}
      selectedScope={selectedSaveScope}
      setSelectedScope={setSelectedSaveScope}
      onCancel={() => setSaveScopeModalOpen(false)}
      onConfirm={() => {
        if (!selectedSaveScope) return
        savePlan(selectedSaveScope)
      }}
    />
  )

  if (inline) {
    return (
      <>
        <View style={{ gap: 12 }}>
          {kindControls}
          {durationControl}
          {detailsList}
          {saveButton}
        </View>
        {saveScopeModal}
      </>
    )
  }

  return (
    <>
      <DockedFormLayout
        dock={
          <View
            style={{
              backgroundColor: theme.colors.backgroundLighter,
              borderTopStartRadius: 24,
              borderTopEndRadius: 24,
              borderTopWidth: 1,
              borderColor: theme.colors.border,
              paddingTop: 14,
              paddingHorizontal: 16,
              paddingBottom: Math.max(insets.bottom, 12),
            }}
          >
            <View
              style={{
                gap: 12,
                width: '100%',
                maxWidth: inputLayout.contentMaxWidth,
                alignSelf: 'center',
              }}
            >
              {kindControls}
              {saveButton}
            </View>
          </View>
        }
        contentContainerStyle={{
          flexGrow: 1,
          paddingBottom: 16,
          paddingHorizontal: inputLayout.horizontalPadding,
          width: '100%',
          maxWidth: inputLayout.contentMaxWidth,
          alignSelf: 'center',
        }}
      >
        {!linkedShare && (
          <PlanDateButton date={date} setDate={handleDateChange} />
        )}
        <View style={{ flexGrow: formAtTop ? 0 : 1, minHeight: 16 }} />
        <View style={{ gap: 16 }}>
          {linkedShare && <LinkedPlanBanner share={linkedShare} />}
          {durationControl}
          {detailsList}
        </View>
        {isEditMode && (
          <Button
            noTransform
            onPress={handleRequestDelete}
            accessibilityRole='button'
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              paddingVertical: 12,
            }}
          >
            <Text
              style={{
                color: theme.colors.error,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {i18n.t('deleteEllipsis')}
            </Text>
          </Button>
        )}
      </DockedFormLayout>
      {saveScopeModal}
    </>
  )
}

export const renderDaySheetPlanForm = ({
  date,
  layout,
  params,
  onDone,
  draftRef,
}: PlanFormSlot) => (
  <PlanDayForm
    params={params ?? { date: date.toISOString() }}
    source='day_sheet'
    layout={layout}
    draftRef={draftRef}
    onSaved={onDone}
    onDeleted={() => onDone()}
  />
)

export default PlanDayForm
