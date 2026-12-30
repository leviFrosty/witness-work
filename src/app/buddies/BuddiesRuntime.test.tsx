import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  mocks,
  contactsStore,
  conversationsStore,
  serviceReportStore,
  profileStore,
  petStore,
  preferencesStore,
  supporterStore,
  buddiesStore,
  sessionStore,
  diagnosticsStore,
  trayStore,
  traySyncStore,
} = vi.hoisted(() => {
  type Listener<T> = (state: T, previous: T) => void

  function makeStore<T>(initial: T) {
    let current = initial
    const listeners = new Set<Listener<T>>()
    return Object.assign(
      <U,>(select?: (state: T) => U) => (select ? select(current) : current),
      {
        getState: () => current,
        setState: (next: Partial<T>) => {
          const previous = current
          current = { ...current, ...next }
          for (const listener of [...listeners]) listener(current, previous)
        },
        subscribe: (listener: Listener<T>) => {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
        reset: (value: T) => {
          current = value
          listeners.clear()
        },
      }
    )
  }

  return {
    mocks: {
      enabled: true,
      backgroundListeners: new Set<() => void>(),
      foregroundListeners: new Set<() => void>(),
      publishCards: vi.fn(async () => {}),
      publishShares: vi.fn(async () => {}),
      deliverReplies: vi.fn(async () => {}),
      sendHeldReplies: vi.fn(async () => {}),
      sync: vi.fn(async () => {}),
      expire: vi.fn(),
      openLive: vi.fn(),
      adoptShares: vi.fn(),
      replyToShare: vi.fn(async () => {}),
      dropBadgeAnnouncements: vi.fn(),
      refreshBuddyAvatarThumbnail: vi.fn(async () => false),
      liveStart: vi.fn(),
      liveStop: vi.fn(),
      liveReconnect: vi.fn(),
      livePing: vi.fn(),
    },
    contactsStore: makeStore({ contacts: [] as Array<{ id: string }> }),
    conversationsStore: makeStore({
      conversations: [] as unknown[],
      updateConversation: vi.fn(),
    }),
    serviceReportStore: makeStore({
      dayPlans: [] as unknown[],
      recurringPlans: [] as unknown[],
      deletedDayPlans: [] as Array<{ id: string }>,
      serviceReports: {} as Record<string, unknown>,
      addDayPlan: vi.fn(),
      updateDayPlan: vi.fn(),
      deleteDayPlan: vi.fn(),
    }),
    profileStore: makeStore({ name: 'Anna', avatar: null as string | null }),
    petStore: makeStore({ pet: null as unknown, room: null as unknown }),
    preferencesStore: makeStore({
      role: 'publisher',
      roleHistory: [],
      tenureStartDate: null,
      earnedBadges: [],
      showBadges: true,
      showStreaks: true,
      dataProtectionMode: 'standard',
      iCloudSyncEnabled: false,
      lastiCloudPulledAt: null,
      cloudSyncEntitled: false,
    }),
    supporterStore: makeStore({ isSupporter: false }),
    buddiesStore: makeStore({
      registeredInboxId: 'inbox-1' as string | null,
      syncSeq: 0,
      buddies: [] as unknown[],
      incomingShares: {} as Record<string, unknown>,
      notifications: [] as Array<{ id: string; read: boolean }>,
      joinRequestNotifications: true,
      alertOverrides: {},
      badgeNotifications: true,
    }),
    sessionStore: makeStore({
      running: false,
      relayDisabled: false,
      accountSuspended: false,
    }),
    diagnosticsStore: makeStore({ controls: null as unknown }),
    trayStore: makeStore({ open: false }),
    traySyncStore: makeStore({ failedAt: null as number | null }),
  }
})

vi.mock('react-native', () => ({
  AppState: { currentState: 'active' },
  Platform: { OS: 'ios' },
}))
vi.mock('expo-notifications', () => ({
  addPushTokenListener: () => ({ remove: vi.fn() }),
  addNotificationReceivedListener: () => ({ remove: vi.fn() }),
}))
vi.mock('@/lib/appLifecycle', () => ({
  addBackgroundListener: (fn: () => void) => {
    mocks.backgroundListeners.add(fn)
    return {
      remove: () => {
        mocks.backgroundListeners.delete(fn)
      },
    }
  },
  addForegroundListener: (fn: () => void) => {
    mocks.foregroundListeners.add(fn)
    return {
      remove: () => {
        mocks.foregroundListeners.delete(fn)
      },
    }
  },
}))
vi.mock('@/features/pet/lib/walletNow', () => ({ hatGrowthNow: vi.fn() }))
vi.mock('@/lib/remoteDataMutation', () => ({
  isApplyingRemoteData: () => false,
}))
vi.mock('@/app/buddies/buddiesAlertContext', () => ({
  useBuddiesAlertContext: vi.fn(),
}))
vi.mock('@/app/buddies/buddiesAlertOutcomes', () => ({
  reportAlertOutcomes: vi.fn(),
}))
vi.mock('@/app/buddies/joinBuddiesHere', () => ({
  joinBuddiesHere: vi.fn(async () => {}),
}))
vi.mock('@/app/buddies/buddiesPushAlerts', () => ({
  postBuddiesAlert: vi.fn(async () => {}),
  remoteMessageData: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }))
vi.mock('@/lib/pullToRefresh', () => ({
  onPullToRefresh: () => ({ remove: vi.fn() }),
}))
vi.mock('@/lib/notificationData', () => ({ buddiesPushData: () => null }))
vi.mock('@/stores/contactsStore', () => ({ default: contactsStore }))
vi.mock('@/stores/conversationStore', () => ({ default: conversationsStore }))
vi.mock('@/stores/serviceReport', () => ({ default: serviceReportStore }))
vi.mock('@/stores/profile', () => ({ useProfile: profileStore }))
vi.mock('@/stores/pet', () => ({ usePet: petStore }))
vi.mock('@/stores/preferences', () => ({ usePreferences: preferencesStore }))
vi.mock('@/stores/supporterStatus', () => ({ useSupporter: supporterStore }))
vi.mock('@/features/buddies/hooks/useBuddiesEnabled', () => ({
  default: () => mocks.enabled,
}))
vi.mock('@/features/buddies/hooks/useBuddyNotifications', () => ({
  syncBuddyNotifications: vi.fn(async () => {}),
}))
vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: {
    publishCards: mocks.publishCards,
    publishShares: mocks.publishShares,
    deliverReplies: mocks.deliverReplies,
    sendHeldReplies: mocks.sendHeldReplies,
    sync: mocks.sync,
    expire: mocks.expire,
    openLive: mocks.openLive,
    adoptShares: mocks.adoptShares,
    replyToShare: mocks.replyToShare,
    dropBadgeAnnouncements: mocks.dropBadgeAnnouncements,
  },
  currentBuddyPet: () => null,
  setBuddyHatGrowthSource: vi.fn(),
  currentBuddyStreak: () => null,
  dropRefusedInboxes: vi.fn(),
}))
vi.mock('@/features/buddies/lib/autoSync', () => ({
  startFallbackPoll: () => () => {},
  syncSoon: vi.fn(async () => {}),
}))
vi.mock('@/features/buddies/lib/buddyProfile', () => ({
  refreshBuddyAvatarThumbnail: mocks.refreshBuddyAvatarThumbnail,
}))
vi.mock('@/features/buddies/lib/linkedPlans', () => ({
  forgetBuddiesInData: () => ({ dayPlans: [], visits: [] }),
  reconcileLinkedPlans: () => ({ add: [], update: [], remove: [] }),
  sharesJustAccepted: () => new Set<string>(),
  sharesLeftUnlinked: () => [],
}))
vi.mock('@/features/buddies/lib/liveInbox', () => ({
  createLiveInbox: () => ({
    start: mocks.liveStart,
    stop: mocks.liveStop,
    reconnect: mocks.liveReconnect,
    ping: mocks.livePing,
  }),
}))
vi.mock('@/features/buddies/lib/pushRegistration', () => ({
  registerBuddiesPush: vi.fn(async () => {}),
}))
vi.mock('@/features/buddies/lib/replyDelivery', () => ({
  nextReplyAttempt: () => undefined,
}))
vi.mock('@/features/buddies/lib/shares', () => ({
  shareRecipientsKey: () => '',
  sharedKeys: () => new Set<string>(),
}))
vi.mock('@/features/buddies/lib/shareTiming', () => ({
  hasSharedEventEnded: () => false,
}))
vi.mock('@/features/buddies/lib/state', () => ({
  hasLocalBuddies: (state: { buddies?: { local?: boolean }[] }) =>
    Boolean(state.buddies?.some((b) => b.local === true)),
  incomingShareKey: (from: string, shareId: string) => `${from}:${shareId}`,
}))
vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: buddiesStore,
}))
vi.mock('@/features/buddies/stores/buddiesDiagnostics', () => ({
  recordLiveEvent: vi.fn(),
  useBuddiesDiagnostics: diagnosticsStore,
}))
vi.mock('@/features/buddies/stores/buddiesSession', () => ({
  useBuddiesSession: sessionStore,
}))
vi.mock('@/features/buddies/stores/buddyTraySync', () => ({
  useBuddyTraySync: traySyncStore,
}))
vi.mock('@/features/notifications/stores/notificationsTray', () => ({
  markSeen: vi.fn(),
  useNotificationsTray: trayStore,
}))

import BuddiesRuntime from '@/app/buddies/BuddiesRuntime'

let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.enabled = true
  mocks.backgroundListeners.clear()
  mocks.foregroundListeners.clear()
  mocks.refreshBuddyAvatarThumbnail.mockResolvedValue(false)
  contactsStore.reset({ contacts: [] })
  profileStore.reset({ name: 'Anna', avatar: null })
  buddiesStore.reset({
    registeredInboxId: 'inbox-1',
    syncSeq: 0,
    buddies: [],
    incomingShares: {},
    notifications: [],
    joinRequestNotifications: true,
    alertOverrides: {},
    badgeNotifications: true,
  })
  sessionStore.reset({
    running: false,
    relayDisabled: false,
    accountSuspended: false,
  })
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

describe('BuddiesRuntime', () => {
  it('flushes a pending contact shares update when backgrounding', async () => {
    await act(async () => {
      renderer = create(<BuddiesRuntime />)
    })

    contactsStore.setState({ contacts: [{ id: 'c1' }] })
    expect(mocks.publishShares).not.toHaveBeenCalled()

    for (const listener of mocks.backgroundListeners) listener()

    expect(mocks.publishShares).toHaveBeenCalledTimes(1)
    expect(mocks.deliverReplies).toHaveBeenCalledTimes(1)
    expect(mocks.publishCards).not.toHaveBeenCalled()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(mocks.publishShares).toHaveBeenCalledTimes(1)
  })

  it('publishes cards and shares once when both timers are pending on background', async () => {
    await act(async () => {
      renderer = create(<BuddiesRuntime />)
    })

    profileStore.setState({ name: 'Hannah' })
    contactsStore.setState({ contacts: [{ id: 'c1' }] })

    for (const listener of mocks.backgroundListeners) listener()

    expect(mocks.publishCards).toHaveBeenCalledTimes(1)
    expect(mocks.publishShares).toHaveBeenCalledTimes(1)
    expect(mocks.deliverReplies).toHaveBeenCalledTimes(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(mocks.publishCards).toHaveBeenCalledTimes(1)
    expect(mocks.publishShares).toHaveBeenCalledTimes(1)
  })

  it('does not schedule a publish when initial avatar refresh resolves after cleanup', async () => {
    let finishAvatar = (_changed: boolean) => {}
    mocks.refreshBuddyAvatarThumbnail.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishAvatar = resolve
        })
    )

    await act(async () => {
      renderer = create(<BuddiesRuntime />)
    })

    act(() => renderer?.unmount())
    renderer = undefined

    await act(async () => {
      finishAvatar(true)
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(mocks.publishCards).not.toHaveBeenCalled()
    expect(mocks.publishShares).not.toHaveBeenCalled()
  })

  it('does not schedule a publish when profile avatar refresh resolves after cleanup', async () => {
    let finishAvatar = (_changed: boolean) => {}
    mocks.refreshBuddyAvatarThumbnail
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishAvatar = resolve
          })
      )

    await act(async () => {
      renderer = create(<BuddiesRuntime />)
    })

    profileStore.setState({ avatar: 'file:///new-avatar.jpg' })

    act(() => renderer?.unmount())
    renderer = undefined

    await act(async () => {
      finishAvatar(true)
      await Promise.resolve()
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(mocks.publishCards).not.toHaveBeenCalled()
    expect(mocks.publishShares).not.toHaveBeenCalled()
  })
})
