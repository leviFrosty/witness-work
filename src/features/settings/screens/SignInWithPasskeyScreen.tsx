import { useEffect, useRef, useState } from 'react'
import { ScrollView } from 'react-native'
import {
  type RouteProp,
  useNavigation,
  useRoute,
} from '@react-navigation/native'
import { CircleCheckBig as CircleCheckIcon } from 'lucide-react-native'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Wrapper from '@/components/ui/layout/Wrapper'
import { useKeyChangeStatus } from '@/app/account/keyChange/status'
import i18n from '@/lib/locales'
import type { RootStackNavigation, RootStackParamList } from '@/types/rootStack'
import HandoffStatus from '@/features/settings/components/account/handoff/HandoffStatus'
import SignedInStatus from '@/features/settings/components/account/handoff/SignedInStatus'
import PasskeySignInCantUnlock from '@/features/settings/components/account/passkeySignIn/PasskeySignInCantUnlock'
import PasskeySignInChoices from '@/features/settings/components/account/passkeySignIn/PasskeySignInChoices'
import useAttestationSupport from '@/features/settings/hooks/useAttestationSupport'
import usePasskeySignIn from '@/features/settings/hooks/usePasskeySignIn'
import {
  SignInGuardStatus,
  SignInRecoveryKeySheet,
} from '@/features/settings/screens/signInShared'

const OPEN_AFTER_MS = 400

const SignInWithPasskeyScreen = () => {
  const navigation = useNavigation<RootStackNavigation>()
  const route =
    useRoute<RouteProp<RootStackParamList, 'Sign In With Passkey'>>()
  const entry = route.params?.entry ?? 'settings'
  const support = useAttestationSupport()
  const unverifiable = support === 'unsupported'

  const keyChangeStage = useKeyChangeStatus((status) => status.stage)
  const blocked = unverifiable || keyChangeStage !== null
  const { outcome, start, back } = usePasskeySignIn(entry)
  const [recovering, setRecovering] = useState(false)

  const opened = useRef(false)
  useEffect(() => {
    if (opened.current || support === null || blocked) return
    const timer = setTimeout(() => {
      opened.current = true
      void start()
    }, OPEN_AFTER_MS)
    return () => clearTimeout(timer)
  }, [support, blocked, start])

  const otherPhone = () => navigation.replace('Sign In With QR Code', { entry })
  const recoveryKey = () => setRecovering(true)

  const content = () => {
    const unverified =
      unverifiable ||
      (typeof outcome === 'object' &&
        outcome.status === 'failed' &&
        outcome.reason === 'unverified')
    if (unverified || keyChangeStage !== null)
      return (
        <SignInGuardStatus
          unverified={unverified}
          keyChangeStage={keyChangeStage}
          onDone={() => navigation.goBack()}
          testIDPrefix='passkey-sign-in'
        />
      )
    if (outcome === 'running' || support === null)
      return (
        <HandoffStatus
          loading
          body={i18n.t('handoff_signingIn')}
          testID='passkey-sign-in-running'
        />
      )
    if (outcome === 'choices' || outcome.status === 'failed')
      return (
        <PasskeySignInChoices
          onPasskey={() => void start()}
          onOtherPhone={otherPhone}
          onRecoveryKey={recoveryKey}
        />
      )
    switch (outcome.status) {
      case 'done':
        return (
          <SignedInStatus
            restore={outcome.restore}
            rejoined={outcome.rejoined}
            via='passkey'
            onboarding={entry === 'onboarding'}
            onDone={() => navigation.goBack()}
          />
        )
      case 'alreadyHere':
        return (
          <HandoffStatus
            icon={CircleCheckIcon}
            tone='success'
            title={i18n.t('passkeySignIn_alreadyTitle')}
            body={i18n.t('passkeySignIn_alreadyBody')}
            detail={i18n.t(
              outcome.unlocks
                ? 'passkeys_addedCanUnlockMessage'
                : outcome.prf
                  ? 'passkeySignIn_alreadyNotSaved'
                  : 'passkeys_whyNoPrf'
            )}
            primary={{
              label: i18n.t('done'),
              onPress: () => navigation.goBack(),
              testID: 'passkey-sign-in-already-done',
            }}
            testID='passkey-sign-in-already'
          />
        )
      case 'cantUnlock':
        return (
          <PasskeySignInCantUnlock
            prf={outcome.prf}
            onOtherPhone={otherPhone}
            onRecoveryKey={recoveryKey}
            onTryAgain={() => void start()}
          />
        )
      case 'declined':
        return (
          <HandoffStatus
            title={i18n.t('handoff_replaceDeclinedTitle')}
            body={i18n.t('handoff_replaceDeclinedBody')}
            primary={{
              label: i18n.t('handoff_tryAgain'),
              onPress: back,
              testID: 'passkey-sign-in-declined-back',
            }}
            testID='passkey-sign-in-declined'
          />
        )
      default:
        return null
    }
  }

  return (
    <Wrapper insets='bottom' style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: 24,
          paddingBottom: 40,
        }}
      >
        <ContentColumn>{content()}</ContentColumn>
      </ScrollView>
      <SignInRecoveryKeySheet
        open={recovering}
        onClose={() => setRecovering(false)}
        onDone={() => navigation.goBack()}
      />
    </Wrapper>
  )
}

export default SignInWithPasskeyScreen
