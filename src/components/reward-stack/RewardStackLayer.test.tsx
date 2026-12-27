import type { ReactElement, ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Rect = { x: number; y: number; width: number; height: number }

const { targets } = vi.hoisted(() => ({
  targets: new Map<
    string,
    {
      current: {
        measureInWindow: (
          cb: (x: number, y: number, w: number, h: number) => void
        ) => void
      } | null
    }
  >(),
}))

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: {
    absoluteFill: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
    },
    create: <T,>(styles: T) => styles,
  },
  View: 'View',
}))

vi.mock('react-native-reanimated', () => ({
  default: {
    View: 'AnimatedView',
    Text: 'AnimatedText',
  },
  Easing: {
    bezier: () => ({}),
    out: () => ({}),
    in: () => ({}),
    cubic: {},
  },
  interpolate: () => 0,
  Keyframe: class {
    duration() {
      return this
    }
  },
  LinearTransition: {
    duration: () => ({}),
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (initial: number) => ({ value: initial }),
  withDelay: (_delay: number, value: unknown) => value,
  withSequence: (...values: unknown[]) => values[0],
  withTiming: (value: unknown) => value,
}))

vi.mock('@/components/reward-stack/OutlinedText', () => ({
  default: 'OutlinedText',
}))

vi.mock('@/constants/theme', () => ({
  fonts: { bold: 'Inter_700Bold' },
}))

vi.mock('@/lib/tracking', () => ({
  tracking: (value: number) => value,
}))

vi.mock('@/lib/numbers', () => ({
  formatNumber: (value: number) => String(value),
}))

vi.mock('@/stores/rewardStack', async () => {
  const { create: createStore } = await import('zustand')
  const useRewardStack = createStore<{ run: Record<string, unknown> | null }>(
    () => ({ run: null })
  )
  return {
    FLY_MS: 520,
    IMPACT_MS: 143,
    MAX_LINES: 3,
    SLAM_HIT_MS: 120,
    STOMP_MS: 260,
    rewardTarget: (key: string) => targets.get(key) ?? null,
    skipReward: vi.fn(),
    useRewardStack,
  }
})

import { useRewardStack } from '@/stores/rewardStack'
import RewardStackLayer from '@/components/reward-stack/RewardStackLayer'

const makeRun = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  slot: 'toast',
  home: 'toast',
  phase: 'play',
  played: 2,
  shown: 10,
  soft: false,
  lines: [
    { amount: 2, label: 'Base', tone: 'base' },
    { amount: 3, label: 'Bonus', tone: 'bonus' },
  ],
  count: { from: 10, to: 15 },
  icon: (): ReactNode => null,
  announcement: '+5',
  ...overrides,
})

const createNodeMock = (totalRect: Rect) => (element: ReactElement) => {
  if (element.type === 'View') {
    return {
      measureInWindow: (
        cb: (x: number, y: number, w: number, h: number) => void
      ) => cb(0, 0, 390, 844),
    }
  }
  if (element.type === 'AnimatedView') {
    return {
      measureInWindow: (
        cb: (x: number, y: number, w: number, h: number) => void
      ) => cb(totalRect.x, totalRect.y, totalRect.width, totalRect.height),
    }
  }
  return null
}

const triggerLayouts = (renderer: ReactTestRenderer) => {
  for (const node of renderer.root.findAll(
    (instance) => typeof instance.props?.onLayout === 'function'
  )) {
    node.props.onLayout()
  }
}

describe('RewardStackLayer', () => {
  beforeEach(() => {
    useRewardStack.setState({ run: null })
    targets.clear()
    targets.set('toast', {
      current: {
        measureInWindow: (cb) => cb(300, 50, 40, 24),
      },
    })
  })

  it('does not leak lastTotal from a multi-line run into a subsequent single-line run', () => {
    const firstTotalRect = { x: 120, y: 400, width: 90, height: 48 }
    useRewardStack.setState({ run: makeRun({ id: 1 }) as never })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <RewardStackLayer slot='toast' anchor={{ bottom: 80 }} />,
        { createNodeMock: createNodeMock(firstTotalRect) }
      )
    })

    act(() => {
      triggerLayouts(renderer)
    })

    act(() => {
      useRewardStack.setState({
        run: makeRun({ id: 1, phase: 'fly' }) as never,
      })
    })

    const flyTextRun1 = renderer.root
      .findAllByType('OutlinedText' as never)
      .map((node) => node.props.text)
    expect(flyTextRun1).toEqual(['+5'])

    act(() => {
      useRewardStack.setState({ run: null })
    })

    act(() => {
      useRewardStack.setState({
        run: makeRun({
          id: 2,
          phase: 'play',
          played: 1,
          shown: 20,
          lines: [{ amount: 2, label: 'Base', tone: 'base' }],
          count: { from: 20, to: 22 },
        }) as never,
      })
    })
    act(() => {
      triggerLayouts(renderer)
    })
    act(() => {
      useRewardStack.setState({
        run: makeRun({
          id: 2,
          phase: 'fly',
          played: 1,
          shown: 20,
          lines: [{ amount: 2, label: 'Base', tone: 'base' }],
          count: { from: 20, to: 22 },
        }) as never,
      })
    })

    const textsRun2 = renderer.root
      .findAllByType('OutlinedText' as never)
      .map((node) => node.props.text)
    expect(textsRun2).toEqual(['20'])

    act(() => {
      renderer.unmount()
    })
  })

  it('preserves Total position across celebration-to-home slot handoff for the same run', () => {
    const celebrationTotalRect = { x: 140, y: 320, width: 100, height: 50 }
    useRewardStack.setState({
      run: makeRun({
        id: 3,
        slot: 'celebration',
        home: 'toast',
        phase: 'slam',
      }) as never,
    })

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <>
          <RewardStackLayer slot='celebration' anchor={{ bottom: 120 }} />
          <RewardStackLayer slot='toast' anchor={{ bottom: 80 }} />
        </>,
        { createNodeMock: createNodeMock(celebrationTotalRect) }
      )
    })

    act(() => {
      triggerLayouts(renderer)
    })

    act(() => {
      useRewardStack.setState({
        run: makeRun({
          id: 3,
          slot: 'toast',
          home: 'toast',
          phase: 'fly',
        }) as never,
      })
    })
    act(() => {
      triggerLayouts(renderer)
    })

    const flyText = renderer.root
      .findAllByType('OutlinedText' as never)
      .map((node) => node.props.text)
    expect(flyText).toEqual(['+5'])
    const flyChip = renderer.root
      .findAllByType('AnimatedView' as never)
      .find(
        (node) =>
          Array.isArray(node.props.style) &&
          node.props.style.some(
            (entry: Record<string, unknown> | undefined) =>
              entry?.left === celebrationTotalRect.x &&
              entry?.top === celebrationTotalRect.y
          )
      )
    expect(flyChip).toBeDefined()

    act(() => {
      renderer.unmount()
    })
  })
})
