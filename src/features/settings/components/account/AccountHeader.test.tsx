import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios },
  View: 'View',
}))
vi.mock('lucide-react-native', () => ({
  KeyRound: 'KeyRound',
  RefreshCw: 'RefreshCw',
}))
vi.mock('@/components/ui/ActionButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('ActionButton', props),
}))
vi.mock('@/components/ui/inputs/Section', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Section', null, children),
}))
vi.mock('@/components/ui/inputs/InputRowButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('InputRowButton', props),
}))
vi.mock('@/components/ui/InfoPopover', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('InfoPopover', props),
}))
vi.mock('@/components/ui/LucideIcon', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LucideIcon', props),
}))
vi.mock('@/components/ui/MyText', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Text', props),
}))
vi.mock('@/components/ui/Spinner', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('Spinner', props),
}))
vi.mock('@/features/settings/components/account/SectionFooter', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('SectionFooter', props),
}))
vi.mock('@/app/account/attestationCopy', () => ({
  platformKey: (ios: string) => ios,
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#0a84ff',
      accentTranslucent: '#0a84ff22',
      error: '#ff453a',
      text: '#ffffff',
      textAlt: '#999999',
    },
    fonts: { semiBold: 'Inter-SemiBold' },
    fontSize: () => 16,
  }),
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

import AccountHeader from '@/features/settings/components/account/AccountHeader'
import SectionFooter from '@/features/settings/components/account/SectionFooter'

describe('AccountHeader', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('shows the Set Up Account CTA and footer when not set up', () => {
    const onSetUp = vi.fn()
    act(() => {
      renderer = create(
        <AccountHeader overview={{ state: 'notSetUp' }} onSetUp={onSetUp} />
      )
    })

    const button = renderer!.root.findByProps({ testID: 'account-set-up' })
    expect(button.props.children).toBe('account_setUp')
    expect(button.props.loading).toBe(false)
    expect(button.props.submitShortcut).toBe(false)

    act(() => {
      button.props.onPress()
    })
    expect(onSetUp).toHaveBeenCalledOnce()

    const footer = renderer!.root.findByType(SectionFooter)
    expect(footer.props.text).toBe('account_footerNotSetUp')
  })

  it('reflects loading state while setting up', () => {
    act(() => {
      renderer = create(
        <AccountHeader
          overview={{ state: 'notSetUp' }}
          onSetUp={() => undefined}
          settingUp
        />
      )
    })

    const button = renderer!.root.findByProps({ testID: 'account-set-up' })
    expect(button.props.loading).toBe(true)
  })

  it('hides the CTA and not-set-up footer when onSetUp is omitted', () => {
    act(() => {
      renderer = create(<AccountHeader overview={{ state: 'notSetUp' }} />)
    })

    expect(
      renderer!.root.findAllByProps({ testID: 'account-set-up' })
    ).toHaveLength(0)
    expect(renderer!.root.findAllByType(SectionFooter)).toHaveLength(0)
  })

  it('hides the CTA once the account is active', () => {
    act(() => {
      renderer = create(
        <AccountHeader
          overview={{ state: 'active', accountId: 'acc_123' }}
          onSetUp={() => undefined}
        />
      )
    })

    expect(
      renderer!.root.findAllByProps({ testID: 'account-set-up' })
    ).toHaveLength(0)
    const number = renderer!.root.findByProps({ testID: 'account-number' })
    expect(number.props.children).toBe('acc_123')
  })
})
