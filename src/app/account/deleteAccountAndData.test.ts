import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/lib/http/request'
import { StepUpNotConfirmedError } from '@/lib/sensitiveCheck'

const state = vi.hoisted(() => ({
  order: [] as string[],
  accountKey: new Uint8Array(32).fill(7) as Uint8Array | null,
  keyChangeUnfinished: false,
  sessionSnapshot: { sessionId: 'sess-1' } as { sessionId: string } | null,
  withStepUpImpl: async <T>(
    _action: string,
    op: () => Promise<T>
  ): Promise<T> => op(),
  deleteServerAccountImpl: async () => {
    state.order.push('deleteServerAccount')
  },
  leaveSharedSpacesImpl: async () => {
    state.order.push('leaveSharedSpaces')
  },
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
}))
vi.mock('expo-notifications', () => ({
  cancelAllScheduledNotificationsAsync: vi.fn(async () => undefined),
}))
vi.mock('react-native-purchases', () => ({
  default: {
    isAnonymous: vi.fn(async () => true),
    logOut: vi.fn(async () => undefined),
  },
}))
vi.mock('react-native-mmkv', () => ({
  MMKV: class {
    clearAll() {}
  },
}))
vi.mock('@/app/dev-harness/resetLocalData', () => ({
  resetLocalData: vi.fn(() => {
    state.order.push('resetLocalData')
  }),
}))
vi.mock('@/app/data-protection/deleteAllHouseholderData', () => ({
  eraseAllHouseholderData: vi.fn(),
}))
vi.mock('@/app/widgets/widgetSync', () => ({
  flushWidgetSnapshot: vi.fn(async () => undefined),
}))
vi.mock('@/app/watch/watchSync', () => ({
  flushWatchSnapshot: vi.fn(),
}))
vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: {
    leaveSharedSpacesForDeletion: vi.fn(() => state.leaveSharedSpacesImpl()),
  },
}))
vi.mock('@/lib/accountKey', () => ({
  unfinishedKeyChange: vi.fn(async () => state.keyChangeUnfinished),
}))
vi.mock('@/lib/analytics', () => ({
  analytics: { reset: vi.fn() },
}))
vi.mock('@/lib/analyticsPolicy', () => ({
  setAnalyticsEventsAllowed: vi.fn(),
}))
vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/lib/serverAccount', () => ({
  accountSessions: {
    snapshot: vi.fn(() => state.sessionSnapshot),
  },
  clearLocalServerAccountState: vi.fn(async () => {
    state.order.push('clearLocalServerAccountState')
  }),
  deleteServerAccount: vi.fn(() => state.deleteServerAccountImpl()),
  peekAccountKey: vi.fn(async () => state.accountKey),
  webAccount: null,
}))
vi.mock('@/lib/serverAccount/backupStore', () => ({
  useBackupState: { setState: vi.fn() },
}))
vi.mock('@/lib/confirmSensitive', () => ({
  withStepUp: vi.fn((action: string, op: () => Promise<unknown>) =>
    state.withStepUpImpl(action, op)
  ),
}))
vi.mock('@/lib/syncTransport', () => ({
  syncTransport: vi.fn(() => ({
    isAvailable: () => false,
    deleteAll: vi.fn(async () => undefined),
    deleteAllBinaries: vi.fn(async () => undefined),
  })),
}))
vi.mock('@/lib/webStorage/boot', () => ({
  clearAllWebData: vi.fn(async () => undefined),
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: {
    getState: () => ({ set: vi.fn() }),
  },
}))

const { deleteAccountAndAllData } = await import('./deleteAccountAndData')
const { buddiesEngine } = await import('@/features/buddies/lib/buddiesService')
const { clearLocalServerAccountState, deleteServerAccount } = await import(
  '@/lib/serverAccount'
)
const { resetLocalData } = await import('@/app/dev-harness/resetLocalData')

beforeEach(() => {
  state.order = []
  state.accountKey = new Uint8Array(32).fill(7)
  state.keyChangeUnfinished = false
  state.sessionSnapshot = { sessionId: 'sess-1' }
  state.withStepUpImpl = async (_action, op) => op()
  state.deleteServerAccountImpl = async () => {
    state.order.push('deleteServerAccount')
  }
  state.leaveSharedSpacesImpl = async () => {
    state.order.push('leaveSharedSpaces')
  }
  vi.clearAllMocks()
})

describe('deleteAccountAndAllData', () => {
  it('does not leave shared spaces when step-up confirmation is cancelled', async () => {
    state.withStepUpImpl = async () => {
      throw new StepUpNotConfirmedError('cancelled')
    }

    const result = await deleteAccountAndAllData()

    expect(result).toEqual({ ok: false, reason: 'cancelled' })
    expect(buddiesEngine.leaveSharedSpacesForDeletion).not.toHaveBeenCalled()
    expect(resetLocalData).not.toHaveBeenCalled()
    expect(clearLocalServerAccountState).not.toHaveBeenCalled()
  })

  it('does not leave shared spaces when server account deletion fails transiently', async () => {
    state.deleteServerAccountImpl = async () => {
      throw new HttpError('server', 500, 'internal')
    }

    const result = await deleteAccountAndAllData()

    expect(result).toEqual({ ok: false, reason: 'server_failed' })
    expect(buddiesEngine.leaveSharedSpacesForDeletion).not.toHaveBeenCalled()
    expect(resetLocalData).not.toHaveBeenCalled()
    expect(clearLocalServerAccountState).not.toHaveBeenCalled()
  })

  it('leaves shared spaces only after server deletion succeeds and before clearing local state', async () => {
    const result = await deleteAccountAndAllData()

    expect(result).toEqual({ ok: true })
    expect(deleteServerAccount).toHaveBeenCalledTimes(1)
    expect(state.order).toEqual([
      'deleteServerAccount',
      'leaveSharedSpaces',
      'resetLocalData',
      'clearLocalServerAccountState',
    ])
  })

  it('proceeds with leaving shared spaces and local wipe when server account is already gone', async () => {
    state.deleteServerAccountImpl = async () => {
      state.order.push('deleteServerAccount')
      throw new HttpError('client', 404, 'unknown_account')
    }

    const result = await deleteAccountAndAllData()

    expect(result).toEqual({ ok: true })
    expect(buddiesEngine.leaveSharedSpacesForDeletion).toHaveBeenCalledTimes(1)
    expect(resetLocalData).toHaveBeenCalledTimes(1)
    expect(clearLocalServerAccountState).toHaveBeenCalledTimes(1)
  })

  it('deletes a reopened server account if leaving shared spaces triggers session reopen', async () => {
    state.leaveSharedSpacesImpl = async () => {
      state.order.push('leaveSharedSpaces')
      state.sessionSnapshot = { sessionId: 'sess-2' }
    }

    const result = await deleteAccountAndAllData()

    expect(result).toEqual({ ok: true })
    expect(deleteServerAccount).toHaveBeenCalledTimes(2)
    expect(state.order).toEqual([
      'deleteServerAccount',
      'leaveSharedSpaces',
      'deleteServerAccount',
      'resetLocalData',
      'clearLocalServerAccountState',
    ])
  })

  it('stops before deleting or leaving shared spaces when a key change is unfinished', async () => {
    state.keyChangeUnfinished = true

    const result = await deleteAccountAndAllData()

    expect(result).toEqual({ ok: false, reason: 'key_change_unfinished' })
    expect(deleteServerAccount).not.toHaveBeenCalled()
    expect(buddiesEngine.leaveSharedSpacesForDeletion).not.toHaveBeenCalled()
  })
})
