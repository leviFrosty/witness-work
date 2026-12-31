import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', () => ({
  StyleSheet: {
    absoluteFill: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
    },
  },
  Text: 'Text',
  View: 'View',
}))

import { Text, View } from 'react-native'
import { Portal, PortalProvider } from '@/components/ui/Portal'

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (!style) return {}
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle))
  return style as Record<string, unknown>
}

describe('Portal', () => {
  it('mounts portal content at the host with box-none absoluteFill styling', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <PortalProvider>
          <View testID='app-content'>
            <Portal zIndex={50_000}>
              <Text testID='portal-text'>Hello</Text>
            </Portal>
          </View>
        </PortalProvider>
      )
    })

    const appView = renderer.root.findByProps({ testID: 'app-content' })
    expect(appView.findAllByProps({ testID: 'portal-text' })).toHaveLength(0)

    const portalText = renderer.root.findByProps({ testID: 'portal-text' })
    expect(portalText.props.children).toBe('Hello')

    const wrapper = portalText.parent
    expect(wrapper?.props.pointerEvents).toBe('box-none')
    expect(flattenStyle(wrapper?.props.style)).toMatchObject({
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      maxWidth: '100%',
      zIndex: 50_000,
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('updates portal content and zIndex without duplicating entries', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <PortalProvider>
          <Portal zIndex={10}>
            <Text testID='dynamic'>First</Text>
          </Portal>
        </PortalProvider>
      )
    })

    expect(
      renderer.root.findByProps({ testID: 'dynamic' }).props.children
    ).toBe('First')
    expect(
      flattenStyle(
        renderer.root.findByProps({ testID: 'dynamic' }).parent?.props.style
      ).zIndex
    ).toBe(10)

    act(() => {
      renderer.update(
        <PortalProvider>
          <Portal zIndex={90_000}>
            <Text testID='dynamic'>Second</Text>
          </Portal>
        </PortalProvider>
      )
    })

    const nodes = renderer.root.findAllByProps({ testID: 'dynamic' })
    expect(nodes).toHaveLength(1)
    expect(nodes[0].props.children).toBe('Second')
    expect(flattenStyle(nodes[0].parent?.props.style).zIndex).toBe(90_000)

    act(() => {
      renderer.unmount()
    })
  })

  it('manages multiple portals and cleans up only unmounted ones', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <PortalProvider>
          <Portal zIndex={50_000}>
            <Text testID='sheet'>Sheet</Text>
          </Portal>
          <Portal zIndex={90_000}>
            <Text testID='popover'>Popover</Text>
          </Portal>
        </PortalProvider>
      )
    })

    expect(renderer.root.findAllByProps({ testID: 'sheet' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ testID: 'popover' })).toHaveLength(1)
    expect(
      flattenStyle(
        renderer.root.findByProps({ testID: 'sheet' }).parent?.props.style
      ).zIndex
    ).toBe(50_000)
    expect(
      flattenStyle(
        renderer.root.findByProps({ testID: 'popover' }).parent?.props.style
      ).zIndex
    ).toBe(90_000)

    act(() => {
      renderer.update(
        <PortalProvider>
          <Portal zIndex={50_000}>
            <Text testID='sheet'>Sheet</Text>
          </Portal>
        </PortalProvider>
      )
    })

    expect(renderer.root.findAllByProps({ testID: 'sheet' })).toHaveLength(1)
    expect(renderer.root.findAllByProps({ testID: 'popover' })).toHaveLength(0)

    act(() => {
      renderer.update(<PortalProvider>{null}</PortalProvider>)
    })

    expect(renderer.root.findAllByProps({ testID: 'sheet' })).toHaveLength(0)

    act(() => {
      renderer.unmount()
    })
  })

  it('does not re-render unrelated provider children when portals update', () => {
    let siblingRenders = 0
    const Sibling = () => {
      siblingRenders += 1
      return <View testID='sibling' />
    }

    let updateLabel!: (next: string) => void
    const PortalOwner = () => {
      const [label, setLabel] = useState('A')
      updateLabel = setLabel
      return (
        <Portal zIndex={1}>
          <Text testID='p'>{label}</Text>
        </Portal>
      )
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <PortalProvider>
          <Sibling />
          <PortalOwner />
        </PortalProvider>
      )
    })

    const initialRenders = siblingRenders

    act(() => {
      updateLabel('B')
    })

    expect(siblingRenders).toBe(initialRenders)
    expect(renderer.root.findByProps({ testID: 'p' }).props.children).toBe('B')

    act(() => {
      renderer.unmount()
    })
  })

  it('renders null safely outside a PortalProvider', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <Portal zIndex={1}>
          <Text testID='orphan'>Orphan</Text>
        </Portal>
      )
    })

    expect(renderer.toJSON()).toBeNull()

    act(() => {
      renderer.unmount()
    })
  })
})
