import { isLabOn, useLab } from '@/lib/labs'
import { hasCapability } from '@/lib/platformCapabilities'
import { usePreferences } from '@/stores/preferences'
import { PhoneContacts } from '../../../../modules/phone-contacts'

export const supportsPhoneContacts = () =>
  hasCapability('phoneContacts') && !!PhoneContacts?.isSupported()

export function canImportPhoneContacts() {
  return (
    !usePreferences.getState().dataProtectionMode &&
    isLabOn('phoneContacts') &&
    supportsPhoneContacts()
  )
}

export function usePhoneContactsAvailable() {
  const enabled = useLab('phoneContacts')
  const protectedMode = usePreferences((s) => s.dataProtectionMode)
  return enabled && !protectedMode && supportsPhoneContacts()
}
