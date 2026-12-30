import Module from 'node:module'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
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

const platformMock = vi.hoisted(() => ({
  OS: 'ios' as 'ios' | 'android' | 'web',
}))

vi.mock('react-native', () => ({
  Platform: platformMock,
  ScrollView: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('ScrollView', null, children),
  StyleSheet: {
    create: <T,>(styles: T) => styles,
    hairlineWidth: 1,
    absoluteFill: {},
  },
  View: ({ children, ...props }: { children?: React.ReactNode }) =>
    React.createElement('View', props, children),
}))

vi.mock('lucide-react-native', () => ({
  Bell: 'Bell',
  CalendarDays: 'CalendarDays',
  Camera: 'Camera',
  Cloud: 'Cloud',
  FastForward: 'FastForward',
  Gift: 'Gift',
  Heart: 'Heart',
  History: 'History',
  IdCard: 'IdCard',
  MapPin: 'MapPin',
  Palette: 'Palette',
  RefreshCw: 'RefreshCw',
  Shapes: 'Shapes',
  Sparkles: 'Sparkles',
  Star: 'Star',
  X: 'X',
}))

vi.mock('@/components/ui/LucideIcon', () => ({
  default: 'LucideIcon',
}))

vi.mock('@/lib/dates', () => ({
  formatDisplay: () => 'Apr',
}))

vi.mock('react-native-reanimated', () => ({
  default: {
    View: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement('AnimatedView', props, children),
  },
  Easing: {
    in: (fn: unknown) => fn,
    out: (fn: unknown) => fn,
    inOut: (fn: unknown) => fn,
    cubic: () => 0,
    ease: () => 0,
  },
  cancelAnimation: () => {},
  useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
  useSharedValue: (initial: number) => ({ value: initial }),
  withDelay: (_delay: number, value: number) => value,
  withRepeat: (value: number) => value,
  withSequence: (...values: number[]) => values[0] ?? 0,
  withTiming: (value: number) => value,
}))

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}))

vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
  }),
}))

vi.mock('@/components/ui/BlurView', () => ({
  BlurView: 'BlurView',
}))

vi.mock('expo-image', () => ({
  Image: 'ExpoImage',
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))

vi.mock('@/components/ui/IconButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('IconButton', props),
}))

vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ActionButton', props),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#4a90e2',
      background: '#121212',
      border: '#333333',
      card: '#1a1a1a',
      text: '#ffffff',
      textAlt: '#aaaaaa',
      textInverse: '#000000',
    },
    fonts: {
      bold: 'Inter-Bold',
      medium: 'Inter-Medium',
      semiBold: 'Inter-SemiBold',
    },
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: {
    t: (key: string) => key,
  },
}))

vi.mock('@/lib/tracking', () => ({
  tracking: (value: number) => value,
}))

import MilestoneShowcaseScreen, {
  getHeroFeatures,
  heroKey,
} from '@/features/milestones/screens/MilestoneShowcaseScreen'

type ModuleWithLoad = typeof Module & {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown
}

const renderedTexts = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAllByType('Text' as never)
    .map((node) => String(node.props.children ?? ''))

describe('MilestoneShowcaseScreen', () => {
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

  it('selects hero features per platform without iCloud sync on web', () => {
    platformMock.OS = 'ios'
    expect(getHeroFeatures()).toEqual([
      'liquidGlass',
      'widgets',
      'progress',
      'contacts',
      'iCloudSync',
    ])

    platformMock.OS = 'android'
    expect(getHeroFeatures()).toEqual(['progress', 'contacts', 'iCloudSync'])

    platformMock.OS = 'web'
    expect(getHeroFeatures()).toEqual(['progress', 'contacts'])
  })

  it('resolves iCloud vs Google Drive copy via capabilities', () => {
    platformMock.OS = 'ios'
    expect(heroKey('iCloudSync', 'title')).toBe(
      'milestoneHero_iCloudSync_title'
    )
    expect(heroKey('iCloudSync', 'description')).toBe(
      'milestoneHero_iCloudSync_description'
    )

    platformMock.OS = 'android'
    expect(heroKey('iCloudSync', 'title')).toBe(
      'milestoneHero_iCloudSync_titleAndroid'
    )
    expect(heroKey('iCloudSync', 'description')).toBe(
      'milestoneHero_iCloudSync_descriptionAndroid'
    )
  })

  it('does not render the iCloud Sync hero card on web', () => {
    platformMock.OS = 'web'
    act(() => {
      renderer = create(<MilestoneShowcaseScreen />)
    })

    const texts = renderedTexts(renderer!)
    expect(texts).toContain('milestoneHero_progress_title')
    expect(texts).toContain('milestoneHero_contacts_title')
    expect(texts).not.toContain('milestoneHero_iCloudSync_title')
    expect(texts).not.toContain('milestoneHero_iCloudSync_titleAndroid')
    expect(texts).not.toContain('milestoneHero_liquidGlass_title')
    expect(texts).not.toContain('milestoneHero_widgets_title')
  })

  it('renders the Google Drive hero card on android', () => {
    platformMock.OS = 'android'
    act(() => {
      renderer = create(<MilestoneShowcaseScreen />)
    })

    const texts = renderedTexts(renderer!)
    expect(texts).toContain('milestoneHero_progress_title')
    expect(texts).toContain('milestoneHero_contacts_title')
    expect(texts).toContain('milestoneHero_iCloudSync_titleAndroid')
    expect(texts).toContain('milestoneHero_iCloudSync_descriptionAndroid')
    expect(texts).not.toContain('milestoneHero_iCloudSync_title')
  })

  it('renders the iCloud Sync hero card on ios', () => {
    platformMock.OS = 'ios'
    act(() => {
      renderer = create(<MilestoneShowcaseScreen />)
    })

    const texts = renderedTexts(renderer!)
    expect(texts).toContain('milestoneHero_liquidGlass_title')
    expect(texts).toContain('milestoneHero_widgets_title')
    expect(texts).toContain('milestoneHero_progress_title')
    expect(texts).toContain('milestoneHero_contacts_title')
    expect(texts).toContain('milestoneHero_iCloudSync_title')
    expect(texts).toContain('milestoneHero_iCloudSync_description')
  })
})
