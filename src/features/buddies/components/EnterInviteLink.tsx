import { useState } from 'react'
import { View } from 'react-native'
import ActionButton from '@/components/ui/ActionButton'
import Text from '@/components/ui/MyText'
import TextInput from '@/components/ui/TextInput'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import {
  buildInviteLink,
  parseInviteSecret,
} from '@/features/buddies/lib/inviteLink'

export default function EnterInviteLink({
  onSubmit,
}: {
  onSubmit: (link: string) => void
}) {
  const theme = useTheme()
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)

  const submit = () => {
    if (!value.trim()) return
    const secret = parseInviteSecret(value)
    if (secret) {
      onSubmit(buildInviteLink(secret))
      return
    }
    setInvalid(true)
  }

  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: theme.colors.textAlt }}>
        {i18n.t('buddies_enterInviteLink_description')}
      </Text>
      <TextInput
        autoFocus
        autoFocusNative
        value={value}
        onChangeText={(text) => {
          setValue(text)
          setInvalid(false)
        }}
        textAlign='start'
        accessibilityLabel={i18n.t('buddies_enterInviteLink')}
        autoCapitalize='none'
        autoCorrect={false}
        clearButtonMode='while-editing'
        invalid={invalid}
        returnKeyType='go'
        onSubmitEditing={submit}
        testID='enter-invite-link-input'
      />
      {invalid && (
        <Text
          accessibilityLiveRegion='polite'
          testID='enter-invite-link-invalid'
          style={{ fontSize: theme.fontSize('sm'), color: theme.colors.error }}
        >
          {i18n.t('buddies_invalidLink')}
        </Text>
      )}
      <ActionButton
        onPress={submit}
        disabled={!value.trim()}
        testID='enter-invite-link-submit'
      >
        {i18n.t('buddies_openInvite')}
      </ActionButton>
    </View>
  )
}
