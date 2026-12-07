import { useCallback, useEffect, useRef } from 'react'

export function useSheetInitialFocus(open: boolean) {
  const contentRef = useRef<HTMLDivElement>(null)
  const setContentRef = useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node
      if (node && open) node.setAttribute('autofocus', '')
    },
    [open]
  )

  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    if (!open) {
      content.removeAttribute('autofocus')
      return
    }
    const wanted = content.querySelector<HTMLElement>('[data-initial-focus]')
    if (wanted && document.activeElement !== wanted)
      wanted.focus({ preventScroll: true })
  }, [open])

  return [contentRef, setContentRef] as const
}
