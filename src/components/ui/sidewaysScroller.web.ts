export const sidewaysScroller = (node: Element | null, within: Element) => {
  for (let el = node; el && within.contains(el); el = el.parentElement) {
    const { overflowX } = getComputedStyle(el)
    if (
      (overflowX === 'auto' || overflowX === 'scroll') &&
      el.scrollWidth > el.clientWidth
    )
      return el as HTMLElement
  }
  return null
}
