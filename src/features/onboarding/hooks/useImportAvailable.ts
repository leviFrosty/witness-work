import { usePhoneContactsAvailable } from '@/features/contacts/hooks/usePhoneContactsAvailable'
import { canReadMytimeDb } from '@/features/mytime-import/lib/readMytimeDb'
import { useScribeAvailability } from '@/features/scribe'

export default function useImportAvailable(): boolean {
  const scribe = useScribeAvailability()
  const phoneContacts = usePhoneContactsAvailable()
  return phoneContacts || canReadMytimeDb || scribe.status !== 'hidden'
}
