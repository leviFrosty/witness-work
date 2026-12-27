import { expect, it, vi } from 'vitest'

vi.mock('@/constants/apis', () => ({
  default: { accounts: 'https://api.test' },
}))
vi.mock('@/lib/serverAccount', () => ({
  accountSessions: { request: vi.fn() },
  isThisDeviceSession: () => false,
  checkInstall: async () => 'same',
}))

import { isTooOldForKeyChange } from './accountDevices'

const ME = 'AAAAAAAAAAAAAAAAAAAAAA'
const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB'

const device = (sessionId: string, current: boolean, appVersion?: string) => ({
  sessionId,
  platform: 'ios' as const,
  device: null,
  current,
  createdAt: 1,
  lastActiveAt: 2,
  expiresAt: 3,
  appVersion: appVersion ?? null,
})

it('marks other devices too old to rejoin after a key change', () => {
  expect(isTooOldForKeyChange(device(ME, true, '1.40.0'))).toBe(false)
  expect(isTooOldForKeyChange(device(OTHER, false, '1.47.0'))).toBe(false)
  expect(isTooOldForKeyChange(device(OTHER, false, '1.46.9'))).toBe(true)
  expect(isTooOldForKeyChange(device(OTHER, false))).toBe(true)
  expect(isTooOldForKeyChange(device(OTHER, false, '2.0.0'))).toBe(false)
})
