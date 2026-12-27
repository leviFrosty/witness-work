import React, { StrictMode, useEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { createGuestSpacesClient } from '@/lib/sharedSpaces/client'
import {
  GUEST_LINK_PATH,
  guestLinkFragment,
  type GuestLink,
} from '@/lib/sharedSpaces/scopes'
import {
  guestLaunch,
  takeGuestPageAddress,
} from '@/features/territories/guest/launch'
import type {
  GuestSession,
  GuestSessionState,
} from '@/features/territories/guest/session'

const mockCreateGuestSession = vi.fn()
const mockCreateGuestSpacesClient = vi.fn(
  (..._args: Parameters<typeof createGuestSpacesClient>) => ({})
)

vi.mock('expo-crypto', () => ({
  randomUUID: () => '11111111-1111-4111-8111-111111111111',
}))
vi.mock('@/constants/apis', () => ({
  default: { spaces: 'https://api.example.test' },
}))
vi.mock('@/lib/sharedSpaces/client', () => ({
  createGuestSpacesClient: (
    ...args: Parameters<typeof createGuestSpacesClient>
  ) => mockCreateGuestSpacesClient(...args),
}))
vi.mock('@/features/territories/guest/session', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/features/territories/guest/session')
    >()
  return {
    ...actual,
    createGuestSession: (...args: unknown[]) => mockCreateGuestSession(...args),
  }
})

import useGuestSession from '@/features/territories/guest/useGuestSession'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const LINK: GuestLink = {
  spaceId: 'A'.repeat(22),
  linkId: 'B'.repeat(22),
  linkSecret: new Uint8Array(32).fill(7),
}
const FRAGMENT = guestLinkFragment(LINK)

function fakeSession(): GuestSession {
  const state: GuestSessionState = {
    status: 'loading',
    offline: false,
    queued: 0,
    lost: 0,
    refused: 0,
    keys: null,
    records: new Map(),
    guest: null,
    next: {},
    streetId: null,
    from: null,
    title: null,
    joined: false,
    firstRecordSent: false,
  }
  return {
    getState: () => state,
    subscribe: () => () => {},
    start: vi.fn(() => Promise.resolve()),
    sync: vi.fn(() => Promise.resolve()),
    write: vi.fn(),
    corrected: () => Date.now(),
    checkExpiry: vi.fn(),
    expiresAt: () => undefined,
    setName: vi.fn(),
    setNext: vi.fn(),
    setStreet: vi.fn(),
    markFirstRecord: () => false,
    clearRefused: vi.fn(),
    forget: vi.fn(),
  }
}

describe('useGuestSession', () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  let replaceState: ReturnType<typeof vi.fn>
  let locationHref: string

  beforeEach(() => {
    mockCreateGuestSession.mockReset()
    mockCreateGuestSpacesClient.mockClear()
    guestLaunch.take()
    locationHref = `https://app.witnesswork.app${GUEST_LINK_PATH}#${FRAGMENT}`
    replaceState = vi.fn((_state: unknown, _title: string, url: string) => {
      locationHref = url
    })
    const listeners = new Map<string, Set<() => void>>()
    const addEventListener = vi.fn((type: string, cb: () => void) => {
      const set = listeners.get(type) ?? new Set()
      set.add(cb)
      listeners.set(type, set)
    })
    const removeEventListener = vi.fn((type: string, cb: () => void) => {
      listeners.get(type)?.delete(cb)
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: {
          get href() {
            return locationHref
          },
          origin: 'https://app.witnesswork.app',
          reload: vi.fn(),
        },
        history: { replaceState },
        addEventListener,
        removeEventListener,
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        visibilityState: 'visible',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: originalDocument,
    })
  })

  it('does not consume guestLaunch or mutate history during render, and survives StrictMode double-invocation', () => {
    const session = fakeSession()
    mockCreateGuestSession.mockReturnValue(session)
    takeGuestPageAddress(window)
    replaceState.mockClear()

    let latest: ReturnType<typeof useGuestSession> | undefined
    const statusesDuringRender: GuestSessionState['status'][] = []

    function Probe() {
      const result = useGuestSession()
      statusesDuringRender.push(result.state.status)
      useEffect(() => {
        latest = result
      })
      return null
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        React.createElement(StrictMode, null, React.createElement(Probe))
      )
    })

    expect(mockCreateGuestSession).toHaveBeenCalledTimes(1)
    expect(latest?.session).toBe(session)
    expect(latest?.linkUrl).toBe(
      `https://app.witnesswork.app${GUEST_LINK_PATH}#${FRAGMENT}`
    )
    expect(statusesDuringRender).not.toContain('invalid')
    expect(session.start).toHaveBeenCalled()

    act(() => {
      renderer.unmount()
    })
  })

  it('transitions from loading to invalid when no link is available', () => {
    locationHref = `https://app.witnesswork.app${GUEST_LINK_PATH}`
    takeGuestPageAddress(window)
    replaceState.mockClear()

    let latest: ReturnType<typeof useGuestSession> | undefined
    const statuses: GuestSessionState['status'][] = []

    function Probe() {
      const result = useGuestSession()
      statuses.push(result.state.status)
      useEffect(() => {
        latest = result
      })
      return null
    }

    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(React.createElement(Probe))
    })

    expect(statuses[0]).toBe('loading')
    expect(latest?.session).toBeNull()
    expect(latest?.state.status).toBe('invalid')
    expect(latest?.linkUrl).toBeNull()

    act(() => {
      renderer.unmount()
    })
  })
})
