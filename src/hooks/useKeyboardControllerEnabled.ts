import { useEffect } from 'react'
import { Keyboard, Platform } from 'react-native'
import {
  KeyboardController,
  KeyboardEvents,
  useKeyboardContext,
} from 'react-native-keyboard-controller'
import type { SharedValue } from 'react-native-reanimated'

const HIDE_FALLBACK_MS = 100

let activeLeases = 0
let cancelPendingDisable: (() => void) | null = null

const clearPendingDisable = () => {
  cancelPendingDisable?.()
  cancelPendingDisable = null
}

const isKeyboardOpen = () =>
  Keyboard.isVisible() || KeyboardController.isVisible()

const resetValues = (
  height: SharedValue<number>,
  progress: SharedValue<number>
) => {
  height.value = 0
  progress.value = 0
}

const disableWhenHidden = (
  setEnabled: (enabled: boolean) => void,
  height: SharedValue<number>,
  progress: SharedValue<number>
) => {
  clearPendingDisable()

  const finish = () => {
    clearPendingDisable()
    if (activeLeases > 0) return
    resetValues(height, progress)
    setEnabled(false)
  }

  if (!isKeyboardOpen()) {
    finish()
    return
  }

  let fallbackTimer: ReturnType<typeof setTimeout> | null = null
  const kcSub = KeyboardEvents.addListener('keyboardDidHide', finish)
  const rnSub = Keyboard.addListener('keyboardDidHide', () => {
    if (fallbackTimer !== null) return
    fallbackTimer = setTimeout(finish, HIDE_FALLBACK_MS)
  })

  cancelPendingDisable = () => {
    kcSub.remove()
    rnSub.remove()
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer)
      fallbackTimer = null
    }
  }
}

export default function useKeyboardControllerEnabled(active = true) {
  const {
    setEnabled,
    reanimated: { height, progress },
  } = useKeyboardContext()

  useEffect(() => {
    if (!active || Platform.OS === 'web') return

    activeLeases++
    clearPendingDisable()
    if (!isKeyboardOpen()) resetValues(height, progress)
    setEnabled(true)

    return () => {
      activeLeases = Math.max(0, activeLeases - 1)
      if (activeLeases === 0) disableWhenHidden(setEnabled, height, progress)
    }
  }, [active, setEnabled, height, progress])
}

export const resetKeyboardControllerLeasesForTest = () => {
  activeLeases = 0
  clearPendingDisable()
}
