import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const { i18nManager } = vi.hoisted(() => ({
  i18nManager: { isRTL: false },
}))

vi.mock('react-native', () => ({
  I18nManager: i18nManager,
  Platform: {
    OS: 'web',
    select: <T,>(spec: { web?: T; default?: T }) => spec.web ?? spec.default,
  },
  StyleSheet: {
    flatten: (style: unknown) => {
      const merge = (value: unknown): Record<string, unknown> => {
        if (!value) return {}
        if (Array.isArray(value)) return Object.assign({}, ...value.map(merge))
        return value as Record<string, unknown>
      }
      return merge(style)
    },
  },
  View: 'View',
}))

vi.mock('@/components/ui/Button', () => ({
  default: 'Button',
}))

vi.mock('lucide-react-native', () => ({
  X: 'X',
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/contexts/theme', async () => {
  const { createContext } = await import('react')
  return {
    ThemeContext: createContext({
      colors: { textAlt: '#8B8B8B' },
      fontSize: () => 20,
    }),
  }
})

import IconButton from '@/components/ui/IconButton'

const DummyIcon = (() => null) as unknown as Parameters<
  typeof IconButton
>[0]['icon']

const flatten = (style: unknown): Record<string, unknown> => {
  if (!style) return {}
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten))
  return style as Record<string, unknown>
}

describe('IconButton web touch target frame', () => {
  beforeEach(() => {
    i18nManager.isRTL = false
  })

  it('preserves marginStart and marginEnd on small unframed web IconButtons', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <IconButton
          icon={DummyIcon}
          size={20}
          onPress={() => {}}
          style={{ marginStart: 6, marginEnd: 14, padding: 2 }}
        />
      )
    })

    const button = renderer.root.findByType('Button' as never)
    const innerView = button.findByType('View' as never)
    const outerStyle = flatten(button.props.style)
    const innerStyle = flatten(innerView.props.style)

    expect(outerStyle).toMatchObject({
      width: 44,
      height: 44,
      marginTop: -10,
      marginBottom: -10,
      marginStart: -4,
      marginEnd: 4,
    })
    expect(outerStyle.marginLeft).toBeUndefined()
    expect(outerStyle.marginRight).toBeUndefined()
    expect(innerStyle.marginStart).toBeUndefined()
    expect(innerStyle.marginEnd).toBeUndefined()
    expect(innerStyle.padding).toBe(2)

    act(() => {
      renderer.unmount()
    })
  })

  it('combines marginStart with margin fallback for the opposite logical edge', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <IconButton
          icon={DummyIcon}
          size={24}
          onPress={() => {}}
          style={{ margin: 4, marginStart: 10 }}
        />
      )
    })

    const outerStyle = flatten(
      renderer.root.findByType('Button' as never).props.style
    )
    expect(outerStyle).toMatchObject({
      marginTop: -6,
      marginBottom: -6,
      marginStart: 0,
      marginEnd: -6,
    })

    act(() => {
      renderer.unmount()
    })
  })

  it('keeps physical marginLeft and marginRight when logical margins are absent', () => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <IconButton
          icon={DummyIcon}
          size={24}
          onPress={() => {}}
          style={{ marginLeft: 8, marginRight: 2 }}
        />
      )
    })

    const outerStyle = flatten(
      renderer.root.findByType('Button' as never).props.style
    )
    expect(outerStyle).toMatchObject({
      marginLeft: -2,
      marginRight: -8,
    })
    expect(outerStyle.marginStart).toBeUndefined()
    expect(outerStyle.marginEnd).toBeUndefined()

    act(() => {
      renderer.unmount()
    })
  })

  it('resolves mixed logical and physical margins using I18nManager.isRTL', () => {
    i18nManager.isRTL = true
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <IconButton
          icon={DummyIcon}
          size={24}
          onPress={() => {}}
          style={{ marginStart: 8, marginLeft: 4 }}
        />
      )
    })

    const outerStyle = flatten(
      renderer.root.findByType('Button' as never).props.style
    )
    expect(outerStyle).toMatchObject({
      marginLeft: -6,
      marginRight: -2,
    })

    act(() => {
      renderer.unmount()
    })
  })
})
