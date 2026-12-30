import SegmentedControl from '@/components/ui/SegmentedControl'
import i18n from '@/lib/locales'

export type ScheduleView = 'year' | 'month' | 'day'

export default function ScheduleViewToggle({
  value,
  onChange,
}: {
  value: ScheduleView
  onChange: (view: ScheduleView) => void
}) {
  return (
    <SegmentedControl<ScheduleView>
      value={value}
      onChange={onChange}
      options={[
        { key: 'day', label: i18n.t('schedule_day') },
        { key: 'month', label: i18n.t('month') },
        { key: 'year', label: i18n.t('year') },
      ]}
    />
  )
}
