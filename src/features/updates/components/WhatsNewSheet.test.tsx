import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const expoConfigState = vi.hoisted(() => ({
  expoConfig: undefined as { version?: string } | undefined,
}))

vi.mock('expo-constants', () => ({
  default: {
    get expoConfig() {
      return expoConfigState.expoConfig
    },
  },
}))
vi.mock('react-native', () => ({
  View: 'View',
}))
vi.mock('tamagui', () => ({
  XStack: 'XStack',
}))
vi.mock('lucide-react-native', () => ({
  Gift: 'Gift',
  X: 'X',
}))
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}))
vi.mock('@/components/ui/LucideIcon', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LucideIcon', props),
}))
vi.mock('@/components/ui/Sheet', () => {
  const Sheet = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Sheet', null, children)
  Sheet.ScrollView = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('SheetScrollView', null, children)
  return { default: Sheet }
})
vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))
vi.mock('@/components/ui/IconButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('IconButton', props),
}))
vi.mock('@/components/ui/Divider', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Divider', props),
}))
vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Button', props),
}))
vi.mock('@/components/ui/Badge', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Badge', null, children),
}))
vi.mock('@/features/updates/components/UpdateTourCard', () => ({
  default: () => React.createElement('UpdateTourCard'),
}))
vi.mock('@/features/updates/constants/releaseNotes', () => ({
  releaseNotes: [
    {
      version: '1.52.1',
      date: '2026-10-01',
      content: ['first'],
    },
    {
      version: '1.51.0',
      date: '2026-09-01',
      content: ['older'],
    },
  ],
}))
vi.mock('@/features/updates/constants/updateReveal', () => ({
  UPDATE_REVEAL_VERSION: '1.50.0',
}))
vi.mock('@/lib/dates', () => ({
  formatRelative: (date: string) => date,
}))
vi.mock('@/lib/tracking', () => ({
  tracking: (value: number) => value,
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#0a84ff',
      text: '#ffffff',
      textAlt: '#999999',
      textInverse: '#000000',
    },
    fonts: { bold: 'Inter-Bold', semiBold: 'Inter-SemiBold' },
    fontSize: () => 16,
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

import MyText from '@/components/ui/MyText'
import { WhatsNewContent } from '@/features/updates/components/WhatsNewSheet'

describe('WhatsNewContent', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    expoConfigState.expoConfig = undefined
  })

  const renderedTexts = () =>
    renderer!.root.findAllByType(MyText).map((node) => node.props.children)

  it.each([
    ['undefined expoConfig', undefined],
    ['undefined version', {}],
    ['empty version', { version: '' }],
    ['invalid semver version', { version: 'not-a-semver' }],
  ])('renders without throwing when app version is %s', (_label, config) => {
    expoConfigState.expoConfig = config
    act(() => {
      renderer = create(<WhatsNewContent lastVersion='1.50.0' />)
    })

    const texts = renderedTexts()
    expect(texts).toContain('1.52.1')
    expect(texts).not.toContain('installed')
  })

  it('shows the installed label for the matching app version', () => {
    expoConfigState.expoConfig = { version: '1.52.1' }
    act(() => {
      renderer = create(<WhatsNewContent lastVersion='1.50.0' />)
    })

    expect(renderedTexts()).toContain('installed')
  })
})
