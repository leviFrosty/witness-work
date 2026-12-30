import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: {
    OS: 'ios',
    select: <T,>(spec: { ios?: T; default?: T }) => spec.ios ?? spec.default,
  },
  ScrollView: 'ScrollView',
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  Bold: 'BoldIcon',
  Heading1: 'Heading1Icon',
  Heading2: 'Heading2Icon',
  Italic: 'ItalicIcon',
  KeyboardOff: 'KeyboardOffIcon',
  Link: 'LinkIcon',
  Plus: 'PlusIcon',
  Strikethrough: 'StrikethroughIcon',
  Underline: 'UnderlineIcon',
}))

vi.mock('@/components/ui/DirectionalIcon', () => ({
  BulletListIcon: 'BulletListIcon',
  ChecklistIcon: 'ChecklistIcon',
  IndentIcon: 'IndentIcon',
  NumberedListIcon: 'NumberedListIcon',
  OutdentIcon: 'OutdentIcon',
  RedoIcon: 'RedoIcon',
  UndoIcon: 'UndoIcon',
}))

vi.mock('@/components/ui/webFocus', () => ({
  webFocusVisual: {},
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      text: '#E2E2E2',
      accent: '#1BD15D',
      accentTranslucent: '#1BD15D33',
      border: '#333333',
      card: '#242424',
      backgroundLighter: '#1E1E1E',
    },
    numbers: { borderRadiusMd: 8 },
  }),
}))

vi.mock('@/components/ui/Button', async () => {
  const React = await import('react')
  return {
    default: (props: Record<string, unknown>) =>
      React.createElement('Button', props, props.children as React.ReactNode),
  }
})

vi.mock('@/components/ui/LucideIcon', async () => {
  const React = await import('react')
  return {
    default: (props: Record<string, unknown>) =>
      React.createElement('LucideIcon', props),
  }
})

vi.mock('@/components/ui/PointerTooltip', async () => {
  const React = await import('react')
  return {
    default: (props: { children: React.ReactNode }) =>
      React.createElement(React.Fragment, null, props.children),
  }
})

vi.mock('@/components/ui/PullDownMenu', async () => {
  const React = await import('react')
  return {
    default: (props: Record<string, unknown>) =>
      React.createElement(
        'PullDownMenu',
        props,
        props.children as React.ReactNode
      ),
  }
})

vi.mock('@/lib/files/pickWebImages', () => ({
  canCapturePhotos: () => true,
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

import RichTextToolbar, {
  RichTextHistoryButtons,
} from '@/components/richText/editor/RichTextToolbar'
import {
  EMPTY_FORMAT_STATE,
  type EditorCommand,
  type EditorFormatState,
} from '@/components/richText/editor/editorProtocol'

let renderer: ReactTestRenderer | undefined

const render = (element: React.ReactElement) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  act(() => {
    renderer = create(element)
  })
  return renderer!
}

const findTestIds = (tree: ReactTestRenderer) =>
  tree.root
    .findAll(
      (node) =>
        typeof node.type === 'string' && typeof node.props.testID === 'string'
    )
    .map((node) => node.props.testID as string)

const findByTestId = (tree: ReactTestRenderer, testID: string) =>
  tree.root.find(
    (node) => typeof node.type === 'string' && node.props.testID === testID
  )

describe('RichTextToolbar', () => {
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = undefined
  })

  it('pins the add-photo menu first and hides indent/outdent outside lists', () => {
    const onAddPhoto = vi.fn()
    const tree = render(
      <RichTextToolbar
        format={EMPTY_FORMAT_STATE}
        run={vi.fn()}
        onLink={vi.fn()}
        onAddPhoto={onAddPhoto}
        onDismissKeyboard={vi.fn()}
        keyboardVisible
        showHistory={false}
      />
    )

    const ids = findTestIds(tree)
    expect(ids[0]).toBe('note-editor-photo')
    expect(ids).not.toContain('note-editor-indent')
    expect(ids).not.toContain('note-editor-outdent')
    expect(ids).not.toContain('note-editor-undo')
    expect(ids).not.toContain('note-editor-redo')
    expect(ids.at(-1)).toBe('note-editor-dismiss')

    const menu = findByTestId(tree, 'note-editor-photo')
    const actions = (
      menu.props.actions as { id: string; onPress: () => void }[]
    ).filter(Boolean)
    expect(actions.map((action) => action.id)).toEqual(['camera', 'library'])
    actions[0]!.onPress()
    actions[1]!.onPress()
    expect(onAddPhoto).toHaveBeenNthCalledWith(1, 'camera')
    expect(onAddPhoto).toHaveBeenNthCalledWith(2, 'library')
  })

  it('omits the add-photo button when photos are not allowed', () => {
    const tree = render(
      <RichTextToolbar
        format={EMPTY_FORMAT_STATE}
        run={vi.fn()}
        onLink={vi.fn()}
        onDismissKeyboard={vi.fn()}
        keyboardVisible={false}
        showHistory={false}
      />
    )

    expect(findTestIds(tree)).not.toContain('note-editor-photo')
  })

  it('reveals indent and outdent only while the cursor is inside a list', () => {
    const inList: EditorFormatState = {
      ...EMPTY_FORMAT_STATE,
      list: 'bulletList',
      canIndent: true,
      canOutdent: false,
    }
    const tree = render(
      <RichTextToolbar
        format={inList}
        run={vi.fn()}
        onLink={vi.fn()}
        onDismissKeyboard={vi.fn()}
        keyboardVisible={false}
        showHistory={false}
      />
    )

    const ids = findTestIds(tree)
    expect(ids).toContain('note-editor-outdent')
    expect(ids).toContain('note-editor-indent')
    expect(findByTestId(tree, 'note-editor-outdent').props.disabled).toBe(true)
    expect(findByTestId(tree, 'note-editor-indent').props.disabled).toBe(false)
  })

  it('pins undo and redo at the trailing edge in embedded mode', () => {
    const run = vi.fn<(command: EditorCommand) => void>()
    const tree = render(
      <RichTextToolbar
        format={{ ...EMPTY_FORMAT_STATE, canUndo: true, canRedo: false }}
        run={run}
        onLink={vi.fn()}
        onAddPhoto={vi.fn()}
        onDismissKeyboard={vi.fn()}
        keyboardVisible={false}
        embedded
      />
    )

    const ids = findTestIds(tree)
    expect(ids[0]).toBe('note-editor-photo')
    expect(ids.slice(-2)).toEqual(['note-editor-undo', 'note-editor-redo'])
    findByTestId(tree, 'note-editor-undo').props.onPress()
    expect(run).toHaveBeenCalledWith({ type: 'undo' })
  })

  it('renders header history buttons with disabled state and callbacks', () => {
    const onUndo = vi.fn()
    const onRedo = vi.fn()
    const tree = render(
      <RichTextHistoryButtons
        canUndo={false}
        canRedo
        onUndo={onUndo}
        onRedo={onRedo}
        tooltip='bottom'
      />
    )

    const undo = findByTestId(tree, 'note-editor-undo')
    const redo = findByTestId(tree, 'note-editor-redo')
    expect(undo.props.disabled).toBe(true)
    expect(redo.props.disabled).toBe(false)
    redo.props.onPress()
    expect(onRedo).toHaveBeenCalledOnce()
  })
})
