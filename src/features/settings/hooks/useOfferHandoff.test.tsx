import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HandoffEndReason } from '@/app/account/handoff'
import type { OfferSession } from '@/lib/serverAccount/handoffSession'

type StartResult =
  | { ok: true; session: OfferSession }
  | { ok: false; problem: 'offline' }

const mocks = vi.hoisted(() => ({
  startOfferHandoff: vi.fn<() => Promise<StartResult>>(),
  endHandoff:
    vi.fn<(session: OfferSession, reason: HandoffEndReason) => void>(),
}))

vi.mock('@react-navigation/native', async () => {
  const react = await import('react')
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      react.useEffect(effect, [effect])
    },
  }
})
vi.mock('@/app/account/handoff', () => ({
  startOfferHandoff: mocks.startOfferHandoff,
  endHandoff: mocks.endHandoff,
}))
vi.mock('@/lib/appLifecycle', () => ({
  addForegroundListener: () => ({ remove: vi.fn() }),
}))
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}))
vi.mock('@/features/settings/hooks/useHandoffSession', () => ({
  useHandoffState: () => null,
  useHandoffPolling: vi.fn(),
}))

import useOfferHandoff from '@/features/settings/hooks/useOfferHandoff'

const makeSession = (id: string) => ({ id }) as unknown as OfferSession

describe('useOfferHandoff', () => {
  let renderer: ReactTestRenderer | null = null
  let latest!: ReturnType<typeof useOfferHandoff>
  const capture = (next: ReturnType<typeof useOfferHandoff>) => {
    latest = next
  }

  function Probe({
    params,
    onValue,
  }: {
    params?: object
    onValue: (next: ReturnType<typeof useOfferHandoff>) => void
  }) {
    onValue(useOfferHandoff('settings', params))
    return null
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('ends a superseded in-flight handoff with new_code instead of left', async () => {
    let resolveFirst!: (result: StartResult) => void
    let resolveSecond!: (result: StartResult) => void
    mocks.startOfferHandoff
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          })
      )

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    await act(async () => {
      latest.newCode()
    })

    const firstSession = makeSession('first')
    const secondSession = makeSession('second')

    await act(async () => {
      resolveFirst({ ok: true, session: firstSession })
      resolveSecond({ ok: true, session: secondSession })
    })

    expect(mocks.endHandoff).toHaveBeenCalledWith(firstSession, 'new_code')
    expect(latest.session).toBe(secondSession)
  })

  it('ends an in-flight handoff with left when unmounted', async () => {
    let resolveFirst!: (result: StartResult) => void
    mocks.startOfferHandoff.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )

    await act(async () => {
      renderer = create(<Probe onValue={capture} />)
    })

    act(() => {
      renderer?.unmount()
      renderer = null
    })

    const session = makeSession('unmounted')
    await act(async () => {
      resolveFirst({ ok: true, session })
    })

    expect(mocks.endHandoff).toHaveBeenCalledWith(session, 'left')
  })
})
