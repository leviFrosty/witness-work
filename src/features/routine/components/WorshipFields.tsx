import InputRowSelect from '@/components/ui/inputs/InputRowSelect'
import i18n from '@/lib/locales'
import {
  anyDayOptions,
  fromOption,
  NO_DAY,
} from '@/features/routine/lib/weekdays'

export default function WorshipFields({
  day,
  onDayChange,
  indented,
  lastInSection,
}: {
  day: number | null
  onDayChange: (day: number | null) => void
  indented?: boolean
  lastInSection?: boolean
}) {
  return (
    <InputRowSelect
      indented={indented}
      label={i18n.t('routine.settings.worshipDay')}
      lastInSection={lastInSection}
      selectProps={{
        data: anyDayOptions(),
        value: day ?? NO_DAY,
        onChange: ({ value }) => onDayChange(fromOption(value)),
      }}
    />
  )
}
