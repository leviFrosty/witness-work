import { createPortal } from 'react-dom'
import useTheme from '@/contexts/theme'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import { focusRingColor } from '@/components/ui/web/focusRing'

const OWN_FOCUS =
  ':not([data-menu-item]):not([role=menu]):not([role=dialog]):not(dialog):not([data-ww-focus-guard]):not([data-ww-focus=none]):not([data-ww-focus=proxy])'

const TEXT_FIELD =
  ':is(input:not([role=switch]):not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable=true])'

const FIELD = ':is([data-ww-focus=field],[data-ww-focus-phone])'

const CONTAINER = `:is(${FIELD},[data-ww-focus=row],[data-ww-focus=inset])`

const HOLDS_FOCUSED_FIELD = `:has(${TEXT_FIELD}:focus-visible):not(:has(${CONTAINER} ${TEXT_FIELD}:focus-visible))`

const RING =
  'outline:3px solid var(--ww-ring)!important;outline-offset:0!important'
const INSET_RING =
  'outline:2px solid var(--ww-ring)!important;outline-offset:-2px!important'
const NO_RING = 'outline:none!important;box-shadow:none!important'

const webFocusCss = (ring: string) =>
  [
    `:root{--ww-ring:${ring};--ww-section-radius:${inputLayout.sectionRadius}px}`,
    `:focus-visible:where(${OWN_FOCUS}){${RING}}`,
    `input[role=switch]{border-radius:9999px}`,
    `[contenteditable=true]:focus-visible{outline:none!important}`,
    `:where(${CONTAINER}) :where(${TEXT_FIELD}):focus-visible{outline:none!important}`,
    `${FIELD}${HOLDS_FOCUSED_FIELD}{${RING}}`,
    `:is([data-ww-focus=inset],[data-ww-focus=row]):is(:focus-visible,${HOLDS_FOCUSED_FIELD}){${INSET_RING}}`,
    `[data-ww-focus-section] [data-ww-focus=row]{border-radius:0}`,
    `[data-ww-focus-section]>:first-child [data-ww-focus=row],[data-ww-focus-section]>[data-ww-focus=row]:first-child{border-top-left-radius:var(--ww-section-radius);border-top-right-radius:var(--ww-section-radius)}`,
    `[data-ww-focus-section]>:last-child [data-ww-focus=row]:not([data-ww-focus-not-bottom]),[data-ww-focus-section]>[data-ww-focus=row]:last-child:not([data-ww-focus-not-bottom]){border-bottom-left-radius:var(--ww-section-radius);border-bottom-right-radius:var(--ww-section-radius)}`,
    `[data-ww-focus-row-split] [data-ww-focus=row]{border-top-left-radius:0!important;border-bottom-left-radius:0!important}`,
    `[data-ww-focus-header] :focus-visible:where(${OWN_FOCUS}){${INSET_RING}}`,
    `[data-ww-focus-phone] :is([tabindex="0"],button):focus-visible{${INSET_RING}}`,
    `[data-ww-focus=proxy]:focus-visible{${NO_RING}}`,
    `[data-ww-focus=proxy]:focus-visible [data-ww-focus-visual]{${RING}}`,
    `[data-ww-focus-guard]:focus,[data-ww-focus-guard]:focus-visible,[data-stack-layer]>[tabindex="-1"]:focus,[data-stack-layer]>[tabindex="-1"]:focus-visible,[data-ww-focus=none]:focus-visible{${NO_RING}}`,
  ].join('')

export default function WebFocusStyles() {
  const theme = useTheme()
  const css = webFocusCss(focusRingColor(theme.colors))
  return createPortal(<style data-ww-focus=''>{css}</style>, document.head)
}
