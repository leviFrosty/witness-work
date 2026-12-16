import i18n from '@/lib/locales'

import InputRowSelect from '@/components/ui/inputs/InputRowSelect'
import { SelectData } from '@/components/ui/Select'
import { ReportExportMethod, usePreferences } from '@/stores/preferences'
import { useShallow } from 'zustand/react/shallow'

export const exportMethodSelectionOptions: SelectData<ReportExportMethod> = [
  {
    label: i18n.t('copyToClipboard'),
    value: 'copy',
  },
  {
    label: i18n.t('share'),
    value: 'share',
  },
  {
    label: i18n.t('hourglass'),
    value: 'hourglass',
  },
  {
    label: i18n.t('nwPublisher'),
    value: 'nwpublisher',
  },
]

const DefaultExportMethodSelector = ({
  lastInSection,
  description,
}: {
  lastInSection?: boolean
  description?: string
}) => {
  const { defaultExportMethod, set } = usePreferences(
    useShallow((s) => ({
      defaultExportMethod: s.defaultExportMethod,
      set: s.set,
    }))
  )

  return (
    <InputRowSelect
      selectProps={{
        data: exportMethodSelectionOptions,
        onChange: ({ value }) => {
          set({ defaultExportMethod: value })
        },
        value: defaultExportMethod,
      }}
      label={i18n.t('defaultExportMethod')}
      description={description}
      lastInSection={lastInSection}
    />
  )
}
export default DefaultExportMethodSelector
