import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PasskeyOffer } from '@/app/account/passkeyOffer'

const mocks = vi.hoisted(() => ({
  readPasskeyOffer:
    vi.fn<(opts?: { allowNewAccount?: boolean }) => Promise<PasskeyOffer>>(),
  capture: vi.fn(),
  prefs: {
    onboardingPasskeysOffered: null as boolean | null,
  },
}))

vi.mock('@/app/account/passkeyOffer', () => ({
  readPasskeyOffer: mocks.readPasskeyOffer,
}))
vi.mock('@/lib/analytics', () => ({
  analytics: { capture: mocks.capture },
}))
vi.mock('@/lib/serverAccount', () => ({
  onAccountChange: () => () => undefined,
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: {
    getState: () => ({
      ...mocks.prefs,
      set: (partial: Partial<typeof mocks.prefs>) =>
        Object.assign(mocks.prefs, partial),
    }),
  },
}))

import useOnboardingPasskeysAvailable from '@/features/onboarding/hooks/useOnboardingPasskeysAvailable'

describe('useOnboardingPasskeysAvailable', () => {
  let renderer: ReactTestRenderer | null = null
  let value = false
  const seen = (next: boolean) => {
    value = next
  }

  function Probe(props: {
    reached: boolean
    cloudSyncAvailable?: boolean
    cloudSyncOptedIn?: boolean
    onValue: (next: boolean) => void
  }) {
    props.onValue(
      useOnboardingPasskeysAvailable(props.reached, {
        cloudSyncAvailable: props.cloudSyncAvailable,
        cloudSyncOptedIn: props.cloudSyncOptedIn,
      })
    )
    return null
  }

  beforeEach(() => {
    vi.clearAllMocks()
    value = false
    mocks.prefs.onboardingPasskeysOffered = null
    mocks.readPasskeyOffer.mockImplementation(
      async ({ allowNewAccount } = {}) =>
        allowNewAccount ? 'offer' : 'unavailable'
    )
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('offers passkeys for a new account when Cloud Sync is opted in', async () => {
    await act(async () => {
      renderer = create(
        <Probe
          reached={false}
          cloudSyncAvailable
          cloudSyncOptedIn
          onValue={seen}
        />
      )
    })

    expect(mocks.readPasskeyOffer).toHaveBeenCalledWith({
      allowNewAccount: true,
    })
    expect(value).toBe(true)
  })

  it('does not lock out passkeys if the user opted out of Cloud Sync first and later toggles it back on', async () => {
    await act(async () => {
      renderer = create(
        <Probe
          reached
          cloudSyncAvailable
          cloudSyncOptedIn={false}
          onValue={seen}
        />
      )
    })

    expect(value).toBe(false)
    expect(mocks.prefs.onboardingPasskeysOffered).toBeNull()

    await act(async () => {
      renderer?.update(
        <Probe
          reached={false}
          cloudSyncAvailable
          cloudSyncOptedIn
          onValue={seen}
        />
      )
    })

    expect(value).toBe(true)
    expect(mocks.readPasskeyOffer).toHaveBeenLastCalledWith({
      allowNewAccount: true,
    })

    await act(async () => {
      renderer?.update(
        <Probe reached cloudSyncAvailable cloudSyncOptedIn onValue={seen} />
      )
    })

    expect(value).toBe(true)
    expect(mocks.prefs.onboardingPasskeysOffered).toBe(true)
    expect(mocks.capture).toHaveBeenCalledWith('passkey_onboarding_shown')
  })
})
