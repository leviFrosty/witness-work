import { useState } from 'react'
import { Keyboard, Platform, StyleSheet, View } from 'react-native'
import {
  Minus as MinusIcon,
  Pencil as PencilIcon,
  Plus as PlusIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PickerSheet from '@/components/ui/PickerSheet'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import WheelPicker from '@/components/ui/WheelPicker'
import useTheme from '@/contexts/theme'
import { lightModeColors } from '@/constants/theme'
import { entryMinutes, splitMinutes } from '@/lib/entryMinutes'
import i18n from '@/lib/locales'
import {
  formatMinutes,
  formatMinutesCompact,
  useFormattedMinutes,
} from '@/lib/minutes'
import { formatPlainNumber } from '@/lib/numbers'
import { usePreferences } from '@/stores/preferences'
import {
  DURATION_PRESETS,
  DURATION_STEP,
  isExactInFormat,
  MAX_DURATION_HOURS,
  maxDurationMinutes,
  stepDuration,
} from '@/lib/durationInput'

export type DurationInputMethod = 'preset' | 'stepper' | 'exact' | 'plan'

type Props = {
  hours: number
  minutes: number
  setDuration: (hours: number, minutes: number) => void

  onInput?: (method: DurationInputMethod) => void
  invalid?: boolean

  size: 'large' | 'compact'

  label?: string

  maxHours?: number

  testID: string
}

const useControlColors = () => {
  const theme = useTheme()
  const isLight = theme.colors.background === lightModeColors.background
  return isLight
    ? {
        stepFill: theme.colors.card,
        stepDisabledFill: 'rgba(118,118,128,0.08)',
        compactPillFill: 'rgba(118,118,128,0.08)',
      }
    : {
        stepFill: theme.colors.card,
        stepDisabledFill: 'rgba(255,255,255,0.07)',
        compactPillFill: 'rgba(118,118,128,0.16)',
      }
}

const Step = (props: {
  icon: AppIcon
  label: string
  disabled?: boolean
  onPress: () => void
}) => {
  const theme = useTheme()
  const { stepFill, stepDisabledFill } = useControlColors()
  return (
    <Button
      noTransform
      onPress={props.disabled ? undefined : props.onPress}
      accessibilityRole='button'
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: !!props.disabled }}
      style={{
        width: 48,
        height: 48,
        borderRadius: 24,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: props.disabled ? stepDisabledFill : stepFill,
      }}
    >
      <LucideIcon
        icon={props.icon}
        size={22}
        strokeWidth={2.25}
        color={props.disabled ? theme.colors.textAlt : theme.colors.text}
        style={props.disabled ? { opacity: 0.7 } : undefined}
      />
    </Button>
  )
}

const DurationValue = (props: {
  minutes: number
  size: 'large' | 'compact'
}) => {
  const theme = useTheme()
  const { formatted } = useFormattedMinutes(props.minutes)
  const large = props.size === 'large'
  const fontSize = large ? 64 : 40

  const parts = formatted.split(/(\d+(?:[.,]\d+)?)/).filter(Boolean)
  return (
    <Text
      numberOfLines={1}
      adjustsFontSizeToFit
      minimumFontScale={0.6}
      style={{
        fontSize,
        lineHeight: large ? Math.round(fontSize * 1.08) : undefined,
        fontFamily: theme.fonts.bold,
        color: props.minutes ? theme.colors.text : theme.colors.textAlt,
        fontVariant: ['tabular-nums'],
        textAlign: 'center',
      }}
    >
      {parts.map((part, index) =>
        /\d/.test(part) ? (
          part
        ) : (
          <Text
            key={index}
            style={{
              fontSize: fontSize * (large ? 0.42 : 0.6),
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.textAlt,
            }}
          >
            {part}
          </Text>
        )
      )}
    </Text>
  )
}

const Presets = (props: {
  value: number
  onChange: (minutes: number) => void
  testID: string
}) => {
  const theme = useTheme()
  const format = usePreferences((s) => s.timeDisplayFormat)
  return (
    <View
      accessibilityRole='radiogroup'
      style={{ flexDirection: 'row', gap: 8 }}
    >
      {DURATION_PRESETS.map((preset) => {
        const active = preset === props.value
        return (
          <View
            key={preset}
            style={{
              flex: 1,
              borderRadius: 999,
              borderCurve: 'continuous',
              backgroundColor: theme.colors.card,
            }}
          >
            <Button
              noTransform
              onPress={() => props.onChange(preset)}
              accessibilityRole='radio'
              accessibilityLabel={formatMinutes(preset, format).formatted}
              accessibilityState={{ selected: active, checked: active }}
              testID={`${props.testID}-preset-${preset}`}
              style={{
                height: MIN_TOUCH_TARGET,
                borderRadius: 999,
                borderCurve: 'continuous',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: active
                  ? theme.colors.accentTranslucent
                  : 'transparent',
                borderWidth: active ? 1.5 : 0,
                borderColor: theme.colors.accent,
              }}
            >
              <Text
                style={{
                  fontSize: theme.fontSize('md'),
                  color: theme.colors.text,
                  fontFamily: active ? theme.fonts.bold : theme.fonts.semiBold,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {format === 'decimal'
                  ? formatMinutesCompact(preset / 60, { unit: 'hours' })
                  : formatMinutesCompact(preset)}
              </Text>
            </Button>
          </View>
        )
      })}
    </View>
  )
}

const DurationInput = (props: Props) => {
  const theme = useTheme()
  const { compactPillFill } = useControlColors()
  const total = entryMinutes(props)
  const { formatted } = useFormattedMinutes(total)
  const format = usePreferences((s) => s.timeDisplayFormat)
  const large = props.size === 'large'
  const maxHours = props.maxHours ?? MAX_DURATION_HOURS

  const exact = isExactInFormat(total, format)
    ? undefined
    : formatMinutes(total, 'short').formatted
  const subtitle =
    exact ?? (total === 0 ? i18n.t('timeForm_tapForExact') : undefined)
  const [picking, setPicking] = useState(false)
  const [draftHours, setDraftHours] = useState(props.hours)
  const [draftMinutes, setDraftMinutes] = useState(props.minutes)
  const setTotal = (next: number, method: DurationInputMethod) => {
    const { hours, minutes } = splitMinutes(next)
    props.setDuration(hours, minutes)
    props.onInput?.(method)
  }
  const openWheels = () => {
    Keyboard.dismiss()
    setDraftHours(props.hours)
    setDraftMinutes(props.minutes)
    setPicking(true)
  }
  const wheel = (values: number[]) =>
    values.map((value) => ({ value, label: formatPlainNumber(value) }))
  const unit = (text: string) => (
    <Text style={{ color: theme.colors.textAlt, minWidth: 40 }}>{text}</Text>
  )

  return (
    <View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Step
          icon={MinusIcon}
          label={i18n.t('timeForm_less', {
            duration: formatMinutesCompact(DURATION_STEP),
          })}
          disabled={total === 0}
          onPress={() => setTotal(stepDuration(total, -1, maxHours), 'stepper')}
        />
        <Button
          noTransform
          onPress={openWheels}
          accessibilityRole='button'
          accessibilityLabel={props.label ?? i18n.t('time')}
          accessibilityValue={{ text: exact ?? formatted }}
          accessibilityHint={i18n.t('timeForm_exactHint')}
          testID={`${props.testID}-duration-pill`}
          style={{
            flex: 1,
            minHeight: large ? 76 : 64,
            paddingHorizontal: 18,
            borderRadius: large
              ? inputLayout.sectionRadius
              : theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            backgroundColor: large ? theme.colors.card : compactPillFill,

            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',

            borderWidth: props.invalid
              ? 1.5
              : large
                ? 0
                : StyleSheet.hairlineWidth,
            borderColor: props.invalid
              ? theme.colors.error
              : theme.colors.border,
          }}
        >
          <View style={{ flexShrink: 1, marginHorizontal: large ? 22 : 19 }}>
            <DurationValue minutes={total} size={props.size} />
            <View
              pointerEvents='none'
              style={{
                position: 'absolute',
                start: '100%',
                top: 0,
                bottom: 0,
                justifyContent: 'center',
                paddingStart: large ? 7 : 6,
                paddingTop: large ? 14 : 8,
              }}
            >
              <LucideIcon
                icon={PencilIcon}
                size={large ? 15 : 13}
                strokeWidth={1.75}
                color={theme.colors.textAlt}
                style={{ opacity: 0.55 }}
              />
            </View>
          </View>
        </Button>
        <Step
          icon={PlusIcon}
          label={i18n.t('timeForm_more', {
            duration: formatMinutesCompact(DURATION_STEP),
          })}
          disabled={total >= maxDurationMinutes(maxHours)}
          onPress={() => setTotal(stepDuration(total, 1, maxHours), 'stepper')}
        />
      </View>
      <View
        style={{ height: large ? 24 : 20, marginTop: 6 }}
        accessibilityElementsHidden
        importantForAccessibility='no-hide-descendants'
      >
        {subtitle && (
          <Text
            numberOfLines={1}
            style={{
              textAlign: 'center',
              fontSize: theme.fontSize('sm'),
              fontFamily: theme.fonts.medium,
              color: theme.colors.textAlt,
            }}
          >
            {subtitle}
          </Text>
        )}
      </View>
      <View>
        <Presets
          value={total}
          onChange={(minutes) => setTotal(minutes, 'preset')}
          testID={props.testID}
        />
      </View>

      <PickerSheet
        open={picking}
        onCancel={() => setPicking(false)}
        onDone={() => {
          setPicking(false)
          props.setDuration(draftHours, draftMinutes)
          props.onInput?.('exact')
        }}
        doneTestID={`${props.testID}-picker-done`}
        title={props.label}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 16,
            paddingTop: Platform.OS === 'web' ? 16 : 0,
            paddingBottom: Platform.OS === 'web' ? 4 : 0,
          }}
        >
          <View style={{ flex: 1 }}>
            <WheelPicker
              data={wheel([...Array(maxHours + 1).keys()])}
              value={draftHours}
              onValueChange={setDraftHours}
              accessibilityLabel={i18n.t('hours')}
              testID={`${props.testID}-duration-hours`}
            />
          </View>
          {unit(i18n.t('hours_lowercase'))}
          <View style={{ flex: 1 }}>
            <WheelPicker
              data={wheel([...Array(60).keys()])}
              value={draftMinutes}
              onValueChange={setDraftMinutes}
              accessibilityLabel={i18n.t('minutes')}
              testID={`${props.testID}-duration-minutes`}
            />
          </View>
          {unit(i18n.t('minutes_lowercase'))}
        </View>
      </PickerSheet>
    </View>
  )
}

export default DurationInput
