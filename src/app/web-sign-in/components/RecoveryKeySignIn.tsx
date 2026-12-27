import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { KeyRound as KeyRoundIcon } from 'lucide-react-native'
import InlineNotice from '@/components/ui/InlineNotice'
import Text from '@/components/ui/MyText'
import TextInput from '@/components/ui/TextInput'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { WebSignInState } from '@/lib/serverAccount/webSignIn'
import { RECOVERY_KEY_FONT } from '@/features/settings/components/account/recoveryKeyFont'
import { recoveryKeyStatus } from '@/features/settings/components/account/recoveryKeyStatus'
import SecurityCheckField from '@/app/web-sign-in/components/SecurityCheckField'
import SignInButton from '@/app/web-sign-in/components/SignInButton'
import SignInPage from '@/app/web-sign-in/components/SignInPage'
import { signInProblemText } from '@/app/web-sign-in/signInCopy'
import { useWebSignupConfig } from '@/app/web-sign-in/useWebSignupConfig'

export default function RecoveryKeySignIn({
  state,
  needsCheck,
  onSubmit,
  onBack,
  initialKey = '',
}: {
  state: WebSignInState

  needsCheck: boolean

  initialKey?: string
  onSubmit: (accountKey: Uint8Array, turnstileToken: string | null) => void
  onBack: () => void
}) {
  const theme = useTheme()
  const [value, setValue] = useState(initialKey)
  const [token, setToken] = useState<string | null>(null)
  const [resetKey, setResetKey] = useState(0)
  const { config: siteKey, retry: retrySiteKey } = useWebSignupConfig({
    enabled: needsCheck,
  })
  const { parsed, status } = recoveryKeyStatus(
    value,
    i18n.t('webSignIn_recoveryHint')
  )
  const busy = state.busy === 'recovery'
  const problem =
    state.problem?.method === 'recovery'
      ? signInProblemText(state.problem, {
          afterPasskey: state.cantUnlock !== null,
        })
      : null

  const tried = useRef(false)
  useEffect(() => {
    if (busy) tried.current = true
    else if (tried.current && state.problem) {
      tried.current = false
      setResetKey((key) => key + 1)
    }
  }, [busy, state.problem])

  const ready = parsed.ok && (!needsCheck || token !== null)
  const submit = () => {
    if (!parsed.ok || !ready || busy) return
    onSubmit(parsed.accountKey, needsCheck ? token : null)
  }

  return (
    <SignInPage
      title={i18n.t('account_enterTitle')}
      icon={<KeyRoundIcon size={36} color={theme.colors.accent} />}
      onBack={busy ? undefined : onBack}
    >
      <View style={{ gap: 8 }}>
        <TextInput
          autoFocus
          multiline
          surface='screen'
          value={value}
          onChangeText={setValue}
          placeholder={i18n.t('account_enterPlaceholder')}
          accessibilityLabel={i18n.t('account_enterLabel')}
          autoCapitalize='none'
          autoCorrect={false}
          autoComplete='off'
          spellCheck={false}
          invalid={status.tone === 'error'}
          textAlign='start'
          textAlignVertical='top'
          style={{
            minHeight: 88,
            fontFamily: RECOVERY_KEY_FONT,
            fontSize: theme.fontSize('md'),
          }}
          testID='web-sign-in-recovery-input'
        />
        <Text
          accessibilityLiveRegion='polite'
          testID='web-sign-in-recovery-status'
          style={{
            fontSize: theme.fontSize('sm'),
            color:
              status.tone === 'error'
                ? theme.colors.error
                : status.tone === 'ok'
                  ? theme.colors.accent
                  : theme.colors.textAlt,
          }}
        >
          {status.text}
        </Text>
      </View>
      {needsCheck && (
        <SecurityCheckField
          config={siteKey}
          action='web-recovery'
          infoDescription={i18n.t('webSignIn_recoveryCheckInfo')}
          resetKey={resetKey}
          onToken={setToken}
          onRetry={retrySiteKey}
          failedMessage={i18n.t('webSignIn_problemOffline')}
          testID='web-sign-in'
        />
      )}
      {problem && (
        <InlineNotice
          tone='error'
          message={problem}
          style={{ alignSelf: 'stretch' }}
        />
      )}
      <SignInButton
        kind='primary'
        label={i18n.t('webSignIn_recoverySubmit')}
        onPress={submit}
        disabled={!ready}
        loading={busy}
        submitShortcut
        testID='web-sign-in-recovery-submit'
      />
    </SignInPage>
  )
}
