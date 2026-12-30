import Module from 'node:module'
import React from 'react'
import {
  act,
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
} from 'react-test-renderer'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const BODY_TEXT =
  'Line one of the founder note. Line two continues here. Line three keeps going. Line four fills the side. Line five ends beside the portrait. Line six wraps below the portrait.'

const platformMock = vi.hoisted(() => ({
  OS: 'ios' as 'ios' | 'android' | 'web',
}))

vi.mock('react-native', () => ({
  Platform: platformMock,
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  Heart: 'Heart',
}))

vi.mock('expo-image', () => ({
  Image: 'ExpoImage',
}))

vi.mock('react-native-keyboard-aware-scroll-view', () => ({
  KeyboardAwareScrollView: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('KeyboardAwareScrollView', null, children),
}))

vi.mock('@/components/ui/LucideIcon', () => ({
  default: 'LucideIcon',
}))

vi.mock('@/features/onboarding/components/OnboardingNav', () => ({
  default: 'OnboardingNav',
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))

vi.mock('@/components/ui/layout/Wrapper', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Wrapper', null, children),
}))

vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ActionButton', props),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      card: '#1a1a1a',
      shadow: '#000000',
      supporter: '#ff6b6b',
      supporterText: '#ff8a8a',
      supporterTranslucent: '#ff6b6b33',
      text: '#ffffff',
      textAlt: '#aaaaaa',
    },
    fonts: {
      semiBold: 'Inter-SemiBold',
    },
    numbers: {
      borderRadiusLg: 20,
      shadowOpacity: 0.1,
    },
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: {
    t: (key: string) => (key === 'founderNoteBody' ? BODY_TEXT : key),
  },
}))

vi.mock('@/lib/tracking', () => ({
  tracking: (value: number) => value,
}))

import FounderNote from '@/features/onboarding/components/steps/FounderNote'

type ModuleWithLoad = typeof Module & {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown
}

const isHiddenMeasureText = (node: ReactTestInstance) =>
  typeof node.props.onTextLayout === 'function'

const visibleTextStrings = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAllByType('Text' as never)
    .filter(
      (node) => !isHiddenMeasureText(node) && node.props.style?.opacity !== 0
    )
    .map((node) => String(node.props.children ?? ''))

describe('FounderNote', () => {
  let renderer: ReactTestRenderer | null = null
  const moduleInternals = Module as ModuleWithLoad
  const originalLoad = moduleInternals._load

  beforeAll(() => {
    moduleInternals._load = (request, parent, isMain) => {
      if (
        request.startsWith('@/assets/') &&
        (request.endsWith('.png') || request.endsWith('.webp'))
      ) {
        return request
      }
      return originalLoad(request, parent, isMain)
    }
  })

  afterAll(() => {
    moduleInternals._load = originalLoad
  })

  beforeEach(() => {
    platformMock.OS = 'ios'
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('renders the full founder note body on web without mounting a hidden measuring Text', () => {
    platformMock.OS = 'web'

    act(() => {
      renderer = create(
        <FounderNote goBack={() => undefined} goNext={() => undefined} />
      )
    })

    const measureNodes = renderer!.root
      .findAllByType('Text' as never)
      .filter(isHiddenMeasureText)
    expect(measureNodes).toHaveLength(0)

    const visibleTexts = visibleTextStrings(renderer!)
    expect(visibleTexts).toContain(BODY_TEXT)
  })

  it('keeps the full founder note body visible on native if onTextLayout never fires', () => {
    platformMock.OS = 'ios'

    act(() => {
      renderer = create(
        <FounderNote goBack={() => undefined} goNext={() => undefined} />
      )
    })

    expect(visibleTextStrings(renderer!)).toContain(BODY_TEXT)

    const wrapView = renderer!.root
      .findAllByType('View' as never)
      .find((node) => typeof node.props.onLayout === 'function')
    expect(wrapView).toBeDefined()

    act(() => {
      wrapView!.props.onLayout({ nativeEvent: { layout: { width: 320 } } })
    })

    const measureNodes = renderer!.root
      .findAllByType('Text' as never)
      .filter(isHiddenMeasureText)
    expect(measureNodes).toHaveLength(1)
    expect(measureNodes[0].props.accessible).toBe(false)
    expect(measureNodes[0].props.accessibilityElementsHidden).toBe(true)
    expect(measureNodes[0].props.pointerEvents).toBe('none')
    expect(visibleTextStrings(renderer!)).toContain(BODY_TEXT)
  })

  it('splits the body beside and below the portrait once onTextLayout fires on native', () => {
    platformMock.OS = 'ios'

    act(() => {
      renderer = create(
        <FounderNote goBack={() => undefined} goNext={() => undefined} />
      )
    })

    const wrapView = renderer!.root
      .findAllByType('View' as never)
      .find((node) => typeof node.props.onLayout === 'function')

    act(() => {
      wrapView!.props.onLayout({ nativeEvent: { layout: { width: 320 } } })
    })

    const measureNode = renderer!.root
      .findAllByType('Text' as never)
      .find(isHiddenMeasureText)
    expect(measureNode).toBeDefined()

    const lineTexts = [
      'Line one of the founder note. ',
      'Line two continues here. ',
      'Line three keeps going. ',
      'Line four fills the side. ',
      'Line five ends beside the portrait. ',
      'Line six wraps below the portrait.',
    ]
    const expectedBeside = lineTexts.slice(0, 5).join('')
    const expectedBelow = lineTexts[5]

    act(() => {
      measureNode!.props.onTextLayout({
        nativeEvent: { lines: lineTexts.map((text) => ({ text })) },
      })
    })

    const remainingMeasureNodes = renderer!.root
      .findAllByType('Text' as never)
      .filter(isHiddenMeasureText)
    expect(remainingMeasureNodes).toHaveLength(0)

    const visibleTexts = visibleTextStrings(renderer!)
    expect(visibleTexts).toContain(expectedBeside)
    expect(visibleTexts).toContain(expectedBelow)
  })

  it('ignores zero-width initial layout events and skips measuring when too narrow', () => {
    platformMock.OS = 'ios'

    act(() => {
      renderer = create(
        <FounderNote goBack={() => undefined} goNext={() => undefined} />
      )
    })

    const wrapView = renderer!.root
      .findAllByType('View' as never)
      .find((node) => typeof node.props.onLayout === 'function')

    act(() => {
      wrapView!.props.onLayout({ nativeEvent: { layout: { width: 0 } } })
    })

    expect(
      renderer!.root.findAllByType('Text' as never).filter(isHiddenMeasureText)
    ).toHaveLength(0)

    act(() => {
      wrapView!.props.onLayout({ nativeEvent: { layout: { width: 100 } } })
    })

    expect(
      renderer!.root.findAllByType('Text' as never).filter(isHiddenMeasureText)
    ).toHaveLength(0)
    expect(visibleTextStrings(renderer!)).toContain(BODY_TEXT)
  })
})
