import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { border: '#444444' },
  }),
}))

import Divider from '@/components/ui/Divider'

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (!style) return {}
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenStyle))
  }
  return style as Record<string, unknown>
}

describe('Divider', () => {
  it('renders a 1px horizontal divider by default', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<Divider />)
    })

    const style = flattenStyle(
      renderer.root.findByType('View' as never).props.style
    )
    expect(style).toMatchObject({
      width: '100%',
      height: 1,
      borderColor: '#444444',
      borderTopWidth: 1,
      borderStartWidth: undefined,
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('respects numeric borderWidth on horizontal dividers', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<Divider borderWidth={3} />)
    })

    const style = flattenStyle(
      renderer.root.findByType('View' as never).props.style
    )
    expect(style).toMatchObject({
      width: '100%',
      height: 3,
      borderTopWidth: 3,
      borderStartWidth: undefined,
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('keeps horizontal borderTopWidth visible when borderStyle is passed without borderWidth', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<Divider borderStyle='dashed' />)
    })

    const style = flattenStyle(
      renderer.root.findByType('View' as never).props.style
    )
    expect(style).toMatchObject({
      width: '100%',
      height: 1,
      borderTopWidth: 1,
      borderStartWidth: undefined,
      borderStyle: 'dashed',
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('renders vertical dividers with borderStartWidth and no borderTopWidth', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <Divider vertical borderWidth={2} borderStyle='dotted' />
      )
    })

    const style = flattenStyle(
      renderer.root.findByType('View' as never).props.style
    )
    expect(style).toMatchObject({
      width: 2,
      height: '100%',
      borderTopWidth: undefined,
      borderStartWidth: 2,
      borderStyle: 'dotted',
    })

    act(() => {
      renderer.unmount()
    })
  })
})
