import { useShallow } from 'zustand/react/shallow'
import usePublisher from '@/hooks/usePublisher'
import useContacts from '@/stores/contactsStore'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import {
  countLoggedDays,
  isHomeChecklistComplete,
} from '@/features/onboarding/lib/homeChecklist'

export default function useHomeChecklistComplete(): boolean {
  const { showsTimeEntry } = usePublisher()
  const { serviceReports, dayPlans, recurringPlans } = useServiceReport(
    useShallow((s) => ({
      serviceReports: s.serviceReports,
      dayPlans: s.dayPlans,
      recurringPlans: s.recurringPlans,
    }))
  )
  const hasAnyContact = useContacts((s) => s.contacts.length > 0)
  const { homeChecklistAllDoneCelebrated, homeChecklistManualCompletions } =
    usePreferences(
      useShallow((s) => ({
        homeChecklistAllDoneCelebrated: s.homeChecklistAllDoneCelebrated,
        homeChecklistManualCompletions: s.homeChecklistManualCompletions,
      }))
    )
  const loggedDays = countLoggedDays(serviceReports)
  return isHomeChecklistComplete({
    showsTimeEntry,
    hasAnyPlan: dayPlans.length > 0 || recurringPlans.length > 0,
    loggedDays,
    hasAnyContact,
    homeChecklistAllDoneCelebrated,
    homeChecklistManualCompletions,
  })
}
