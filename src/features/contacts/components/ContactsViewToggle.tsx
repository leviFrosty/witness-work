import i18n from '@/lib/locales'
import { ContactsView } from '@/types/homeStack'
import SegmentedControl from '@/components/ui/SegmentedControl'

const ContactsViewToggle = ({
  value,
  onChange,
  disabled,
}: {
  value: ContactsView
  onChange: (view: ContactsView) => void
  disabled?: boolean
}) => (
  <SegmentedControl<ContactsView>
    value={value}
    onChange={onChange}
    disabled={disabled}
    options={[
      {
        key: 'list',
        label: i18n.t('contacts_view_list'),
        testID: 'contacts-view-list',
      },
      {
        key: 'map',
        label: i18n.t('map'),
        testID: 'contacts-view-map',
      },
    ]}
  />
)

export default ContactsViewToggle
