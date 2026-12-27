import { type ReactElement, useEffect, useRef, useState } from 'react'
import {
  Platform,
  type StyleProp,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native'
import { create } from 'zustand'
import useTheme from '@/contexts/theme'
import FullWindowOverlay from '@/components/ui/FullWindowOverlay'
import PointerHover, { type PointerEffect } from '@/components/ui/PointerHover'
import Text from '@/components/ui/MyText'
import { isRtlLayout } from '@/lib/direction'
import {
  describeControl,
  tooltipDomId,
} from '@/components/ui/web/describeControl'

type Placement = 'right' | 'left' | 'top' | 'bottom'
type Rect = { x: number; y: number; width: number; height: number }
type Tip = { id: number; label: string; anchor: Rect; placement: Placement }

const useTooltip = create<{ tip: Tip | null }>(() => ({ tip: null }))

const SHOW_DELAY_MS = 500

const WARM_MS = 600
const GAP = 8
const EDGE = 8

let nextId = 0
let lastHiddenAt = 0

type Props = {
  label: string
  children: ReactElement
  placement?: Placement

  enabled?: boolean
  effect?: PointerEffect

  style?: StyleProp<ViewStyle>
}

export default function PointerTooltip({
  label,
  children,
  placement = 'bottom',
  enabled = true,
  effect = 'highlight',
  style,
}: Props) {
  const anchorRef = useRef<View>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const shownId = useRef<number>(undefined)
  const requestSeq = useRef(0)

  const undescribe = useRef<() => void>(undefined)

  const hide = () => {
    requestSeq.current += 1
    clearTimeout(timer.current)
    undescribe.current?.()
    undescribe.current = undefined
    if (shownId.current === undefined) return
    if (useTooltip.getState().tip?.id === shownId.current) {
      useTooltip.setState({ tip: null })
      lastHiddenAt = Date.now()
    }
    shownId.current = undefined
  }

  const show = () => {
    const seq = ++requestSeq.current
    anchorRef.current?.measureInWindow((x, y, width, height) => {
      if (requestSeq.current !== seq) return
      if (!width && !height) return
      const id = ++nextId
      shownId.current = id
      if (Platform.OS === 'web') {
        undescribe.current?.()
        undescribe.current = describeControl(
          anchorRef.current,
          tooltipDomId(id)
        )
      }
      useTooltip.setState({
        tip: { id, label, anchor: { x, y, width, height }, placement },
      })
    })
  }

  useEffect(() => hide, [])
  useEffect(() => {
    if (!enabled) hide()
  }, [enabled])

  return (
    <PointerHover
      effect={effect}
      onFocusVisibleChange={
        enabled
          ? (focused) => {
              if (!focused) return hide()
              clearTimeout(timer.current)
              timer.current = setTimeout(show, 0)
            }
          : undefined
      }
      onHoverChange={
        enabled
          ? (hovered) => {
              if (!hovered) return hide()
              clearTimeout(timer.current)
              const warm = Date.now() - lastHiddenAt < WARM_MS
              timer.current = setTimeout(show, warm ? 0 : SHOW_DELAY_MS)
            }
          : undefined
      }
    >
      {}
      <View
        ref={anchorRef}
        collapsable={false}
        onTouchStart={hide}
        onPointerDown={Platform.OS === 'web' ? hide : undefined}
        style={style}
      >
        {children}
      </View>
    </PointerHover>
  )
}

export function PointerTooltipLayer() {
  const tip = useTooltip((s) => s.tip)
  if (!tip) return null

  return (
    <FullWindowOverlay>
      <PlacedTooltip key={tip.id} tip={tip} />
    </FullWindowOverlay>
  )
}

function PlacedTooltip({ tip }: { tip: Tip }) {
  const window = useWindowDimensions()
  const [size, setSize] = useState<Size>()
  const { anchor } = tip

  const placement = isRtlLayout()
    ? (({ left: 'right', right: 'left' } as const)[
        tip.placement as 'left' | 'right'
      ] ?? tip.placement)
    : tip.placement

  const position = (() => {
    if (!size) return undefined
    const centeredLeft = anchor.x + anchor.width / 2 - size.width / 2
    const centeredTop = anchor.y + anchor.height / 2 - size.height / 2
    const raw = {
      right: { left: anchor.x + anchor.width + GAP, top: centeredTop },
      left: { left: anchor.x - GAP - size.width, top: centeredTop },
      top: { left: centeredLeft, top: anchor.y - GAP - size.height },
      bottom: { left: centeredLeft, top: anchor.y + anchor.height + GAP },
    }[placement]
    return {
      left: clamp(raw.left, EDGE, window.width - size.width - EDGE),
      top: clamp(raw.top, EDGE, window.height - size.height - EDGE),
    }
  })()

  return (
    <View
      pointerEvents='none'
      accessibilityElementsHidden
      importantForAccessibility='no-hide-descendants'
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        direction: 'ltr',
      }}
    >
      <TooltipBubble
        label={tip.label}
        position={position}
        onSize={setSize}
        domId={tooltipDomId(tip.id)}
      />
    </View>
  )
}

type Size = { width: number; height: number }

export function TooltipBubble({
  label,
  position,
  onSize,
  maxWidth = 280,
  domId,
}: {
  label: string
  position: { left: number; top: number } | undefined
  onSize: (size: Size) => void
  maxWidth?: number

  domId?: string
}) {
  const theme = useTheme()
  return (
    <View
      role={Platform.OS === 'web' ? 'tooltip' : undefined}
      nativeID={domId}
      onLayout={({ nativeEvent: { layout } }) =>
        onSize({ width: layout.width, height: layout.height })
      }
      style={{
        position: 'absolute',
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        opacity: position ? 1 : 0,
        maxWidth,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: theme.numbers.borderRadiusMd,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.card,
        shadowColor: theme.colors.shadow,
        shadowOpacity: 0.12,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 2 },
        elevation: Platform.select({ android: 4 }),
      }}
    >
      <Text
        numberOfLines={2}
        style={{
          fontSize: theme.fontSize('sm'),
          fontFamily: theme.fonts.semiBold,
        }}
      >
        {label}
      </Text>
    </View>
  )
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max))
