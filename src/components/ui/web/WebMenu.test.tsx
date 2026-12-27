import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      border: '#333333',
      error: '#FF453A',
      text: '#FFFFFF',
      textAlt: '#8B8B8B',
    },
    fonts: { regular: 'Inter_400Regular' },
    fontSize: () => 15,
    numbers: { borderRadiusSm: 6 },
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/direction', () => ({
  isRtlLayout: () => false,
}))

vi.mock('@/components/ui/touchTarget', () => ({
  MIN_TOUCH_TARGET: 44,
}))

vi.mock('@/components/ui/LucideIcon', () => ({
  default: 'LucideIcon',
}))

vi.mock('@/components/ui/web/webMenuIcons', () => ({
  default: {},
}))

import WebMenu from '@/components/ui/web/WebMenu'
import type {
  ContextMenuAction,
  ContextMenuItem,
} from '@/components/ui/ContextMenu.types'

type FakeButton = {
  disabled: boolean
  dataset: { testid?: string }
  textContent: string
  focus: () => void
  onFocus?: () => void
}

function createFakeDom(doc: { activeElement: FakeButton | null }) {
  const buttons = new Map<string, FakeButton>()
  let getRenderer: () => ReactTestRenderer | undefined = () => undefined

  const syncButtons = () => {
    const renderer = getRenderer()
    if (!renderer) return []
    const rendered = renderer.root.findAllByType('button')
    return rendered.map((instance) => {
      const testid = instance.props['data-testid'] as string
      const existing = buttons.get(testid)
      const disabled = Boolean(instance.props.disabled)
      const spans = instance.findAllByType('span')
      const label = spans
        .map((s) =>
          typeof s.props.children === 'string' ? s.props.children : ''
        )
        .join('')
      const btn: FakeButton = existing ?? {
        disabled,
        dataset: { testid },
        textContent: label,
        focus: () => {
          if (btn.disabled) return
          doc.activeElement = btn
          btn.onFocus?.()
        },
      }
      btn.disabled = disabled
      btn.textContent = label
      btn.onFocus = instance.props.onFocus
      buttons.set(testid, btn)
      return btn
    })
  }

  const list = {
    querySelectorAll: (selector: string) => {
      if (selector === '[data-menu-item]') return syncButtons()
      return []
    },
  }

  return {
    list,
    attach: (renderer: ReactTestRenderer) => {
      getRenderer = () => renderer
    },
    syncButtons,
  }
}

const action = (
  id: string,
  title: string,
  extra: Partial<{ disabled: boolean; checked: boolean }> = {}
): ContextMenuAction => ({
  id,
  title,
  onPress: vi.fn(),
  ...extra,
})

describe('WebMenu', () => {
  let doc: { activeElement: FakeButton | null }

  beforeEach(() => {
    doc = { activeElement: null }
    vi.stubGlobal('document', doc)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const renderMenu = (groups: ContextMenuItem[][]) => {
    const dom = createFakeDom(doc)
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<WebMenu groups={groups} onSelect={vi.fn()} />, {
        createNodeMock: (el) => (el.type === 'div' ? dom.list : null),
      })
    })
    dom.attach(renderer)
    dom.syncButtons()
    return { renderer, dom }
  }

  const pressKey = (renderer: ReactTestRenderer, key: string) => {
    const rootDiv = renderer.root.findAllByType('div')[0]!
    const preventDefault = vi.fn()
    act(() => {
      rootDiv.props.onKeyDown({
        key,
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        preventDefault,
      })
    })
    return { preventDefault }
  }

  it('skips disabled items during ArrowDown, ArrowUp, Home, and End navigation', () => {
    const { renderer, dom } = renderMenu([
      [
        action('help_center', 'Help Center'),
        action('check_update', 'Check for Updates', { disabled: true }),
        action('sign_out', 'Sign Out'),
      ],
    ])

    const [help, check, signOut] = dom.syncButtons()
    act(() => {
      help!.focus()
    })
    expect(doc.activeElement).toBe(help)

    pressKey(renderer, 'ArrowDown')
    expect(doc.activeElement).toBe(signOut)

    const renderedAfterDown = renderer.root.findAllByType('button')
    expect(renderedAfterDown[1]!.props.tabIndex).toBe(-1)
    expect(renderedAfterDown[2]!.props.tabIndex).toBe(0)

    pressKey(renderer, 'ArrowDown')
    expect(doc.activeElement).toBe(help)

    pressKey(renderer, 'ArrowUp')
    expect(doc.activeElement).toBe(signOut)

    pressKey(renderer, 'ArrowUp')
    expect(doc.activeElement).toBe(help)

    pressKey(renderer, 'End')
    expect(doc.activeElement).toBe(signOut)

    pressKey(renderer, 'Home')
    expect(doc.activeElement).toBe(help)

    expect(check!.disabled).toBe(true)

    act(() => {
      renderer.unmount()
    })
  })

  it('skips disabled items at menu boundaries and during typeahead', () => {
    const { renderer, dom } = renderMenu([
      [
        action('disabled_first', 'Alpha', { disabled: true }),
        action('beta', 'Beta'),
        action('disabled_c', 'Check Updates', { disabled: true }),
        action('contact', 'Contact Support'),
        action('disabled_last', 'Omega', { disabled: true }),
      ],
    ])

    const renderedButtons = renderer.root.findAllByType('button')
    expect(renderedButtons[0]!.props['data-initial-focus']).toBeUndefined()
    expect(renderedButtons[0]!.props.tabIndex).toBe(-1)
    expect(renderedButtons[1]!.props['data-initial-focus']).toBe('')
    expect(renderedButtons[1]!.props.tabIndex).toBe(0)

    const [, beta, , contact] = dom.syncButtons()
    act(() => {
      beta!.focus()
    })

    const { preventDefault: matched } = pressKey(renderer, 'c')
    expect(matched).toHaveBeenCalled()
    expect(doc.activeElement).toBe(contact)

    const { preventDefault: disabledOnly } = pressKey(renderer, 'a')
    expect(disabledOnly).not.toHaveBeenCalled()
    expect(doc.activeElement).toBe(contact)

    pressKey(renderer, 'Home')
    expect(doc.activeElement).toBe(beta)

    pressKey(renderer, 'End')
    expect(doc.activeElement).toBe(contact)

    act(() => {
      renderer.unmount()
    })
  })

  it('skips disabled first items when opening a submenu and falls back to back if all actions are disabled', () => {
    const { renderer, dom } = renderMenu([
      [
        {
          id: 'more',
          title: 'More',
          actions: [
            action('sub_disabled', 'Disabled Sub', { disabled: true }),
            action('sub_enabled', 'Enabled Sub'),
          ],
        },
        {
          id: 'empty_sub',
          title: 'All Disabled',
          actions: [
            action('only_disabled', 'Only Disabled', { disabled: true }),
          ],
        },
      ],
    ])

    const moreButton = renderer.root.findAllByType('button')[0]!
    act(() => {
      moreButton.props.onClick({ stopPropagation: vi.fn(), detail: 1 })
    })

    const [, , subEnabled] = dom.syncButtons()
    expect(doc.activeElement).toBe(subEnabled)
    const submenuButtons = renderer.root.findAllByType('button')
    expect(submenuButtons[1]!.props['data-initial-focus']).toBeUndefined()
    expect(submenuButtons[2]!.props['data-initial-focus']).toBe('')

    pressKey(renderer, 'ArrowLeft')
    const [moreBtn] = dom.syncButtons()
    expect(doc.activeElement).toBe(moreBtn)

    const allDisabledButton = renderer.root.findAllByType('button')[1]!
    act(() => {
      allDisabledButton.props.onClick({ stopPropagation: vi.fn(), detail: 1 })
    })
    const [backBtn] = dom.syncButtons()
    expect(doc.activeElement).toBe(backBtn)
    const fallbackButtons = renderer.root.findAllByType('button')
    expect(fallbackButtons[0]!.props['data-initial-focus']).toBe('')
    expect(backBtn?.dataset.testid).toBe('menu-item-back')

    act(() => {
      renderer.unmount()
    })
  })

  it('updates active row correctly on pointer move after a disabled item', () => {
    const { renderer, dom } = renderMenu([
      [
        action('first', 'First'),
        action('disabled', 'Disabled', { disabled: true }),
        action('third', 'Third'),
      ],
    ])

    const [, , third] = dom.syncButtons()
    const thirdInstance = renderer.root.findAllByType('button')[2]!

    act(() => {
      thirdInstance.props.onPointerMove({
        pointerType: 'mouse',
        currentTarget: third,
      })
    })

    expect(doc.activeElement).toBe(third)
    const updatedButtons = renderer.root.findAllByType('button')
    expect(updatedButtons[2]!.props.tabIndex).toBe(0)
    expect(updatedButtons[2]!.props.style.background).toContain('color-mix')

    act(() => {
      renderer.unmount()
    })
  })
})
