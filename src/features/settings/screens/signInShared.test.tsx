import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  onboardingComplete: false,
  completeOnboardingFromRestore: vi.fn(),
  lastHandoffStatusProps: null as Record<string, unknown> | null,
  lastSheetProps: null as Record<string, unknown> | null,
}))

vi.mock('lucide-react-native', () => ({
  CircleAlert: 'CircleAlert',
}))
vi.mock('@/app/account/attestationCopy', () => ({
  platformKey: (ios: string) => ios,
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: {
    getState: () => ({ onboardingComplete: mocks.onboardingComplete }),
  },
}))
vi.mock('@/features/settings/lib/completeOnboardingFromRestore', () => ({
  completeOnboardingFromRestore: mocks.completeOnboardingFromRestore,
}))
vi.mock('@/features/settings/components/account/handoff/HandoffStatus', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.lastHandoffStatusProps = props
    return React.createElement('HandoffStatus', props)
  },
}))
vi.mock('@/features/settings/components/account/UseRecoveryKeySheet', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.lastSheetProps = props
    return React.createElement('UseRecoveryKeySheet', props)
  },
}))

import {
  SignInGuardStatus,
  SignInRecoveryKeySheet,
} from '@/features/settings/screens/signInShared'

const render = (element: React.ReactElement) => {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(element)
  })
  return tree
}

describe('SignInGuardStatus', () => {
  beforeEach(() => {
    mocks.lastHandoffStatusProps = null
  })

  it('renders unverified error state with prefix-scoped testIDs', () => {
    const onDone = vi.fn()
    render(
      <SignInGuardStatus
        unverified
        keyChangeStage='pending'
        onDone={onDone}
        testIDPrefix='handoff'
      />
    )
    expect(mocks.lastHandoffStatusProps).toMatchObject({
      tone: 'error',
      title: 'account_unverifiedTitle',
      body: 'handoff_signInUnverified',
      testID: 'handoff-unverified',
      primary: {
        label: 'done',
        onPress: onDone,
        testID: 'handoff-unverified-done',
      },
    })
  })

  it('distinguishes uncommitted vs committed key change stages', () => {
    const onDone = vi.fn()
    render(
      <SignInGuardStatus
        unverified={false}
        keyChangeStage='confirmed'
        onDone={onDone}
        testIDPrefix='passkey-sign-in'
      />
    )
    expect(mocks.lastHandoffStatusProps).toMatchObject({
      title: 'accountKeyChange_resumeTitle',
      body: 'accountKeyChange_unfinishedSwitchBody',
      testID: 'passkey-sign-in-key-change-unfinished',
      primary: {
        testID: 'passkey-sign-in-key-change-done',
      },
    })

    render(
      <SignInGuardStatus
        unverified={false}
        keyChangeStage='committed'
        onDone={onDone}
        testIDPrefix='passkey-sign-in'
      />
    )
    expect(mocks.lastHandoffStatusProps).toMatchObject({
      title: 'accountKeyChange_finishing',
      body: 'accountKeyChange_finishingBody',
    })
  })

  it('returns null when neither guard applies', () => {
    const tree = render(
      <SignInGuardStatus
        unverified={false}
        keyChangeStage={null}
        onDone={vi.fn()}
        testIDPrefix='handoff'
      />
    )
    expect(tree.toJSON()).toBeNull()
  })
})

describe('SignInRecoveryKeySheet', () => {
  beforeEach(() => {
    mocks.onboardingComplete = false
    mocks.completeOnboardingFromRestore.mockClear()
    mocks.lastSheetProps = null
  })

  it('completes onboarding on restore only when onboarding is incomplete', () => {
    render(<SignInRecoveryKeySheet open onClose={vi.fn()} onDone={vi.fn()} />)
    const onRestored = mocks.lastSheetProps?.onRestored as () => void
    onRestored()
    expect(mocks.completeOnboardingFromRestore).toHaveBeenCalledWith(
      'account_backup'
    )

    mocks.completeOnboardingFromRestore.mockClear()
    mocks.onboardingComplete = true
    onRestored()
    expect(mocks.completeOnboardingFromRestore).not.toHaveBeenCalled()
  })
})
