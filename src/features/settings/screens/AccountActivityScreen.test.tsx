import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountActivityContext } from '@/app/account/accountActivity'
import type {
  ActivityEntry,
  ActivityPage,
} from '@/lib/serverAccount/activityClient'

type LoadedPage = ActivityPage & { context: AccountActivityContext }

const mocks = vi.hoisted(() => ({
  loadAccountActivity: vi.fn<(cursor: string | null) => Promise<LoadedPage>>(),
  foregroundListener: null as (() => void) | null,
  reconnectListener: null as (() => void) | null,
  lastListProps: null as Record<string, unknown> | null,
}))

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  RefreshControl: (props: Record<string, unknown>) =>
    React.createElement('RefreshControl', props),
  ScrollView: 'ScrollView',
  View: 'View',
}))
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
}))
vi.mock('@shopify/flash-list', () => ({
  FlashList: (props: Record<string, unknown>) => {
    mocks.lastListProps = props
    return React.createElement(
      'FlashList',
      props,
      props.ListFooterComponent as React.ReactNode
    )
  },
}))
vi.mock('lucide-react-native', () => ({
  Ban: 'Ban',
  Download: 'Download',
  Fingerprint: 'Fingerprint',
  KeyRound: 'KeyRound',
  QrCode: 'QrCode',
  RefreshCw: 'RefreshCw',
  Send: 'Send',
  ShieldAlert: 'ShieldAlert',
  ShieldCheck: 'ShieldCheck',
  Trash2: 'Trash2',
  UserPlus: 'UserPlus',
  Users: 'Users',
  UserX: 'UserX',
}))
vi.mock('@/components/ui/DirectionalIcon', () => ({
  LogInIcon: 'LogInIcon',
  LogOutIcon: 'LogOutIcon',
}))
vi.mock('@/components/ui/layout/Wrapper', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Wrapper', null, children),
}))
vi.mock('@/components/ui/inputs/Section', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Section', null, children),
}))
vi.mock('@/components/ui/inputs/InputRowButton', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('InputRowButton', props),
}))
vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Text', null, children),
}))
vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: { accent: '#0a84ff', error: '#ff3b30', textAlt: '#8e8e93' },
  }),
}))
vi.mock('@/features/settings/components/shared/SettingsInputLayout', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('SettingsInputLayout', null, children),
}))
vi.mock('@/features/settings/components/account/activity/LoadStatus', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('LoadStatus', props),
}))
vi.mock('@/features/settings/components/account/activity/activityCopy', () => ({
  activityDetail: () => null,
  activityRows: (entries: ActivityEntry[]) =>
    entries.map((entry) => ({ entry, count: 1 })),
  activityTitle: (entry: ActivityEntry) => entry.kind,
  isSuspiciousActivity: () => false,
}))
vi.mock('@/features/settings/components/account/activity/loadState', () => ({
  loadFailure: () => 'server',
}))
vi.mock('@/app/account/accountActivity', () => ({
  loadAccountActivity: mocks.loadAccountActivity,
}))
vi.mock('@/lib/analytics', () => ({
  analytics: { capture: vi.fn() },
}))
vi.mock('@/lib/appLifecycle', () => ({
  addForegroundListener: (listener: () => void) => {
    mocks.foregroundListener = listener
    return {
      remove: () => {
        mocks.foregroundListener = null
      },
    }
  },
}))
vi.mock('@/lib/http/online', () => ({
  addReconnectListener: (listener: () => void) => {
    mocks.reconnectListener = listener
    return {
      remove: () => {
        mocks.reconnectListener = null
      },
    }
  },
}))
vi.mock('@/lib/dates', () => ({
  formatDateTime: () => 'now',
}))
vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}))

import AccountActivityScreen from '@/features/settings/screens/AccountActivityScreen'

const makeEntry = (id: string): ActivityEntry => ({
  id,
  kind: 'session.opened',
  createdAt: 1_700_000_000_000,
  session: {
    sessionId: `sess_${id}`,
    platform: 'ios',
    device: null,
  },
  method: 'attestation',
  actor: null,
  slotId: null,
})

const makePage = (ids: string[], nextCursor: string | null): LoadedPage => ({
  entries: ids.map(makeEntry),
  nextCursor,
  context: {
    isThisDevice: () => false,
    readLabel: () => null,
  },
})

describe('AccountActivityScreen', () => {
  let renderer: ReactTestRenderer | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.lastListProps = null
    mocks.foregroundListener = null
    mocks.reconnectListener = null
  })

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  it('resets loadingMore when a reload supersedes an in-flight pagination fetch', async () => {
    let resolveStaleMore!: (page: LoadedPage) => void
    let resolveReload!: (page: LoadedPage) => void

    mocks.loadAccountActivity
      .mockResolvedValueOnce(makePage(['1'], 'cursor_1'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStaleMore = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve
          })
      )
      .mockResolvedValueOnce(makePage(['2'], null))

    await act(async () => {
      renderer = create(<AccountActivityScreen />)
    })

    expect(mocks.loadAccountActivity).toHaveBeenCalledWith(null)

    await act(async () => {
      ;(mocks.lastListProps?.onEndReached as () => void)()
    })

    expect(mocks.loadAccountActivity).toHaveBeenLastCalledWith('cursor_1')

    await act(async () => {
      mocks.foregroundListener?.()
    })

    expect(mocks.loadAccountActivity).toHaveBeenLastCalledWith(null)

    await act(async () => {
      resolveStaleMore(makePage(['stale'], null))
    })

    await act(async () => {
      resolveReload(makePage(['1'], 'cursor_2'))
    })

    await act(async () => {
      ;(mocks.lastListProps?.onEndReached as () => void)()
    })

    expect(mocks.loadAccountActivity).toHaveBeenLastCalledWith('cursor_2')
    expect(mocks.loadAccountActivity).toHaveBeenCalledTimes(4)
  })

  it('does not start pagination while a reload is in flight', async () => {
    let resolveReload!: (page: LoadedPage) => void

    mocks.loadAccountActivity
      .mockResolvedValueOnce(makePage(['1'], 'cursor_1'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReload = resolve
          })
      )

    await act(async () => {
      renderer = create(<AccountActivityScreen />)
    })

    await act(async () => {
      mocks.foregroundListener?.()
    })

    await act(async () => {
      ;(mocks.lastListProps?.onEndReached as () => void)()
    })

    expect(mocks.loadAccountActivity).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveReload(makePage(['1'], 'cursor_2'))
    })
  })
})
