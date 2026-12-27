import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))

vi.mock('@expo/ui', () => ({
  Host: 'Host',
}))

vi.mock('@expo/ui/jetpack-compose', () => {
  const el =
    (tag: string) =>
    ({
      children,
      ...props
    }: {
      children?: ReactNode
      [key: string]: unknown
    }) =>
      createElement(tag, props, children)
  const slot =
    (tag: string) =>
    ({ children }: { children?: ReactNode }) =>
      createElement(tag, null, children)

  const DropdownMenu = Object.assign(el('dropdown-menu'), {
    Trigger: slot('dropdown-trigger'),
    Items: slot('dropdown-items'),
  })

  const DropdownMenuItem = Object.assign(el('dropdown-item'), {
    Text: slot('dropdown-item-text'),
    LeadingIcon: slot('dropdown-item-leading'),
    TrailingIcon: slot('dropdown-item-trailing'),
  })

  const ListItem = Object.assign(el('list-item'), {
    HeadlineContent: slot('list-item-headline'),
    SupportingContent: slot('list-item-supporting'),
    LeadingContent: slot('list-item-leading'),
    TrailingContent: slot('list-item-trailing'),
  })

  const TextField = Object.assign(el('text-field'), {
    Placeholder: slot('text-field-placeholder'),
  })

  return {
    Column: 'Column',
    DropdownMenu,
    DropdownMenuItem,
    HorizontalDivider: 'HorizontalDivider',
    Icon: 'Icon',
    IconButton: 'ComposeIconButton',
    Image: 'ComposeImage',
    LazyColumn: 'LazyColumn',
    ListItem,
    RNHostView: 'RNHostView',
    Row: 'Row',
    Spacer: 'Spacer',
    Text: 'ComposeText',
    TextButton: 'TextButton',
    TextField,
    useNativeState: (initial: string) => ({
      value: initial,
      set: vi.fn(),
    }),
  }
})

vi.mock('@expo/ui/jetpack-compose/modifiers', () => ({
  alpha: (value: number) => ({ alpha: value }),
  clip: (shape: unknown) => ({ clip: shape }),
  clickable: (onClick: () => void) => ({ clickable: onClick }),
  combinedClickable: (config: unknown) => ({ combinedClickable: config }),
  fillMaxWidth: () => ({ fillMaxWidth: true }),
  padding: (...args: number[]) => ({ padding: args }),
  selectable: (...args: unknown[]) => ({ selectable: args }),
  selectableGroup: () => ({ selectableGroup: true }),
  Shapes: { RoundedCorner: (radii: unknown) => ({ RoundedCorner: radii }) },
  size: (width: number, height: number) => ({ size: [width, height] }),
  testID: (id: string) => ({ testID: id }),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#1BD15D',
      accentTranslucent: '#1BD15D33',
      background: '#121212',
      backgroundLighter: '#1E1E1E',
      border: '#333333',
      card: '#222222',
      error: '#FF453A',
      text: '#FFFFFF',
      textAlt: '#8B8B8B',
    },
    fonts: {
      regular: 'Inter_400Regular',
      medium: 'Inter_500Medium',
      semiBold: 'Inter_600SemiBold',
    },
    fontSize: () => 16,
  }),
}))

vi.mock('@/stores/preferences', () => ({
  usePreferences: (
    selector: (s: { fontSizeOffset: number; colorScheme: string }) => unknown
  ) => selector({ fontSizeOffset: 0, colorScheme: 'dark' }),
}))

vi.mock('@/lib/haptics', () => ({
  default: {
    light: vi.fn(),
    androidLongPress: vi.fn(() => Promise.resolve()),
  },
}))

vi.mock('@/hooks/useLinkMenuActions', () => ({
  default: () => [],
}))

vi.mock('@/components/ui/InfoPopover', () => ({
  default: 'InfoPopover',
}))

vi.mock('@/components/ui/LucideIcon', () => ({
  default: 'LucideIcon',
}))

vi.mock('@/components/ui/Switch', () => ({
  default: 'Switch',
}))

vi.mock('@/components/ui/androidMenuIcons', () => ({
  default: {},
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

import { GroupedListRow } from '@/components/ui/GroupedList.android'

describe('GroupedList.android RowMenu', () => {
  it('renders submenus and blocks disabled actions', () => {
    const onEnabled = vi.fn()
    const onDisabled = vi.fn()
    const onSubAction = vi.fn()

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <GroupedListRow
          label='Custom Field'
          menuActions={[
            { id: 'rename', title: 'Rename', onPress: onEnabled },
            {
              id: 'locked',
              title: 'Delete',
              disabled: true,
              destructive: true,
              onPress: onDisabled,
            },
            {
              id: 'more',
              title: 'More',
              actions: [
                { id: 'archive', title: 'Archive', onPress: onSubAction },
              ],
            },
          ]}
        />
      )
    })

    const triggerButton = renderer.root.findByType('ComposeIconButton' as never)
    act(() => {
      triggerButton.props.onClick()
    })

    const items = () => renderer.root.findAllByType('dropdown-item' as never)
    const itemTitle = (node: ReturnType<typeof items>[number]) =>
      node.findByType('ComposeText' as never).props.children

    expect(items().map(itemTitle)).toEqual(['Rename', 'Delete', 'More  ›'])

    const deleteItem = items()[1]
    expect(deleteItem.props.enabled).toBe(false)
    act(() => {
      deleteItem.props.onClick()
    })
    expect(onDisabled).not.toHaveBeenCalled()

    const submenuItem = items()[2]
    act(() => {
      submenuItem.props.onClick()
    })
    expect(items().map(itemTitle)).toEqual(['‹  More', 'Archive'])

    act(() => {
      items()[1].props.onClick()
    })
    expect(onSubAction).toHaveBeenCalledTimes(1)

    act(() => {
      triggerButton.props.onClick()
    })
    expect(items().map(itemTitle)).toEqual(['Rename', 'Delete', 'More  ›'])

    act(() => {
      items()[0].props.onClick()
    })
    expect(onEnabled).toHaveBeenCalledTimes(1)

    act(() => {
      renderer.unmount()
    })
  })
})
