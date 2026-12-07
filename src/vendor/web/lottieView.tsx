import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type CSSProperties,
} from 'react'
import { StyleSheet, View } from 'react-native'
import type { LottieViewProps } from 'lottie-react-native'
import type { AnimationItem, LottiePlayer } from 'lottie-web'

type LottieHandle = {
  play: (startFrame?: number, endFrame?: number) => void
  reset: () => void
  pause: () => void
  resume: () => void
}

type PendingAction =
  | { type: 'play'; startFrame?: number; endFrame?: number }
  | { type: 'reset' }
  | { type: 'pause' }
  | { type: 'resume' }

type AnimationObject = {
  v?: string
  w?: number
  h?: number
  ip?: number
  op?: number
  layers?: unknown[]
}

let lottiePromise: Promise<LottiePlayer> | null = null

export const preloadLottie = (): Promise<LottiePlayer> => {
  if (!lottiePromise) {
    lottiePromise = import('lottie-web/build/player/lottie_light').then(
      (mod) => (mod.default ?? mod) as LottiePlayer
    )
  }
  return lottiePromise
}

const cloneAnimationData = (data: AnimationObject): AnimationObject => {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(data)
    } catch {}
  }
  return JSON.parse(JSON.stringify(data)) as AnimationObject
}

const resolveSource = (
  source: LottieViewProps['source']
): { animationData?: AnimationObject; path?: string } | null => {
  if (!source) return null
  if (typeof source === 'string') return { path: source }
  if (typeof source === 'object') {
    if ('uri' in source && typeof source.uri === 'string')
      return { path: source.uri }
    return { animationData: source as AnimationObject }
  }
  return null
}

const preserveAspectRatioFor = (
  resizeMode: LottieViewProps['resizeMode']
): string => (resizeMode === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet')

const runAction = (anim: AnimationItem, action: PendingAction) => {
  switch (action.type) {
    case 'play': {
      const { startFrame, endFrame } = action
      if (startFrame !== undefined && endFrame !== undefined) {
        anim.playSegments([startFrame, endFrame], true)
      } else if (startFrame !== undefined) {
        anim.goToAndPlay(startFrame, true)
      } else {
        anim.resetSegments(true)
        anim.goToAndPlay(0, true)
      }
      return
    }
    case 'reset':
      anim.resetSegments(true)
      anim.goToAndStop(0, true)
      return
    case 'pause':
      anim.pause()
      return
    case 'resume':
      anim.play()
  }
}

const containerStyle: CSSProperties = {
  width: '100%',
  height: '100%',
  overflow: 'hidden',
}

const LottieView = forwardRef<LottieHandle, LottieViewProps>(
  function LottieView(
    {
      source,
      autoPlay = false,
      loop = true,
      speed = 1,
      progress,
      resizeMode = 'contain',
      style,
      testID,
      onAnimationFinish,
      onAnimationLoaded,
      onAnimationFailure,
      onAnimationLoop,
      onLayout,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null)
    const animRef = useRef<AnimationItem | null>(null)
    const pendingRef = useRef<PendingAction | null>(null)

    const onFinishRef = useRef(onAnimationFinish)
    onFinishRef.current = onAnimationFinish
    const onLoadedRef = useRef(onAnimationLoaded)
    onLoadedRef.current = onAnimationLoaded
    const onFailureRef = useRef(onAnimationFailure)
    onFailureRef.current = onAnimationFailure
    const onLoopRef = useRef(onAnimationLoop)
    onLoopRef.current = onAnimationLoop

    const speedRef = useRef(speed)
    speedRef.current = speed
    const loopRef = useRef(loop)
    loopRef.current = loop
    const progressRef = useRef(progress)
    progressRef.current = progress

    useImperativeHandle(
      ref,
      () => ({
        play: (startFrame?: number, endFrame?: number) => {
          const action: PendingAction = { type: 'play', startFrame, endFrame }
          if (animRef.current) runAction(animRef.current, action)
          else pendingRef.current = action
        },
        reset: () => {
          const action: PendingAction = { type: 'reset' }
          if (animRef.current) runAction(animRef.current, action)
          else pendingRef.current = action
        },
        pause: () => {
          const action: PendingAction = { type: 'pause' }
          if (animRef.current) runAction(animRef.current, action)
          else pendingRef.current = action
        },
        resume: () => {
          const action: PendingAction = { type: 'resume' }
          if (animRef.current) runAction(animRef.current, action)
          else pendingRef.current = action
        },
      }),
      []
    )

    useEffect(() => {
      const container = containerRef.current
      const resolved = resolveSource(source)
      if (!container || !resolved) return
      let cancelled = false
      let instance: AnimationItem | null = null

      void preloadLottie()
        .then((lottie) => {
          if (cancelled || !containerRef.current) return
          const pending = pendingRef.current
          pendingRef.current = null
          const shouldAutoPlay =
            pending === null && autoPlay && progressRef.current === undefined
          instance = lottie.loadAnimation({
            container: containerRef.current,
            renderer: 'svg',
            loop: loopRef.current,
            autoplay: shouldAutoPlay,
            ...(resolved.animationData
              ? { animationData: cloneAnimationData(resolved.animationData) }
              : { path: resolved.path }),
            rendererSettings: {
              preserveAspectRatio: preserveAspectRatioFor(resizeMode),
              progressiveLoad: false,
            },
          })
          animRef.current = instance
          instance.setSpeed(speedRef.current)
          instance.addEventListener('complete', () => {
            onFinishRef.current?.(false)
          })
          instance.addEventListener('loopComplete', () => {
            onLoopRef.current?.()
          })
          instance.addEventListener('DOMLoaded', () => {
            onLoadedRef.current?.()
          })
          instance.addEventListener('data_failed', () => {
            onFailureRef.current?.('Failed to load Lottie animation')
          })
          if (progressRef.current !== undefined && instance.totalFrames > 0) {
            instance.goToAndStop(
              progressRef.current * instance.totalFrames,
              true
            )
          } else if (pending) {
            runAction(instance, pending)
          }
        })
        .catch((error: unknown) => {
          if (cancelled) return
          onFailureRef.current?.(
            error instanceof Error ? error.message : String(error)
          )
        })

      return () => {
        cancelled = true
        if (instance) {
          instance.destroy()
          if (animRef.current === instance) animRef.current = null
        }
      }
    }, [source, autoPlay, resizeMode])

    useEffect(() => {
      animRef.current?.setSpeed(speed)
    }, [speed])

    useEffect(() => {
      animRef.current?.setLoop(loop)
    }, [loop])

    useEffect(() => {
      const anim = animRef.current
      if (!anim || progress === undefined || anim.totalFrames <= 0) return
      anim.goToAndStop(progress * anim.totalFrames, true)
    }, [progress])

    const flat = StyleSheet.flatten(style)
    const resolved = resolveSource(source)
    const intrinsic = resolved?.animationData
    const needsAspect =
      intrinsic?.w &&
      intrinsic?.h &&
      flat?.height === undefined &&
      flat?.flex === undefined &&
      flat?.flexGrow === undefined &&
      flat?.bottom === undefined

    return (
      <View
        style={[
          needsAspect ? { aspectRatio: intrinsic.w! / intrinsic.h! } : null,
          style,
        ]}
        testID={testID}
        onLayout={onLayout}
      >
        <div ref={containerRef} style={containerStyle} />
      </View>
    )
  }
)

export default LottieView
