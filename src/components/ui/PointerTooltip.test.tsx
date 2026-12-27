import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const { platformState, describeControlMock } = vi.hoisted(() => ({
  platformState: { OS: 'web' as 'web' | 'ios' },
  describeControlMock: vi.fn(),
}))

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return platformState.OS
    },
    select: (map: Record<string, unknown>) => map[platformState.OS],
  },
  View: 'View',
  useWindowDimensions: () => ({ width: 1024, height: 768 }),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      border: '#333333',
      card: '#1E1E1E',
      shadow: '#000000',
    },
    fonts: { semiBold: 'Inter_600SemiBold' },
    fontSize: () => 13,
    numbers: { borderRadiusMd: 10 },
  }),
}))

vi.mock('@/components/ui/FullWindowOverlay', () => ({
  default: ({ children }: { children: unknown }) => children,
}))

vi.mock('@/components/ui/PointerHover', () => ({
  default: 'PointerHover',
}))

vi.mock('@/components/ui/MyText', () => ({
  default: 'Text',
}))

vi.mock('@/lib/direction', () => ({
  isRtlLayout: () => false,
}))

vi.mock('@/components/ui/web/describeControl', () => ({
  describeControl: (...args: unknown[]) => describeControlMock(...args),
  tooltipDomId: (id: number) => `ww-tooltip-${id}`,
}))

import PointerTooltip, {
  PointerTooltipLayer,
  TooltipBubble,
} from '@/components/ui/PointerTooltip'

type MeasureCb = (x: number, y: number, width: number, height: number) => void

describe('PointerTooltip', () => {
  let pendingMeasures: MeasureCb[]
  let anchorMock: { measureInWindow: ReturnType<typeof vi.fn> }
  let cleanupDescribe: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    platformState.OS = 'web'
    pendingMeasures = []
    anchorMock = {
      measureInWindow: vi.fn((cb: MeasureCb) => {
        pendingMeasures.push(cb)
      }),
    }
    cleanupDescribe = vi.fn()
    describeControlMock.mockReset()
    describeControlMock.mockReturnValue(cleanupDescribe)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const renderWithLayer = (enabled = true, label = 'Settings') => {
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <>
          <PointerTooltip label={label} enabled={enabled}>
            <div />
          </PointerTooltip>
          <PointerTooltipLayer />
        </>,
        {
          createNodeMock: (el) => (el.type === 'View' ? anchorMock : null),
        }
      )
    })
    return renderer
  }

  it('shows and hides a tooltip normally when measureInWindow completes', () => {
    const renderer = renderWithLayer()
    const hover = renderer.root.findByType('PointerHover' as never)

    act(() => {
      hover.props.onHoverChange(true)
      vi.advanceTimersByTime(500)
    })

    expect(pendingMeasures).toHaveLength(1)
    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)

    act(() => {
      pendingMeasures[0]!(10, 20, 44, 44)
    })

    const bubbles = renderer.root.findAllByType(TooltipBubble)
    expect(bubbles).toHaveLength(1)
    expect(bubbles[0]!.props.label).toBe('Settings')
    expect(describeControlMock).toHaveBeenCalledTimes(1)

    act(() => {
      hover.props.onHoverChange(false)
    })

    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)
    expect(cleanupDescribe).toHaveBeenCalledTimes(1)

    act(() => {
      renderer.unmount()
    })
  })

  it('ignores an in-flight measureInWindow callback after pointer leave', () => {
    const renderer = renderWithLayer()
    const hover = renderer.root.findByType('PointerHover' as never)

    act(() => {
      hover.props.onHoverChange(true)
      vi.advanceTimersByTime(500)
    })
    expect(pendingMeasures).toHaveLength(1)

    act(() => {
      hover.props.onHoverChange(false)
    })

    act(() => {
      pendingMeasures[0]!(10, 20, 44, 44)
    })

    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)
    expect(describeControlMock).not.toHaveBeenCalled()

    act(() => {
      renderer.unmount()
    })
  })

  it('ignores an in-flight measureInWindow callback after pointerDown or touchStart', () => {
    const renderer = renderWithLayer()
    const hover = renderer.root.findByType('PointerHover' as never)
    const anchorView = renderer.root.findByType('View' as never)

    act(() => {
      hover.props.onFocusVisibleChange(true)
      vi.advanceTimersByTime(0)
    })
    expect(pendingMeasures).toHaveLength(1)

    act(() => {
      anchorView.props.onPointerDown()
    })

    act(() => {
      pendingMeasures[0]!(10, 20, 44, 44)
    })

    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)
    expect(describeControlMock).not.toHaveBeenCalled()

    act(() => {
      hover.props.onFocusVisibleChange(true)
      vi.advanceTimersByTime(0)
    })
    expect(pendingMeasures).toHaveLength(2)

    act(() => {
      anchorView.props.onTouchStart()
    })

    act(() => {
      pendingMeasures[1]!(10, 20, 44, 44)
    })

    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)
    expect(describeControlMock).not.toHaveBeenCalled()

    act(() => {
      renderer.unmount()
    })
  })

  it('ignores an in-flight measureInWindow callback when enabled becomes false', () => {
    const renderer = renderWithLayer(true)
    const hover = renderer.root.findByType('PointerHover' as never)

    act(() => {
      hover.props.onHoverChange(true)
      vi.advanceTimersByTime(500)
    })
    expect(pendingMeasures).toHaveLength(1)

    act(() => {
      renderer.update(
        <>
          <PointerTooltip label='Settings' enabled={false}>
            <div />
          </PointerTooltip>
          <PointerTooltipLayer />
        </>
      )
    })

    act(() => {
      pendingMeasures[0]!(10, 20, 44, 44)
    })

    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)
    expect(describeControlMock).not.toHaveBeenCalled()

    act(() => {
      renderer.unmount()
    })
  })

  it('ignores an in-flight measureInWindow callback after unmount', () => {
    let layerRenderer!: ReactTestRenderer
    let tipRenderer!: ReactTestRenderer

    act(() => {
      layerRenderer = create(<PointerTooltipLayer />)
      tipRenderer = create(
        <PointerTooltip label='Settings'>
          <div />
        </PointerTooltip>,
        {
          createNodeMock: (el) => (el.type === 'View' ? anchorMock : null),
        }
      )
    })

    const hover = tipRenderer.root.findByType('PointerHover' as never)
    act(() => {
      hover.props.onHoverChange(true)
      vi.advanceTimersByTime(500)
    })
    expect(pendingMeasures).toHaveLength(1)

    act(() => {
      tipRenderer.unmount()
    })

    act(() => {
      pendingMeasures[0]!(10, 20, 44, 44)
    })

    expect(layerRenderer.root.findAllByType(TooltipBubble)).toHaveLength(0)
    expect(describeControlMock).not.toHaveBeenCalled()

    act(() => {
      layerRenderer.unmount()
    })
  })

  it('ignores a stale measureInWindow callback superseded by a newer show request', () => {
    const renderer = renderWithLayer()
    const hover = renderer.root.findByType('PointerHover' as never)

    act(() => {
      hover.props.onFocusVisibleChange(true)
      vi.advanceTimersByTime(0)
    })
    act(() => {
      hover.props.onFocusVisibleChange(true)
      vi.advanceTimersByTime(0)
    })
    expect(pendingMeasures).toHaveLength(2)

    act(() => {
      pendingMeasures[0]!(1, 2, 10, 10)
    })
    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(0)

    act(() => {
      pendingMeasures[1]!(50, 60, 44, 44)
    })
    expect(renderer.root.findAllByType(TooltipBubble)).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })
})
