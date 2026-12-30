import { useNavigation } from '@react-navigation/native'
import ContactDetailsContent from '@/features/contacts/components/ContactDetailsContent'
import type { RootStackNavigation } from '@/types/rootStack'

export default function MapContactDetailPane({
  contactId,
  onClose,
}: {
  contactId: string
  onClose: () => void
}) {
  const navigation = useNavigation<RootStackNavigation>()
  return (
    <ContactDetailsContent
      key={contactId}
      id={contactId}
      navigation={navigation}
      embedded
      onBackToMapList={onClose}
    />
  )
}
