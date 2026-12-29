import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { alignText } from '@/lib/direction'
import i18n from '@/lib/locales'
import PhoneContactImport from './PhoneContactImport'

export default function ChooseFromContacts({
  onSaved,
}: {
  onSaved: () => void
}) {
  const theme = useTheme()
  return (
    <PhoneContactImport source='add_contact' onSaved={onSaved}>
      {(pick) => (
        <Button
          testID='choose-from-contacts'
          onPress={pick}
          style={{
            minHeight: 48,
            flexShrink: 1,
            justifyContent: 'center',
          }}
        >
          <Text
            style={{
              fontSize: 13,
              color: theme.colors.textAlt,
              textDecorationLine: 'underline',
              textAlign: alignText('end'),
            }}
          >
            {i18n.t('phoneContacts_choose')}
          </Text>
        </Button>
      )}
    </PhoneContactImport>
  )
}
