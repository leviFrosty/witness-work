import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toB64u } from '@/features/buddies/lib/bytes'
import type {
  LegacyBuddyAlertContext,
  V2BuddyAlertContext,
} from '@/features/buddies/lib/pushAlerts'

const {
  alertContextMock,
  loadIdentityMock,
  setAlertContextMock,
  isAlertContextAvailableMock,
  buddiesState,
} = vi.hoisted(() => ({
  alertContextMock: vi.fn<() => unknown>(),
  loadIdentityMock: vi.fn(async () => undefined),
  setAlertContextMock: vi.fn(),
  isAlertContextAvailableMock: vi.fn(() => true),
  buddiesState: {
    registeredInboxId: 'AAAAAAAAAAAAAAAAAAAAAA' as string | null,
    notificationsEnabled: true,
  },
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
}))
vi.mock('../../../modules/buddies-keychain', () => ({
  isAlertContextAvailable: isAlertContextAvailableMock,
  setAlertContext: setAlertContextMock,
}))
vi.mock('@/constants/apis', () => ({
  default: { buddies: 'https://relay.example' },
}))
vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: {
    alertContext: alertContextMock,
    loadIdentity: loadIdentityMock,
  },
}))
vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: {
    getState: () => buddiesState,
    subscribe: vi.fn(() => vi.fn()),
  },
}))
vi.mock('@/lib/dates', () => ({
  activeDateConventions: () => ({ dayFirst: false, clock24: false }),
}))
vi.mock('@/lib/locales', () => ({
  _i18n: { locale: 'en-us' },
}))
vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}))
vi.mock('@/stores/contactsStore', () => ({
  default: { subscribe: vi.fn(() => vi.fn()) },
}))
vi.mock('@/stores/conversationStore', () => ({
  default: { subscribe: vi.fn(() => vi.fn()) },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: { subscribe: vi.fn(() => vi.fn()) },
}))
vi.mock('@/stores/serviceReport', () => ({
  default: { subscribe: vi.fn(() => vi.fn()) },
}))

const { buddiesAlertSnapshot, writeBuddiesAlertContext } = await import(
  '@/app/buddies/buddiesAlertContext'
)

const counting = (length: number, start: number) =>
  Uint8Array.from({ length }, (_, index) => (start + index) & 0xff)

const validLegacyContext = (): LegacyBuddyAlertContext => ({
  v: 1,
  inboxId: toB64u(counting(16, 0x10)),
  ownerSeed: toB64u(counting(32, 0x20)),
  buddies: [
    {
      slot: toB64u(counting(16, 0x30)),
      key: toB64u(counting(32, 0x40)),
      name: 'Anna',
    },
  ],
  invites: [],
  myShares: {},
  badgeAlerts: true,
  joinAlerts: true,
  catalog: { order: ['yearRound'], oneTime: [] },
})

const validV2Context = (): V2BuddyAlertContext => ({
  ...validLegacyContext(),
  protocolVersion: 2,
  accountId: toB64u(counting(16, 0x50)),
  keyEpoch: 0,
  keyGeneration: 1,
  ownerSeed: toB64u(counting(32, 0x60)),
})

beforeEach(() => {
  vi.clearAllMocks()
  buddiesState.registeredInboxId = 'AAAAAAAAAAAAAAAAAAAAAA'
  buddiesState.notificationsEnabled = true
  isAlertContextAvailableMock.mockReturnValue(true)
})

describe('buddiesAlertSnapshot', () => {
  it('serializes a valid legacy v1 context with relay and display metadata', () => {
    const context = validLegacyContext()
    alertContextMock.mockReturnValue(context)

    const snapshot = buddiesAlertSnapshot()
    expect(typeof snapshot).toBe('string')
    expect(JSON.parse(snapshot!)).toEqual({
      ...context,
      relay: 'https://relay.example',
      display: { language: 'en-us', dayFirst: false, clock24: false },
    })
  })

  it('serializes a valid dormant v2 version-tagged context with dedicated owner seed', () => {
    const context = validV2Context()
    alertContextMock.mockReturnValue(context)

    const snapshot = buddiesAlertSnapshot()
    expect(typeof snapshot).toBe('string')
    const parsed = JSON.parse(snapshot!)
    expect(parsed).toEqual({
      ...context,
      relay: 'https://relay.example',
      display: { language: 'en-us', dayFirst: false, clock24: false },
    })
    expect(parsed.protocolVersion).toBe(2)
    expect(parsed.accountId).toBe(context.accountId)
    expect(parsed.keyEpoch).toBe(0)
    expect(parsed.keyGeneration).toBe(1)
  })

  it('fails closed to null when context is ambiguous, malformed, or leaks account/root keys', () => {
    alertContextMock.mockReturnValue({
      ...validLegacyContext(),
      accountId: toB64u(counting(16, 0x50)),
    })
    expect(buddiesAlertSnapshot()).toBeNull()

    alertContextMock.mockReturnValue({
      ...validV2Context(),
      rootSeed: toB64u(counting(32, 0xaa)),
    })
    expect(buddiesAlertSnapshot()).toBeNull()

    alertContextMock.mockReturnValue({
      ...validV2Context(),
      accountPrivateKey: toB64u(counting(32, 0xbb)),
    })
    expect(buddiesAlertSnapshot()).toBeNull()

    alertContextMock.mockReturnValue({
      ...validV2Context(),
      protocolVersion: 3,
    })
    expect(buddiesAlertSnapshot()).toBeNull()
  })

  it('clears keychain alert context when validation fails closed', () => {
    alertContextMock.mockReturnValue(validLegacyContext())
    writeBuddiesAlertContext()
    expect(setAlertContextMock).toHaveBeenCalledTimes(1)
    expect(typeof setAlertContextMock.mock.calls[0][0]).toBe('string')

    alertContextMock.mockReturnValue({
      ...validV2Context(),
      keyGeneration: 0,
    })
    writeBuddiesAlertContext()
    expect(setAlertContextMock).toHaveBeenCalledTimes(2)
    expect(setAlertContextMock.mock.calls[1][0]).toBeNull()
  })
})
