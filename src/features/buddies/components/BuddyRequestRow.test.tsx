import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlertButton } from 'react-native'

const mocks = vi.hoisted(() => ({
  confirmClaim: vi.fn(),
  rejectClaim: vi.fn(),
  alertBuddiesError: vi.fn(),
  noteUserAction: vi.fn(),
  alert: vi.fn(),
}))

vi.mock('react-native', () => ({
  Alert: { alert: mocks.alert },
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios },
}))

vi.mock('lucide-react-native', () => ({
  X: () => null,
}))

vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockButton', props, props.children as React.ReactNode),
}))

vi.mock('@/components/ui/IconButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockIconButton', props),
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockText', props, props.children as React.ReactNode),
}))

vi.mock('@/components/ui/layout/XView', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockXView', props, props.children as React.ReactNode),
}))

vi.mock('@/components/ui/touchTarget', () => ({
  MIN_TOUCH_TARGET: 44,
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#00f',
      textInverse: '#fff',
      textAlt: '#666',
    },
    fonts: { semiBold: 'Inter-SemiBold' },
    fontSize: () => 16,
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/features/buddies/components/BuddyAvatar', () => ({
  default: () => null,
}))

vi.mock('@/features/buddies/components/BuddyListRow', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement(
      'MockBuddyListRow',
      props,
      props.trailing as React.ReactNode
    ),
}))

vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: () => undefined,
}))

vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: {
    confirmClaim: mocks.confirmClaim,
    rejectClaim: mocks.rejectClaim,
  },
}))

vi.mock('@/features/buddies/lib/buddiesErrorAlert', () => ({
  alertBuddiesError: mocks.alertBuddiesError,
}))

vi.mock('@/lib/userAction', () => ({
  noteUserAction: mocks.noteUserAction,
}))

vi.mock('@/lib/dates', () => ({
  formatRelative: () => 'just now',
}))

import BuddyRequestRow from '@/features/buddies/components/BuddyRequestRow'
import type { IncomingClaim } from '@/features/buddies/lib/state'

const claim: IncomingClaim = {
  inviteId: 'inv-1',
  secret: 'secret-1',
  name: 'Alex',
  dhPub: 'dh-1',
  inboxId: 'inbox-1',
  receivedAt: 1_000,
  expiresAt: 10_000,
}

let renderer: ReactTestRenderer | null = null

const deferred = () => {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const renderRow = async () => {
  await act(async () => {
    renderer = create(<BuddyRequestRow claim={claim} last />)
  })
  return renderer!
}

const getControls = (tree: ReactTestRenderer) => ({
  row: tree.root.findByType('MockBuddyListRow' as never),
  confirmButton: tree.root.findByType('MockButton' as never),
  declineButton: tree.root.findByType('MockIconButton' as never),
})

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('BuddyRequestRow', () => {
  it('disables decline IconButton, confirm Button, and context menu actions while confirming', async () => {
    const pending = deferred()
    mocks.confirmClaim.mockReturnValueOnce(pending.promise)

    const tree = await renderRow()
    let controls = getControls(tree)
    expect(controls.confirmButton.props.disabled).toBe(false)
    expect(controls.declineButton.props.onPress).toBeTypeOf('function')
    expect(controls.row.props.actions).toHaveLength(2)

    act(() => {
      controls.confirmButton.props.onPress()
    })

    controls = getControls(tree)
    expect(controls.confirmButton.props.disabled).toBe(true)
    expect(controls.declineButton.props.onPress).toBeUndefined()
    expect(controls.row.props.actions).toEqual([])
    expect(mocks.confirmClaim).toHaveBeenCalledWith('inv-1')

    await act(async () => {
      pending.resolve()
      await pending.promise
    })

    controls = getControls(tree)
    expect(controls.confirmButton.props.disabled).toBe(false)
    expect(controls.declineButton.props.onPress).toBeTypeOf('function')
    expect(controls.row.props.actions).toHaveLength(2)
    expect(mocks.noteUserAction).toHaveBeenCalledWith('buddy')
  })

  it('prevents concurrent rejectClaim when confirmClaim is already in flight', async () => {
    const pendingConfirm = deferred()
    mocks.confirmClaim.mockReturnValueOnce(pendingConfirm.promise)

    const tree = await renderRow()
    const { confirmButton, declineButton } = getControls(tree)

    act(() => {
      declineButton.props.onPress()
    })
    const [, , buttons] = mocks.alert.mock.calls[0] as [
      string,
      string,
      AlertButton[],
    ]
    const destructive = buttons.find((b) => b.style === 'destructive')!

    act(() => {
      confirmButton.props.onPress()
    })

    await act(async () => {
      await destructive.onPress?.()
    })

    expect(mocks.rejectClaim).not.toHaveBeenCalled()
    expect(getControls(tree).confirmButton.props.disabled).toBe(true)
    expect(getControls(tree).declineButton.props.onPress).toBeUndefined()

    await act(async () => {
      pendingConfirm.resolve()
      await pendingConfirm.promise
    })

    expect(getControls(tree).confirmButton.props.disabled).toBe(false)
    expect(getControls(tree).declineButton.props.onPress).toBeTypeOf('function')
  })

  it('re-enables controls and shows error alert if confirmClaim rejects', async () => {
    const pending = deferred()
    mocks.confirmClaim.mockReturnValueOnce(pending.promise)

    const tree = await renderRow()
    act(() => {
      getControls(tree).confirmButton.props.onPress()
    })

    expect(getControls(tree).declineButton.props.onPress).toBeUndefined()

    const error = new Error('network failed')
    await act(async () => {
      pending.reject(error)
      await Promise.resolve()
    })

    expect(mocks.alertBuddiesError).toHaveBeenCalledWith(
      'buddies_errorRequestTitle',
      error
    )
    expect(getControls(tree).confirmButton.props.disabled).toBe(false)
    expect(getControls(tree).declineButton.props.onPress).toBeTypeOf('function')
  })
})
