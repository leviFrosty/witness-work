import { type ReactElement } from 'react'
import { createElement } from 'react'

export { default as HoverTint } from '@/components/ui/HoverTint'

export type PointerEffect = 'highlight' | 'lift' | 'none'
export type SimultaneousGesture = unknown

type Props = {
  children: ReactElement

  effect?: PointerEffect
  onHoverChange?: (hovered: boolean) => void

  onFocusVisibleChange?: (focused: boolean) => void

  enabled?: boolean

  gesture?: unknown
}

const OWN_TINT =
  ':not(:has(>[data-ww-hover-tint])):not(:has(:hover>[data-ww-hover-tint]))'

const css = `
@media (hover:hover) and (pointer:fine){
div[data-ww-pointer]>*{transition:box-shadow .12s ease-out}
div[data-ww-pointer=highlight]>:hover${OWN_TINT}{box-shadow:0 0 0 6px rgba(128,128,128,.2)}
div[data-ww-pointer=lift]>:hover${OWN_TINT}{box-shadow:0 2px 6px rgba(0,0,0,.22)}
}
`

export default function PointerHover({
  children,
  effect,
  onHoverChange,
  onFocusVisibleChange,
  enabled = true,
}: Props) {
  const drawn = effect === 'highlight' || effect === 'lift' ? effect : undefined
  if (!(onHoverChange || onFocusVisibleChange || drawn) || !enabled)
    return children
  const crossing =
    (hovered: boolean) =>
    (event: {
      pointerType: string
      currentTarget: Node
      relatedTarget: EventTarget | null
    }) => {
      if (event.pointerType === 'touch') return

      if (event.currentTarget.contains(event.relatedTarget as Node | null))
        return
      onHoverChange?.(hovered)
    }
  const focusing = (focused: boolean) => (event: { target: EventTarget }) => {
    const target = event.target as Element
    if (!focused || target.matches?.(':focus-visible'))
      onFocusVisibleChange?.(focused)
  }
  return createElement(
    'div',
    {
      'data-ww-pointer': drawn,
      style: { display: 'contents' },
      onPointerOver: crossing(true),
      onPointerOut: crossing(false),
      onFocus: onFocusVisibleChange ? focusing(true) : undefined,
      onBlur: onFocusVisibleChange ? focusing(false) : undefined,
    },
    drawn && (
      <style href='ww-pointer-hover' precedence='ww'>
        {css}
      </style>
    ),
    children
  )
}
