import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', () => ({
  StyleSheet: { absoluteFill: { position: 'absolute' } },
  View: 'View',
}))

vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Defs: 'Defs',
  Path: 'Path',
  Pattern: 'Pattern',
  Rect: 'Rect',
}))

import StripedFill from '@/components/ui/StripedFill'

describe('StripedFill', () => {
  it('assigns unique, URL-safe SVG pattern IDs to concurrent instances', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <>
          <StripedFill color='#1BD15D' size={7} strokeWidth={2} />
          <StripedFill color='#8B8B8B' size={4} strokeWidth={1.5} />
        </>
      )
    })

    const views = renderer.root.findAllByType('View' as never)
    expect(views).toHaveLength(2)

    act(() => {
      views[0]!.props.onLayout({
        nativeEvent: { layout: { width: 100, height: 12 } },
      })
      views[1]!.props.onLayout({
        nativeEvent: { layout: { width: 12, height: 12 } },
      })
    })

    const patterns = renderer.root.findAllByType('Pattern' as never)
    const rects = renderer.root.findAllByType('Rect' as never)
    expect(patterns).toHaveLength(2)
    expect(rects).toHaveLength(2)

    const idA = patterns[0]!.props.id as string
    const idB = patterns[1]!.props.id as string

    expect(idA).toMatch(/^[a-zA-Z0-9]+$/)
    expect(idB).toMatch(/^[a-zA-Z0-9]+$/)
    expect(idA).not.toBe(idB)

    expect(rects[0]!.props.fill).toBe(`url(#${idA})`)
    expect(rects[1]!.props.fill).toBe(`url(#${idB})`)

    act(() => {
      renderer.unmount()
    })
  })
})
