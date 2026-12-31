import type { ReactElement } from 'react'
import {
  Gesture,
  GestureDetector,
  HoverEffect,
  PointerType,
} from 'react-native-gesture-handler'
import {
  notePointerHover,
  supportsPointerEffects,
  supportsPointerHover,
} from '@/lib/pointerHover'

export type PointerEffect = 'highlight' | 'lift' | 'none'
export type SimultaneousGesture = ReturnType<typeof Gesture.Manual>

const EFFECTS = {
  highlight: HoverEffect.HIGHLIGHT,
  lift: HoverEffect.LIFT,
  none: HoverEffect.NONE,
} as const

type Props = {
  children: ReactElement

  effect?: PointerEffect
  onHoverChange?: (hovered: boolean) => void

  onFocusVisibleChange?: (focused: boolean) => void

  enabled?: boolean

  gesture?: SimultaneousGesture
}

export default function PointerHover({
  children,
  effect = 'none',
  onHoverChange,
  enabled = true,
  gesture,
}: Props) {
  const hasEffect = supportsPointerEffects && effect !== 'none'
  if (!supportsPointerHover || (!hasEffect && !onHoverChange)) {
    return gesture ? (
      <GestureDetector gesture={gesture}>{children}</GestureDetector>
    ) : (
      children
    )
  }

  const hover = Gesture.Hover()
    .runOnJS(true)
    .enabled(enabled)
    .effect(EFFECTS[effect])
    .onBegin((event) => {
      notePointerHover(
        event.pointerType === PointerType.STYLUS ? 'stylus' : 'pointer'
      )
      onHoverChange?.(true)
    })
    .onFinalize(() => onHoverChange?.(false))

  const combined = gesture ? Gesture.Simultaneous(hover, gesture) : hover

  return <GestureDetector gesture={combined}>{children}</GestureDetector>
}

export { default as HoverTint } from '@/components/ui/HoverTint'
