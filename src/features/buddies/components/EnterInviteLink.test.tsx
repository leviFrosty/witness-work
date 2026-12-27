import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlertButton } from 'react-native'

const mocks = vi.hoisted(() => ({
  platform: 'web' as 'ios' | 'android' | 'web',
  navigate: vi.fn(),
  getStringAsync: vi.fn(),
  alert: vi.fn(),
  prompt: vi.fn(),
  full: false,
}))

vi.mock('react-native', () => ({
  Alert: {
    alert: mocks.alert,
    prompt: mocks.prompt,
  },
  Platform: {
    get OS() {
      return mocks.platform
    },
    select: <T,>(spec: Record<string, T>) =>
      mocks.platform in spec ? spec[mocks.platform] : spec.default,
  },
  View: (props: Record<string, unknown>) =>
    React.createElement('MockView', props, props.children as React.ReactNode),
}))

vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}))

vi.mock('expo-clipboard', () => ({
  getStringAsync: mocks.getStringAsync,
}))

vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement(
      'MockActionButton',
      props,
      props.children as React.ReactNode
    ),
}))

vi.mock('@/components/ui/Button', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockButton', props, props.children as React.ReactNode),
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockText', props, props.children as React.ReactNode),
}))

vi.mock('@/components/ui/Sheet', () => ({
  default: (props: { open: boolean; children?: React.ReactNode }) =>
    props.open ? React.createElement('MockSheet', props, props.children) : null,
}))

vi.mock('@/components/ui/TextInput', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockTextInput', props),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#00f',
      card: '#111',
      error: '#f00',
      textAlt: '#666',
    },
    fonts: { bold: 'Inter-Bold' },
    fontSize: () => 16,
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/features/buddies/lib/currentBuddyLimits', () => ({
  useBuddyLimits: () => ({ maxBuddies: 5 }),
}))

vi.mock('@/features/buddies/lib/state', () => ({
  occupiedBuddySpots: () => (mocks.full ? 5 : 1),
}))

vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: (selector: (state: unknown) => unknown) => selector({}),
}))

import EnterInviteLink from '@/features/buddies/components/EnterInviteLink'
import { buildInviteLink } from '@/features/buddies/lib/inviteLink'

const validSecret = new Uint8Array(16).fill(7)
const validLink = buildInviteLink(validSecret)

let renderer: ReactTestRenderer | null = null

const renderComponent = async () => {
  await act(async () => {
    renderer = create(<EnterInviteLink />)
  })
  return renderer!
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platform = 'web'
  mocks.full = false
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('EnterInviteLink', () => {
  it('opens an input sheet on web instead of reading clipboard or showing Android copy', async () => {
    mocks.platform = 'web'
    const tree = await renderComponent()

    expect(tree.root.findAllByType('MockSheet' as never)).toHaveLength(0)

    act(() => {
      tree.root.findByType('MockButton' as never).props.onPress()
    })

    expect(mocks.getStringAsync).not.toHaveBeenCalled()
    expect(mocks.alert).not.toHaveBeenCalled()
    expect(tree.root.findAllByType('MockSheet' as never)).toHaveLength(1)

    const input = () => tree.root.findByType('MockTextInput' as never)
    const submit = () => tree.root.findByType('MockActionButton' as never)

    expect(submit().props.disabled).toBe(true)

    act(() => {
      input().props.onChangeText('not a valid link')
    })
    expect(submit().props.disabled).toBe(false)

    act(() => {
      submit().props.onPress()
    })
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(input().props.invalid).toBe(true)
    expect(
      tree.root.findByProps({ testID: 'enter-invite-link-invalid' }).props
        .children
    ).toBe('buddies_invalidLink')

    act(() => {
      input().props.onChangeText(`Join me: ${validLink}`)
    })
    expect(input().props.invalid).toBe(false)

    act(() => {
      submit().props.onPress()
    })

    expect(mocks.navigate).toHaveBeenCalledWith('Buddy Invite', {
      link: validLink,
    })
    expect(tree.root.findAllByType('MockSheet' as never)).toHaveLength(0)
  })

  it('reads clipboard on android and catches clipboard failures without unhandled rejections', async () => {
    mocks.platform = 'android'
    mocks.getStringAsync.mockRejectedValueOnce(
      new Error('NoPermissionException')
    )

    const tree = await renderComponent()
    await act(async () => {
      tree.root.findByType('MockButton' as never).props.onPress()
      await Promise.resolve()
    })

    expect(mocks.getStringAsync).toHaveBeenCalledOnce()
    expect(mocks.alert).toHaveBeenCalledWith(
      'buddies_enterInviteLink',
      'buddies_pasteInviteLinkHintAndroid'
    )
    expect(mocks.navigate).not.toHaveBeenCalled()

    mocks.getStringAsync.mockResolvedValueOnce(validLink)
    await act(async () => {
      tree.root.findByType('MockButton' as never).props.onPress()
      await Promise.resolve()
    })

    expect(mocks.navigate).toHaveBeenCalledWith('Buddy Invite', {
      link: validLink,
    })
  })

  it('uses Alert.prompt on ios', async () => {
    mocks.platform = 'ios'
    const tree = await renderComponent()

    act(() => {
      tree.root.findByType('MockButton' as never).props.onPress()
    })

    expect(mocks.prompt).toHaveBeenCalledOnce()
    expect(mocks.getStringAsync).not.toHaveBeenCalled()

    const [, , buttons] = mocks.prompt.mock.calls[0] as [
      string,
      string,
      AlertButton[],
    ]
    const openButton = buttons.find((b) => b.text === 'buddies_openInvite')!
    const onPress = openButton.onPress as ((value?: string) => void) | undefined
    act(() => {
      onPress?.(validLink)
    })

    expect(mocks.navigate).toHaveBeenCalledWith('Buddy Invite', {
      link: validLink,
    })
  })
})
