import { afterEach, describe, expect, it, vi } from 'vitest'
import useImportAvailable from './useImportAvailable'
import { canImportPhoneContacts } from '@/features/contacts/hooks/usePhoneContactsAvailable'

const state = vi.hoisted(() => ({
  lab: true,
  supported: true,
  dataProtectionMode: false,
  native: true,
  scribe: 'hidden',
}))
vi.mock('@/features/mytime-import/lib/readMytimeDb', () => ({
  canReadMytimeDb: false,
}))
vi.mock('@/features/scribe', () => ({
  useScribeAvailability: () => ({ status: state.scribe }),
}))
vi.mock('@/lib/platformCapabilities', () => ({
  hasCapability: () => state.native,
}))
vi.mock('@/lib/labs', () => ({
  useLab: () => state.lab,
  isLabOn: () => state.lab,
}))
vi.mock('../../../../modules/phone-contacts', () => ({
  PhoneContacts: { isSupported: () => state.supported },
}))
vi.mock('@/stores/preferences', () => ({
  usePreferences: Object.assign(
    (select: (s: typeof state) => boolean) => select(state),
    { getState: () => state }
  ),
}))

afterEach(() =>
  Object.assign(state, {
    lab: true,
    supported: true,
    dataProtectionMode: false,
    native: true,
    scribe: 'hidden',
  })
)

describe('onboarding import step', () => {
  it('offers phone contacts with no MyTime or Scribe', () => {
    expect(useImportAvailable()).toBe(true)
    expect(canImportPhoneContacts()).toBe(true)
  })
  it.each([
    { lab: false },
    { supported: false },
    { dataProtectionMode: true },
    { native: false },
  ])('hides the picker and skips an empty step for %o', (override) => {
    Object.assign(state, override)
    expect(useImportAvailable()).toBe(false)
    expect(canImportPhoneContacts()).toBe(false)
    state.scribe = 'available'
    expect(useImportAvailable()).toBe(true)
  })
})
