import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  View: 'View',
}))

vi.mock('@expo/ui/swift-ui', () => {
  const SwiftContextMenu = Object.assign(
    ({ children }: { children?: React.ReactNode }) =>
      React.createElement('SwiftContextMenu', null, children),
    {
      Items: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('SwiftContextMenuItems', null, children),
      Trigger: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('SwiftContextMenuTrigger', null, children),
      Preview: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('SwiftContextMenuPreview', null, children),
    }
  )
  return {
    ContextMenu: SwiftContextMenu,
    Group: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('SwiftGroup', null, children),
    Host: ({
      children,
      style,
    }: {
      children?: React.ReactNode
      style?: unknown
    }) => React.createElement('SwiftHost', { style }, children),
    RNHostView: ({ children }: { children?: React.ReactNode }) =>
      React.createElement('RNHostView', null, children),
  }
})

vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  onAppear: () => ({}),
  onDisappear: () => ({}),
}))

vi.mock('@/stores/preferences', () => ({
  usePreferences: (selector: (state: { colorScheme: string }) => unknown) =>
    selector({ colorScheme: 'dark' }),
}))

vi.mock('@/lib/direction', () => ({
  isRtlLayout: () => false,
}))

vi.mock('@/components/ui/PointerHover', () => ({
  default: ({
    children,
    onHoverChange,
  }: {
    children: React.ReactElement
    onHoverChange?: (hovered: boolean) => void
  }) => React.createElement('PointerHover', { onHoverChange }, children),
  HoverTint: () => null,
}))

vi.mock('@/components/ui/MenuItems.ios', () => ({
  default: ({ groups }: { groups: unknown[] }) =>
    React.createElement('MenuItems', { groups }),
}))

vi.mock('@/components/ui/reorderable/context', () => ({
  useInReorderableGhost: () => false,
}))

import ContextMenu from '@/components/ui/ContextMenu.ios'

describe('ContextMenu.ios deferred host and lazy arming', () => {
  let renderer: ReactTestRenderer | undefined

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
  })

  it('defers SwiftUI Host mount until queued and keeps menu items and preview lazy until touch', () => {
    act(() => {
      renderer = create(
        <ContextMenu
          deferHost
          actions={[{ id: 'delete', title: 'Delete', onPress: () => {} }]}
          preview={React.createElement('PreviewBody')}
        >
          {React.createElement('TriggerBody')}
        </ContextMenu>
      )
    })

    expect(renderer!.root.findAllByType('SwiftHost' as never)).toHaveLength(0)

    const placeholder = renderer!.root.find(
      (node) =>
        (node.type as string) === 'View' &&
        typeof node.props.onLayout === 'function'
    )
    act(() => {
      placeholder.props.onLayout({
        nativeEvent: { layout: { width: 120, height: 48 } },
      })
    })

    act(() => {
      vi.advanceTimersByTime(100)
    })

    const hosts = renderer!.root.findAllByType('SwiftHost' as never)
    expect(hosts).toHaveLength(1)
    expect(hosts[0].props.style).toEqual({ minHeight: 48, maxHeight: 48 })
    expect(renderer!.root.findAllByType('MenuItems' as never)).toHaveLength(0)
    expect(
      renderer!.root.findAllByType('SwiftContextMenuPreview' as never)
    ).toHaveLength(0)

    const triggerContainer = renderer!.root.find(
      (node) =>
        (node.type as string) === 'View' &&
        typeof node.props.onTouchStart === 'function'
    )
    act(() => {
      triggerContainer.props.onTouchStart()
    })

    expect(renderer!.root.findAllByType('MenuItems' as never)).toHaveLength(1)
    expect(
      renderer!.root.findAllByType('SwiftContextMenuPreview' as never)
    ).toHaveLength(1)
  })

  it('waits to swap in Host while the user is mid-touch on a deferred trigger', () => {
    act(() => {
      renderer = create(
        <ContextMenu
          deferHost
          actions={[{ id: 'edit', title: 'Edit', onPress: () => {} }]}
        >
          {React.createElement('TriggerBody')}
        </ContextMenu>
      )
    })

    const placeholder = renderer!.root.find(
      (node) =>
        (node.type as string) === 'View' &&
        typeof node.props.onTouchStart === 'function'
    )
    act(() => {
      placeholder.props.onTouchStart()
      vi.advanceTimersByTime(200)
    })

    expect(renderer!.root.findAllByType('SwiftHost' as never)).toHaveLength(0)

    act(() => {
      placeholder.props.onTouchEnd()
    })

    expect(renderer!.root.findAllByType('SwiftHost' as never)).toHaveLength(1)
  })
})
