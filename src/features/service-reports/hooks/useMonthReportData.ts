import { usePreferences } from '@/stores/preferences'
import { useShallow } from 'zustand/react/shallow'
import useServiceReport from '@/stores/serviceReport'
import useCategories from '@/stores/categories'
import useConversations from '@/stores/conversationStore'
import useContacts from '@/stores/contactsStore'
import usePublisher from '@/hooks/usePublisher'
import {
  buildMonthReportData,
  type MonthReportData,
} from '@/features/service-reports/lib/monthReportData'

export type { MonthReportData } from '@/features/service-reports/lib/monthReportData'

const useMonthReportData = (
  month: number | undefined,
  year: number | undefined
): MonthReportData => {
  const {
    overrideCreditLimit,
    customCreditLimitHours,
    reportsFullCredit,
    reportCommentOverrides,
  } = usePreferences(
    useShallow((s) => ({
      overrideCreditLimit: s.overrideCreditLimit,
      customCreditLimitHours: s.customCreditLimitHours,
      reportsFullCredit: s.reportsFullCredit,
      reportCommentOverrides: s.reportCommentOverrides,
    }))
  )

  const { type: publisher, entryMode } = usePublisher(
    month !== undefined && year !== undefined ? { month, year } : undefined
  )
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const categories = useCategories((s) => s.categories)
  const conversations = useConversations((s) => s.conversations)
  const contacts = useContacts((s) => s.contacts)

  return buildMonthReportData({
    month,
    year,
    publisher,
    entryMode,
    serviceReports,
    categories,
    contacts,
    conversations,
    overrideCreditLimit,
    customCreditLimitHours,
    reportsFullCredit,
    reportCommentOverrides,
  })
}

export default useMonthReportData
