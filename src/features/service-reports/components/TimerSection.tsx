import {
  Pause as PauseIcon,
  Pencil as PencilIcon,
  Play as PlayIcon,
  RotateCcw as RotateCcwIcon,
} from 'lucide-react-native'
import React, { useState } from 'react'
import { View } from 'react-native'
import Text from '@/components/ui/MyText'
import Card from '@/components/ui/Card'
import LucideIcon from '@/components/ui/LucideIcon'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import i18n from '@/lib/locales'
import XView from '@/components/ui/layout/XView'
import {
  computeElapsedMs,
  formatMs,
  MIN_MS_TO_SAVE,
  RESET_CONFIRM_MIN_MS,
  sessionStartMs,
  splitElapsed,
  useElapsedMs,
  useElapsedReached,
  useStopWatch,
} from '@/features/service-reports/hooks/useStopWatch'
import TimerAdjustSheet from '@/features/service-reports/components/TimerAdjustSheet'
import type { StopwatchState } from '../../../../modules/stopwatch-bridge'
import useTheme from '@/contexts/theme'
import Button from '@/components/ui/Button'
import { useNavigation } from '@react-navigation/native'
import { RootStackNavigation } from '@/types/rootStack'
import HomeSectionMenu from '@/components/HomeSectionMenu'
import confirmDestructive from '@/lib/confirmDestructive'
import { formatSecondsSpoken } from '@/lib/minutes'
import useAppActive from '@/hooks/useAppActive'
import useShownInTab from '@/hooks/useShownInTab'

const TimerReadout = ({
  state,
  onPress,
  compact = false,
}: {
  state: StopwatchState
  onPress: () => void
  compact?: boolean
}) => {
  const theme = useTheme()
  const shown = useShownInTab()
  const active = useAppActive()
  const ms = useElapsedMs(state, shown && active)

  return (
    <Button
      noTransform
      onPress={onPress}
      testID='timer-readout'
      accessibilityRole='button'
      accessibilityLabel={formatSecondsSpoken(ms / 1000)}
      accessibilityHint={i18n.t('timerAdjustHint')}
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: compact ? 6 : 10,
        minHeight: MIN_TOUCH_TARGET,
        paddingHorizontal: 10,
        marginHorizontal: -10,
        marginVertical: compact ? -8 : 0,
        borderRadius: 999,
      }}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={{
          fontSize: compact ? theme.fontSize('md') : theme.fontSize('3xl'),
          fontFamily: compact ? theme.fonts.semiBold : theme.fonts.bold,
          color: compact ? theme.colors.textAlt : theme.colors.text,
          fontVariant: ['tabular-nums'],
        }}
      >
        {formatMs(ms)}
      </Text>
      <LucideIcon
        icon={PencilIcon}
        size={compact ? 14 : 18}
        strokeWidth={2}
        color={theme.colors.textAlt}
      />
    </Button>
  )
}

export const TimerSection = () => {
  const { start, stop, reset, setElapsed, isRunning, hasStarted, state } =
    useStopWatch()
  const navigation = useNavigation<RootStackNavigation>()
  const theme = useTheme()
  const hasTime = useElapsedReached(state, MIN_MS_TO_SAVE)
  const [adjusting, setAdjusting] = useState(false)
  const [adjustInitialMs, setAdjustInitialMs] = useState(0)

  const openAdjust = () => {
    setAdjustInitialMs(computeElapsedMs(state, Date.now()))
    setAdjusting(true)
  }

  const handleSave = () => {
    const now = Date.now()
    const ms = computeElapsedMs(state, now)
    const sessionStartedAt = sessionStartMs(state, now)
    navigation.navigate('Add Time', {
      ...splitElapsed(ms),
      date:
        sessionStartedAt != null
          ? new Date(sessionStartedAt).toISOString()
          : undefined,
      fromTimer: true,
      timerSessionStart: sessionStartedAt ?? undefined,
    })
  }

  const handleReset = () => {
    if (computeElapsedMs(state, Date.now()) < RESET_CONFIRM_MIN_MS) {
      reset()
      return
    }
    confirmDestructive({
      title: i18n.t('resetTimer'),
      description: i18n.t('resetTimer_description'),
      confirmLabel: i18n.t('reset'),
      onConfirm: reset,
    })
  }

  const isIdle = !hasStarted

  return (
    <>
      <HomeSectionMenu
        accessible={false}
        actions={[
          [
            {
              id: isRunning ? 'pause' : 'start',
              title: i18n.t(
                isRunning ? 'timerPauseAction' : 'timerStartAction'
              ),
              systemImage: isRunning ? 'pause' : 'play',
              onPress: isRunning ? stop : start,
            },
            {
              id: 'adjust',
              title: i18n.t('timerAdjustAction'),
              systemImage: 'pencil',
              onPress: openAdjust,
            },
            hasTime && {
              id: 'save',
              title: i18n.t('timerSaveAction'),
              systemImage: 'square.and.arrow.down',
              onPress: handleSave,
            },
            hasStarted && {
              id: 'reset',
              title: i18n.t('timerResetAction'),
              systemImage: 'arrow.counterclockwise',
              onPress: handleReset,
            },
          ],
        ]}
      >
        {isIdle ? (
          <Card
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingVertical: 14,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <View accessible accessibilityRole='header'>
                <Text
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.text,
                    fontSize: theme.fontSize('lg'),
                  }}
                >
                  {i18n.t('timer')}
                </Text>
              </View>
              <TimerReadout state={state} onPress={openAdjust} compact />
            </View>
            <Button
              accessibilityRole='button'
              accessibilityLabel={i18n.t('timerStart')}
              onPress={start}
              style={{
                minHeight: MIN_TOUCH_TARGET,
                paddingHorizontal: 18,
                paddingVertical: 10,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: theme.colors.accent,
                backgroundColor: theme.colors.accentTranslucent,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              <LucideIcon
                icon={PlayIcon}
                size={16}
                color={theme.colors.accent}
              />
              <Text
                style={{
                  color: theme.colors.accent,
                  fontFamily: theme.fonts.semiBold,
                  fontSize: theme.fontSize('md'),
                }}
              >
                {i18n.t('timerStartShort')}
              </Text>
            </Button>
          </Card>
        ) : (
          <Card>
            <View accessible accessibilityRole='header'>
              <Text
                style={{
                  fontFamily: theme.fonts.semiBold,
                  color: theme.colors.text,
                  fontSize: theme.fontSize('lg'),
                }}
              >
                {i18n.t('timer')}
              </Text>
            </View>
            <TimerReadout state={state} onPress={openAdjust} />
            <XView style={{ gap: 10 }}>
              <Button
                accessibilityRole='button'
                accessibilityLabel={i18n.t(
                  isRunning ? 'timerPause' : 'timerStart'
                )}
                style={{
                  minHeight: 46,
                  paddingVertical: 11,
                  paddingHorizontal: 14,
                  borderRadius: 999,
                  borderColor: isRunning
                    ? theme.colors.error
                    : theme.colors.accent,
                  borderWidth: 1,
                  backgroundColor: isRunning
                    ? theme.colors.errorTranslucent
                    : theme.colors.accentTranslucent,
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
                onPress={isRunning ? stop : start}
              >
                <LucideIcon
                  icon={isRunning ? PauseIcon : PlayIcon}
                  color={isRunning ? theme.colors.error : theme.colors.accent}
                  size={16}
                />
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    color: isRunning ? theme.colors.error : theme.colors.accent,
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('sm'),
                  }}
                >
                  {i18n.t(isRunning ? 'timerPauseShort' : 'timerStartShort')}
                </Text>
              </Button>
              <Button
                accessibilityRole='button'
                accessibilityLabel={i18n.t('reset')}
                variant='outline'
                style={{
                  minHeight: 46,
                  paddingVertical: 11,
                  paddingHorizontal: 12,
                  borderRadius: 999,
                  flex: 1,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
                onPress={handleReset}
              >
                <LucideIcon
                  icon={RotateCcwIcon}
                  size={16}
                  color={theme.colors.text}
                />
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    color: theme.colors.text,
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('sm'),
                  }}
                >
                  {i18n.t('reset')}
                </Text>
              </Button>

              <Button
                onPress={handleSave}
                disabled={!hasTime}
                variant='outline'
                style={{
                  minHeight: 46,
                  paddingVertical: 11,
                  paddingHorizontal: 12,
                  borderRadius: 999,
                  flex: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('sm'),
                    color: hasTime ? theme.colors.text : theme.colors.textAlt,
                  }}
                >
                  {i18n.t('save')}
                </Text>
              </Button>
            </XView>
          </Card>
        )}
      </HomeSectionMenu>
      <TimerAdjustSheet
        open={adjusting}
        initialElapsedMs={adjustInitialMs}
        state={state}
        hasStarted={hasStarted}
        onClose={() => setAdjusting(false)}
        onCommit={setElapsed}
      />
    </>
  )
}
