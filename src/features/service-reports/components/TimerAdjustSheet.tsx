import { useState } from 'react'
import { Platform, View } from 'react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import PickerSheet from '@/components/ui/PickerSheet'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import WheelPicker from '@/components/ui/WheelPicker'
import useTheme from '@/contexts/theme'
import { entryMinutes, splitMinutes } from '@/lib/entryMinutes'
import i18n from '@/lib/locales'
import { formatMinutesCompact } from '@/lib/minutes'
import { formatPlainNumber } from '@/lib/numbers'
import {
  computeElapsedMs,
  splitElapsed,
} from '@/features/service-reports/hooks/useStopWatch'
import type { StopwatchState } from '../../../../modules/stopwatch-bridge'

const QUICK_ADD_MINUTES = [5, 10, 15] as const
const MAX_TIMER_HOURS = 23

type EditMode = 'unchanged' | 'delta' | 'exact'

type Props = {
  open: boolean
  initialElapsedMs: number
  state: StopwatchState
  hasStarted: boolean
  onClose: () => void
  onCommit: (elapsedMs: number, startRunning: boolean) => void
}

const TimerAdjustSheet = ({
  open,
  initialElapsedMs,
  state,
  hasStarted,
  onClose,
  onCommit,
}: Props) => {
  const theme = useTheme()
  const initialSplit = splitElapsed(initialElapsedMs)
  const maxHours = Math.max(MAX_TIMER_HOURS, initialSplit.hours)
  const maxMinutes = maxHours * 60 + 59

  const [wasOpen, setWasOpen] = useState(open)
  const [draftHours, setDraftHours] = useState(initialSplit.hours)
  const [draftMinutes, setDraftMinutes] = useState(initialSplit.minutes)
  const [mode, setMode] = useState<EditMode>('unchanged')
  const [deltaMinutes, setDeltaMinutes] = useState(0)
  const [wheelKey, setWheelKey] = useState(0)

  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setDraftHours(initialSplit.hours)
      setDraftMinutes(initialSplit.minutes)
      setMode('unchanged')
      setDeltaMinutes(0)
      setWheelKey((k) => k + 1)
    }
  }

  const draftTotal = entryMinutes({ hours: draftHours, minutes: draftMinutes })

  const addQuickMinutes = (delta: number) => {
    const nextTotal = Math.min(maxMinutes, draftTotal + delta)
    const { hours, minutes } = splitMinutes(nextTotal)
    setDraftHours(hours)
    setDraftMinutes(minutes)
    setWheelKey((k) => k + 1)
    if (mode !== 'exact') {
      setMode('delta')
      setDeltaMinutes((prev) => prev + delta)
    }
  }

  const handleHoursChange = (hours: number) => {
    setDraftHours(hours)
    setMode('exact')
  }

  const handleMinutesChange = (minutes: number) => {
    setDraftMinutes(minutes)
    setMode('exact')
  }

  const handleDone = () => {
    onClose()
    if (mode === 'unchanged') return
    const nextMs =
      mode === 'delta'
        ? Math.min(
            maxMinutes * 60_000,
            Math.max(
              0,
              computeElapsedMs(state, Date.now()) + deltaMinutes * 60_000
            )
          )
        : draftTotal * 60_000
    onCommit(nextMs, !hasStarted && nextMs > 0)
  }

  const wheel = (values: number[]) =>
    values.map((value) => ({ value, label: formatPlainNumber(value) }))
  const unit = (text: string) => (
    <Text style={{ color: theme.colors.textAlt, minWidth: 40 }}>{text}</Text>
  )

  return (
    <PickerSheet
      open={open}
      onCancel={onClose}
      onDone={handleDone}
      doneTestID='timer-adjust-done'
      doneLabel={
        !hasStarted && draftTotal > 0
          ? i18n.t('timerAdjustStart')
          : i18n.t('done')
      }
      title={i18n.t('timerAdjustTitle')}
      headerTitle={i18n.t('timerAdjustTitle')}
    >
      <View
        style={{
          flexDirection: 'row',
          gap: 8,
          paddingHorizontal: 16,
          paddingTop: 14,
          paddingBottom: Platform.OS === 'web' ? 14 : 4,
        }}
      >
        {QUICK_ADD_MINUTES.map((delta) => {
          const compact = formatMinutesCompact(delta)
          return (
            <View
              key={delta}
              style={{
                flex: 1,
                borderRadius: theme.numbers.borderRadiusMd,
                borderCurve: 'continuous',
                backgroundColor: theme.colors.card,
              }}
            >
              <Button
                noTransform
                onPress={() => addQuickMinutes(delta)}
                disabled={draftTotal >= maxMinutes}
                accessibilityRole='button'
                accessibilityLabel={i18n.t('timeForm_more', {
                  duration: compact,
                })}
                testID={`timer-adjust-add-${delta}`}
                style={{
                  height: MIN_TOUCH_TARGET,
                  borderRadius: theme.numbers.borderRadiusMd,
                  borderCurve: 'continuous',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  opacity: draftTotal >= maxMinutes ? 0.45 : 1,
                }}
              >
                <Text
                  style={{
                    fontSize: theme.fontSize('md'),
                    color: theme.colors.text,
                    fontFamily: theme.fonts.semiBold,
                  }}
                >
                  {i18n.t('timerAdjust_addMinutes', { duration: compact })}
                </Text>
              </Button>
            </View>
          )
        })}
      </View>
      <View
        key={wheelKey}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 16,
          paddingBottom: Platform.OS === 'web' ? 4 : 0,
        }}
      >
        <View style={{ flex: 1 }}>
          <WheelPicker
            data={wheel([...Array(maxHours + 1).keys()])}
            value={draftHours}
            onValueChange={handleHoursChange}
            accessibilityLabel={i18n.t('hours')}
            testID='timer-adjust-hours'
          />
        </View>
        {unit(i18n.t('hours_lowercase'))}
        <View style={{ flex: 1 }}>
          <WheelPicker
            data={wheel([...Array(60).keys()])}
            value={draftMinutes}
            onValueChange={handleMinutesChange}
            accessibilityLabel={i18n.t('minutes')}
            testID='timer-adjust-minutes'
          />
        </View>
        {unit(i18n.t('minutes_lowercase'))}
      </View>
    </PickerSheet>
  )
}

export default TimerAdjustSheet
