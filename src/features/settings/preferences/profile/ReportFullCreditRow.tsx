import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import { analytics } from '@/lib/analytics'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'

const ReportFullCreditRow = ({
  lastInSection,
}: {
  lastInSection?: boolean
}) => {
  const reportsFullCredit = usePreferences((s) => s.reportsFullCredit)
  const set = usePreferences((s) => s.set)

  const change = (enabled: boolean) => {
    set({ reportsFullCredit: enabled })
    analytics.capture('report_full_credit_changed', { enabled })
  }

  return (
    <InputRowSwitch
      label={i18n.t('reportFullCredit')}
      info={i18n.t('reportFullCredit_description')}
      value={reportsFullCredit}
      onValueChange={change}
      lastInSection={lastInSection}
    />
  )
}

export default ReportFullCreditRow
