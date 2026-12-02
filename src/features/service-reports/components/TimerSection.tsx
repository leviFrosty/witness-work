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
import IconButton from '@/components/ui/IconButton'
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
import { tracking } from '@/lib/tracking'
import confirmDestructive from '@/lib/confirmDestructive'
import { formatSecondsSpoken } from '@/lib/minutes'
import useAppActive from '@/hooks/useAppActive'
import useShownInTab from '@/hooks/useShownInTab'

const TimerReadout = ({
  state,
  onPress,
}: {
  state: StopwatchState
  onPress: () => void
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
        gap: 10,
        minHeight: MIN_TOUCH_TARGET,
        paddingHorizontal: 10,
        marginHorizontal: -10,
        borderRadius: theme.numbers.borderRadiusSm,
      }}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={{
          fontSize: theme.fontSize('3xl'),
          fontFamily: theme.fonts.bold,
          fontVariant: ['tabular-nums'],
        }}
      >
        {formatMs(ms)}
      </Text>
      <LucideIcon
        icon={PencilIcon}
        size={18}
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
        <Card>
          <View accessible accessibilityRole='header'>
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
                textTransform: 'uppercase',
                letterSpacing: tracking(0.5),
              }}
            >
              {i18n.t('timer')}
            </Text>
          </View>
          <TimerReadout state={state} onPress={openAdjust} />
          <XView>
            <Button
              accessibilityRole='button'
              accessibilityLabel={i18n.t(
                isRunning ? 'timerPause' : 'timerStart'
              )}
              style={{
                paddingVertical: 12,
                paddingHorizontal: 24,
                borderRadius: theme.numbers.borderRadiusSm,
                borderColor: isRunning
                  ? theme.colors.error
                  : theme.colors.accent,
                borderWidth: 1,
                backgroundColor: isRunning
                  ? theme.colors.errorTranslucent
                  : theme.colors.accentTranslucent,
                flex: 1,
                alignItems: 'center',
              }}
              onPress={isRunning ? stop : start}
            >
              <IconButton
                icon={isRunning ? PauseIcon : PlayIcon}
                color={isRunning ? theme.colors.error : theme.colors.accent}
                size={theme.fontSize('lg')}
              />
            </Button>
            <Button
              accessibilityRole='button'
              accessibilityLabel={i18n.t('reset')}
              variant='outline'
              style={{
                paddingVertical: 12,
                borderRadius: theme.numbers.borderRadiusSm,
                flex: 1,
                justifyContent: 'center',
              }}
              onPress={handleReset}
            >
              <IconButton icon={RotateCcwIcon} size={theme.fontSize('lg')} />
            </Button>

            <Button
              onPress={handleSave}
              disabled={!hasTime}
              variant='outline'
              style={{
                paddingVertical: 12,
                borderRadius: theme.numbers.borderRadiusSm,
                flex: 1,
                justifyContent: 'center',
              }}
            >
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  textDecorationLine: 'underline',
                  color: hasTime ? theme.colors.text : theme.colors.textAlt,
                }}
              >
                {i18n.t('save')}
              </Text>
            </Button>
          </XView>
        </Card>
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
