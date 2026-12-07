import { useState } from 'react'
import { Keyboard, Platform, StyleSheet, View } from 'react-native'
import moment from 'moment'
import { CalendarDays as CalendarDaysIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import DateTimePicker, { DateTimeDialog } from '@/components/ui/DateTimePicker'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PickerSheet from '@/components/ui/PickerSheet'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import {
  formatDate,
  formatDisplay,
  formatWeekdayMonthDayCompact,
} from '@/lib/dates'
import i18n from '@/lib/locales'
import { formatMinutes, formatMinutesCompact } from '@/lib/minutes'
import { calendarDaysBetween, localDayKey } from '@/lib/normalizeDate'
import { formatPlainNumber } from '@/lib/numbers'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import useReadableAccent from '@/features/service-reports/hooks/useReadableAccent'
import {
  entryDayCount,
  entryDays,
  loggedMinutesOnDays,
} from '@/features/service-reports/lib/entryDays'

export type DateInputMethod = 'day' | 'calendar'

const PILL_HEIGHT = 48

const dayLabel = (date: Date, today: Date) => {
  const day = moment(date)
  const fromToday = calendarDaysBetween(today, date)
  if (fromToday === 0) {
    return `${i18n.t('today')} · ${formatWeekdayMonthDayCompact(day)}`
  }
  if (fromToday === 1) {
    return `${i18n.t('tomorrow')} · ${formatWeekdayMonthDayCompact(day)}`
  }
  if (fromToday === -1) {
    return `${i18n.t('yesterday')} · ${formatWeekdayMonthDayCompact(day)}`
  }
  if (day.isSame(today, 'year')) return formatWeekdayMonthDayCompact(day)
  return formatDate(day, { style: 'medium' })
}

const onDay = (base: Date, picked: Date) => {
  const next = new Date(base)
  next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate())
  return next
}

const EntryDayPicker = (props: {
  date: Date
  setDate: (date: Date, method: DateInputMethod) => void
}) => {
  const theme = useTheme()
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const format = usePreferences((s) => s.timeDisplayFormat)
  const [picking, setPicking] = useState(false)
  const [draft, setDraft] = useState(props.date)
  const [width, setWidth] = useState(0)

  const today = new Date()
  const days = entryDays(
    props.date,
    today,
    entryDayCount(width, MIN_TOUCH_TARGET)
  )
  const logged = loggedMinutesOnDays(serviceReports, days)
  const selectedKey = localDayKey(props.date)
  const todayKey = localDayKey(today)
  const loggedColor = useReadableAccent()

  const open = () => {
    Keyboard.dismiss()
    setDraft(props.date)
    setPicking(true)
  }

  return (
    <View>
      <Button
        noTransform
        onPress={open}
        accessibilityRole='button'
        accessibilityLabel={i18n.t('date')}
        accessibilityValue={{ text: dayLabel(props.date, today) }}
        accessibilityHint={i18n.t('timeForm_otherDateHint')}
        testID='time-entry-date-row'
        style={{
          minHeight: MIN_TOUCH_TARGET,
          paddingHorizontal: 2,
          marginBottom: 4,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('md'),
            color: theme.colors.text,
          }}
        >
          {dayLabel(props.date, today)}
        </Text>
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 999,
            backgroundColor: theme.colors.card,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <LucideIcon
            icon={CalendarDaysIcon}
            size={16}
            color={theme.colors.text}
          />
        </View>
      </Button>
      <View
        accessibilityRole='radiogroup'
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', gap: 2 }}
      >
        {days.map((day) => {
          const key = localDayKey(day)
          const selected = key === selectedKey
          const minutes = logged.get(key) ?? 0
          return (
            <Button
              key={key}
              noTransform
              onPress={() => props.setDate(onDay(props.date, day), 'day')}
              accessibilityRole='radio'
              accessibilityLabel={dayLabel(day, today)}
              accessibilityValue={{
                text: minutes
                  ? i18n.t('timeForm_dayLogged', {
                      value: formatMinutes(minutes, format).formatted,
                    })
                  : i18n.t('timeForm_noTimeLogged'),
              }}
              accessibilityState={{ selected, checked: selected }}
              testID={`time-entry-day-${key}`}
              style={{
                flex: 1,
                alignItems: 'center',
              }}
            >
              <View
                style={{
                  width: '100%',
                  height: PILL_HEIGHT,
                  borderRadius: theme.numbers.borderRadiusMd,
                  borderCurve: 'continuous',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 1,
                  backgroundColor: selected ? theme.colors.card : 'transparent',
                  borderWidth: selected ? StyleSheet.hairlineWidth : 0,
                  borderColor: theme.colors.border,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: theme.fontSize('xs'),
                    fontFamily:
                      key === todayKey ? theme.fonts.bold : theme.fonts.medium,
                    color:
                      selected || key === todayKey
                        ? theme.colors.text
                        : theme.colors.textAlt,
                  }}
                >
                  {formatDisplay(day, 'ddd')}
                </Text>
                <Text
                  style={{
                    fontSize: 16,
                    lineHeight: 20,
                    fontFamily: selected
                      ? theme.fonts.bold
                      : theme.fonts.semiBold,
                    color: theme.colors.text,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {formatPlainNumber(day.getDate())}
                </Text>
              </View>
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11,
                  lineHeight: 14,
                  minHeight: 14,
                  marginTop: 3,
                  fontFamily: theme.fonts.semiBold,
                  color: loggedColor,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {formatMinutesCompact(minutes)}
              </Text>
            </Button>
          )
        })}
      </View>
      {Platform.select({ android: true, ios: false, web: false }) ? (
        picking && (
          <DateTimeDialog
            part='date'
            value={props.date}
            onPick={(picked) => {
              setPicking(false)
              props.setDate(onDay(props.date, picked), 'calendar')
            }}
            onDismiss={() => setPicking(false)}
          />
        )
      ) : (
        <PickerSheet
          open={picking}
          onCancel={() => setPicking(false)}
          onDone={() => {
            setPicking(false)
            props.setDate(onDay(props.date, draft), 'calendar')
          }}
          doneTestID='time-entry-date-done'
        >
          <View
            style={{
              alignItems: 'center',
              paddingHorizontal: 8,
              paddingTop: Platform.OS === 'web' ? 16 : 0,
              paddingBottom: Platform.OS === 'web' ? 4 : 0,
            }}
          >
            <DateTimePicker
              value={draft}
              display='inline'
              onChange={(_, picked) => picked && setDraft(picked)}
            />
          </View>
        </PickerSheet>
      )}
    </View>
  )
}

export default EntryDayPicker
