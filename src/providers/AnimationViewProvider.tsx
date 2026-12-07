import type LottieView from 'lottie-react-native'
import {
  PropsWithChildren,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { View } from 'react-native'
import {
  AnimationViewContext,
  AnimationViewCtx,
} from '@/contexts/AnimationView'
import useReduceMotionEnabled from '@/hooks/useReduceMotionEnabled'
import { prepareSound, useLazySound } from '@/lib/audio'
import { beginConfettiBeat, completeConfettiBeat } from '@/lib/celebrationCue'
import { lazyComponent } from '@/lib/lazyComponent'
import type ConfettiLottieComponent from '@/providers/ConfettiLottie'
export { prepareConfetti } from '@/providers/prepareConfetti'

interface Props {}

export const CONFETTI_DURATION = 3000
export const CONFETTI_DELAY_MS = 150

const ANIMATION_SAFETY_MS = CONFETTI_DELAY_MS + CONFETTI_DURATION + 1000
const CONFETTI_START_FRAME = 100
const CONFETTI_END_FRAME = 180

const ConfettiLottie = lazyComponent(
  (): typeof ConfettiLottieComponent =>
    require('@/providers/ConfettiLottie').default
)

const AnimationViewProvider: React.FC<PropsWithChildren<Props>> = ({
  children,
}) => {
  const lottieViewRef = useRef<LottieView | null>(null)
  const pendingSegmentRef = useRef<[number, number] | null>(null)
  const delayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const playSound = useLazySound('successChime')
  const reduceMotion = useReduceMotionEnabled()
  const [overlayMounted, setOverlayMounted] = useState(false)
  const pendingPlayRef = useRef(false)
  const safetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const beatActiveRef = useRef(false)

  const clearTimers = useCallback(() => {
    if (safetyTimerRef.current) {
      clearTimeout(safetyTimerRef.current)
      safetyTimerRef.current = null
    }
    if (delayTimerRef.current) {
      clearTimeout(delayTimerRef.current)
      delayTimerRef.current = null
    }
  }, [])

  const armSafety = useCallback(() => {
    if (safetyTimerRef.current) clearTimeout(safetyTimerRef.current)
    safetyTimerRef.current = setTimeout(() => {
      safetyTimerRef.current = null
      pendingSegmentRef.current = null
      setOverlayMounted(false)
    }, ANIMATION_SAFETY_MS)
  }, [])

  const setLottieRef = useCallback((instance: LottieView | null) => {
    lottieViewRef.current = instance
    if (!instance || !pendingSegmentRef.current) return
    const [start, end] = pendingSegmentRef.current
    pendingSegmentRef.current = null
    instance.play(start, end)
  }, [])

  const playSequence = useCallback(() => {
    pendingSegmentRef.current = null
    lottieViewRef.current?.reset()
    if (delayTimerRef.current) clearTimeout(delayTimerRef.current)
    delayTimerRef.current = setTimeout(() => {
      delayTimerRef.current = null
      playSound()
      if (lottieViewRef.current) {
        lottieViewRef.current.play(CONFETTI_START_FRAME, CONFETTI_END_FRAME)
      } else {
        pendingSegmentRef.current = [CONFETTI_START_FRAME, CONFETTI_END_FRAME]
      }
    }, CONFETTI_DELAY_MS)
  }, [playSound])

  const playConfetti = useCallback(() => {
    beatActiveRef.current = true
    beginConfettiBeat()
    prepareSound('successChime')
    if (reduceMotion) {
      setTimeout(playSound, CONFETTI_DELAY_MS)
      return
    }
    armSafety()
    if (overlayMounted) {
      playSequence()
      return
    }
    pendingPlayRef.current = true
    setOverlayMounted(true)
  }, [armSafety, overlayMounted, playSequence, playSound, reduceMotion])

  useEffect(() => {
    if (!overlayMounted) return
    if (!pendingPlayRef.current) return
    pendingPlayRef.current = false
    playSequence()
  }, [overlayMounted, playSequence])

  useEffect(
    () => () => {
      clearTimers()
      if (beatActiveRef.current) {
        beatActiveRef.current = false
        completeConfettiBeat()
      }
    },
    [clearTimers]
  )

  const handleAnimationFinish = useCallback(() => {
    beatActiveRef.current = false
    pendingSegmentRef.current = null
    clearTimers()
    lottieViewRef.current?.reset()
    setOverlayMounted(false)
  }, [clearTimers])

  const ctx: AnimationViewCtx = {
    playConfetti,
  }

  return (
    <AnimationViewContext.Provider value={ctx}>
      <View style={{ position: 'relative', flex: 1 }}>
        {children}
        {overlayMounted ? (
          <ConfettiLottie
            lottieRef={setLottieRef}
            onAnimationFinish={handleAnimationFinish}
          />
        ) : null}
      </View>
    </AnimationViewContext.Provider>
  )
}

export default AnimationViewProvider
