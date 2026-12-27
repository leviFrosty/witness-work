import { useState } from 'react'
import { Alert, Platform, View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import * as Clipboard from 'expo-clipboard'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import TextInput from '@/components/ui/TextInput'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { RootStackNavigation } from '@/types/rootStack'
import {
  buildInviteLink,
  parseInviteSecret,
} from '@/features/buddies/lib/inviteLink'
import { occupiedBuddySpots } from '@/features/buddies/lib/state'
import { useBuddyLimits } from '@/features/buddies/lib/currentBuddyLimits'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

function InviteLinkForm({ onSubmit }: { onSubmit: (link: string) => void }) {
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
    <View style={{ padding: 20, gap: 12 }}>
      <Text
        accessibilityRole='header'
        style={{ fontSize: theme.fontSize('lg'), fontFamily: theme.fonts.bold }}
      >
        {i18n.t('buddies_enterInviteLink')}
      </Text>
      <Text style={{ color: theme.colors.textAlt }}>
        {i18n.t('buddies_enterInviteLink_description')}
      </Text>
      <TextInput
        autoFocus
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

export default function EnterInviteLink() {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const { maxBuddies } = useBuddyLimits()
  const full = useBuddies((state) => occupiedBuddySpots(state) >= maxBuddies)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [sheetKey, setSheetKey] = useState(0)
  if (full) return null

  const open = (link: string) => navigation.navigate('Buddy Invite', { link })

  const paste = async () => {
    let text = ''
    try {
      text = await Clipboard.getStringAsync()
    } catch {}
    const secret = parseInviteSecret(text)
    if (secret) open(buildInviteLink(secret))
    else
      Alert.alert(
        i18n.t('buddies_enterInviteLink'),
        i18n.t('buddies_pasteInviteLinkHintAndroid')
      )
  }

  const prompt = () =>
    Alert.prompt(
      i18n.t('buddies_enterInviteLink'),
      i18n.t('buddies_enterInviteLink_description'),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('buddies_openInvite'),
          onPress: (value?: string) => {
            const secret = parseInviteSecret(value ?? '')
            if (secret) open(buildInviteLink(secret))
            else
              Alert.alert(
                i18n.t('buddies_enterInviteLink'),
                i18n.t('buddies_invalidLink')
              )
          },
        },
      ],
      'plain-text'
    )

  const openSheet = () => {
    setSheetKey((n) => n + 1)
    setSheetOpen(true)
  }

  const onPress = Platform.select({
    ios: prompt,
    android: () => void paste(),
    web: openSheet,
    default: openSheet,
  })

  const usesSheet = Platform.select({
    ios: false,
    android: false,
    web: true,
    default: true,
  })

  return (
    <>
      <Button
        onPress={onPress}
        style={{ alignSelf: 'flex-start', marginTop: -14 }}
      >
        <Text style={{ color: theme.colors.textAlt }}>
          {i18n.t('buddies_haveInvite')}{' '}
          <Text style={{ color: theme.colors.accent }}>
            {i18n.t('buddies_enterInviteLink')}
          </Text>
        </Text>
      </Button>
      {usesSheet && (
        <Sheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          backgroundColor={theme.colors.card}
          accessibilityLabel={i18n.t('buddies_enterInviteLink')}
          testID='enter-invite-link-sheet'
        >
          <InviteLinkForm
            key={sheetKey}
            onSubmit={(link) => {
              setSheetOpen(false)
              open(link)
            }}
          />
        </Sheet>
      )}
    </>
  )
}
