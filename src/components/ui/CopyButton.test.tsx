import { useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const {
  setStringAsync,
  hapticsSuccess,
  hapticsError,
  toastSuccess,
  captureException,
} = vi.hoisted(() => ({
  setStringAsync: vi.fn(),
  hapticsSuccess: vi.fn(() => Promise.resolve()),
  hapticsError: vi.fn(() => Promise.resolve()),
  toastSuccess: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('expo-clipboard', () => ({
  setStringAsync,
}))

vi.mock('@/lib/haptics', () => ({
  default: {
    success: hapticsSuccess,
    error: hapticsError,
  },
}))

vi.mock('@/stores/toasts', () => ({
  toast: {
    success: toastSuccess,
  },
}))

vi.mock('@/lib/errorTracking', () => ({
  errorTracking: {
    captureException,
  },
}))

vi.mock('@/lib/locales', () => ({
  default: {
    t: (key: string) => key,
  },
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  Copy: 'Copy',
}))

vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (initial: number) => ({ value: initial }),
  withSequence: () => 1,
  withTiming: () => 1,
}))

vi.mock('@/components/ui/Button', () => ({
  default: 'Button',
}))

vi.mock('@/components/ui/LucideIcon', () => ({
  default: 'LucideIcon',
}))

vi.mock('@/components/ui/MyText', () => ({
  default: 'Text',
}))

vi.mock('@/components/ui/PointerTooltip', () => ({
  default: ({ children }: { children: unknown }) => children,
}))

vi.mock('@/components/ui/touchTarget', () => ({
  MIN_TOUCH_TARGET: 44,
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#1BD15D',
      accentTranslucent: '#1BD15D33',
      backgroundLighter: '#1E1E1E',
      border: '#333333',
      text: '#E2E2E2',
      textAlt: '#8B8B8B',
    },
    fonts: {
      semiBold: 'Inter_600SemiBold',
    },
    fontSize: () => 14,
  }),
}))

import CopyButton, {
  copyToClipboard,
  useCopiedKey,
  useCopyFeedback,
} from './CopyButton'

describe('CopyButton & copy helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    setStringAsync.mockReset()
    hapticsSuccess.mockClear()
    hapticsError.mockClear()
    toastSuccess.mockClear()
    captureException.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('copies text, plays success haptics, shows toast when requested, and invokes callback', async () => {
    setStringAsync.mockResolvedValueOnce(true)
    const onCopied = vi.fn()

    const ok = await copyToClipboard('support@witnesswork.app', {
      toastMessage: 'Copied!',
      onCopied,
    })

    expect(ok).toBe(true)
    expect(setStringAsync).toHaveBeenCalledWith('support@witnesswork.app')
    expect(hapticsSuccess).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('Copied!', { durationMs: 2000 })
    expect(onCopied).toHaveBeenCalledTimes(1)
  })

  it('captures error and plays error haptics when clipboard write fails', async () => {
    const boom = new Error('clipboard denied')
    setStringAsync.mockRejectedValueOnce(boom)
    const onError = vi.fn()

    const ok = await copyToClipboard('secret', { onError })

    expect(ok).toBe(false)
    expect(captureException).toHaveBeenCalledWith(boom)
    expect(hapticsError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(boom)
  })

  it('tracks the copied key and resets after the delay', async () => {
    setStringAsync.mockResolvedValue(true)
    const box: {
      current?: ReturnType<typeof useCopiedKey<'commit' | 'server'>>
    } = {}
    function Harness() {
      const state = useCopiedKey<'commit' | 'server'>(1500)
      useEffect(() => {
        box.current = state
      })
      return null
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<Harness />)
    })
    expect(box.current?.copiedKey).toBeNull()

    await act(async () => {
      await box.current?.copy('commit', 'abc1234')
    })
    expect(box.current?.copiedKey).toBe('commit')

    await act(async () => {
      await box.current?.copy('server', 'srv-1')
    })
    expect(box.current?.copiedKey).toBe('server')

    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(box.current?.copiedKey).toBeNull()

    act(() => {
      renderer.unmount()
    })
  })

  it('flips CopyButton from Copy to Check and back after resetDelayMs', async () => {
    setStringAsync.mockResolvedValue(true)
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        <CopyButton
          value='support@witnesswork.app'
          label='Copy Email'
          copiedLabel='Copied!'
          resetDelayMs={1000}
        />
      )
    })

    const icon = () => renderer.root.findByType('LucideIcon' as never)
    const text = () => renderer.root.findByType('Text' as never)
    const button = () => renderer.root.findByType('Button' as never)

    expect(icon().props.icon).toBe('Copy')
    expect(text().props.children).toBe('Copy Email')

    await act(async () => {
      button().props.onPress()
      await Promise.resolve()
    })

    expect(setStringAsync).toHaveBeenCalledWith('support@witnesswork.app')
    expect(icon().props.icon).toBe('Check')
    expect(icon().props.color).toBe('#1BD15D')
    expect(text().props.children).toBe('Copied!')

    act(() => {
      vi.advanceTimersByTime(1000)
    })

    expect(icon().props.icon).toBe('Copy')
    expect(text().props.children).toBe('Copy Email')
    act(() => {
      renderer.unmount()
    })
  })

  it('supports controlled copied state from useCopyFeedback', () => {
    const box: { current?: ReturnType<typeof useCopyFeedback> } = {}
    function Harness() {
      const feedback = useCopyFeedback(1200)
      useEffect(() => {
        box.current = feedback
      })
      return (
        <CopyButton
          value='support@witnesswork.app'
          variant='icon'
          accessibilityLabel='Copy Email'
          copiedLabel='Copied!'
          copied={feedback.copied}
        />
      )
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(<Harness />)
    })
    const icon = () => renderer.root.findByType('LucideIcon' as never)
    const button = () => renderer.root.findByType('Button' as never)

    expect(icon().props.icon).toBe('Copy')
    expect(button().props.accessibilityLabel).toBe('Copy Email')

    act(() => {
      box.current?.markCopied()
    })
    expect(icon().props.icon).toBe('Check')
    expect(button().props.accessibilityLabel).toBe('Copied!')

    act(() => {
      vi.advanceTimersByTime(1200)
    })
    expect(icon().props.icon).toBe('Copy')
    expect(button().props.accessibilityLabel).toBe('Copy Email')
    act(() => {
      renderer.unmount()
    })
  })
})
