import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  View: (props: Record<string, unknown>) =>
    React.createElement('MockView', props, props.children as React.ReactNode),
}))

vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement(
      'MockActionButton',
      props,
      props.children as React.ReactNode
    ),
}))

vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockText', props, props.children as React.ReactNode),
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

import EnterInviteLink from '@/features/buddies/components/EnterInviteLink'
import { buildInviteLink } from '@/features/buddies/lib/inviteLink'

const validSecret = new Uint8Array(16).fill(7)
const validLink = buildInviteLink(validSecret)

let renderer: ReactTestRenderer | null = null

const onSubmit = vi.fn()
const renderComponent = async () => {
  await act(async () => {
    renderer = create(<EnterInviteLink onSubmit={onSubmit} />)
  })
  return renderer!
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('EnterInviteLink', () => {
  it('requires a valid invite and clears errors as the link is corrected', async () => {
    const tree = await renderComponent()
    const input = () => tree.root.findByType('MockTextInput' as never).props
    const submit = () => tree.root.findByType('MockActionButton' as never).props
    expect(submit().disabled).toBe(true)
    act(() => input().onChangeText('https://example.com/not-an-invite'))
    act(() => submit().onPress())
    expect(input().invalid).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
    act(() => input().onChangeText('  ' + validLink + '  '))
    expect(input().invalid).toBe(false)
    act(() => submit().onPress())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(validLink)
  })

  it('supports keyboard submission without reading the clipboard', async () => {
    const tree = await renderComponent()
    const input = () => tree.root.findByType('MockTextInput' as never).props
    act(() => input().onSubmitEditing())
    expect(onSubmit).not.toHaveBeenCalled()
    act(() => input().onChangeText(validLink))
    act(() => input().onSubmitEditing())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(validLink)
  })
})
