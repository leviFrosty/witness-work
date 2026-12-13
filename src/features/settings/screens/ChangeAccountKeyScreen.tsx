import { useEffect, useRef, useState } from 'react'
import { Alert, Platform, ScrollView } from 'react-native'
import {
  useNavigation,
  usePreventRemove,
  useRoute,
  type RouteProp,
} from '@react-navigation/native'
import {
  CircleAlert as CircleAlertIcon,
  Clock as ClockIcon,
  WifiOff as WifiOffIcon,
} from 'lucide-react-native'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Wrapper from '@/components/ui/layout/Wrapper'
import HandoffStatus from '@/features/settings/components/account/handoff/HandoffStatus'
import KeyChangeDone, {
  type KeyChangeDonePasskeyPrompt,
} from '@/features/settings/components/account/keyChange/KeyChangeDone'
import KeyChangeIntro from '@/features/settings/components/account/keyChange/KeyChangeIntro'
import KeyChangeNewKey from '@/features/settings/components/account/keyChange/KeyChangeNewKey'
import KeyChangeProgress from '@/features/settings/components/account/keyChange/KeyChangeProgress'
import useDevicesTooOldForKeyChange from '@/features/settings/hooks/useDevicesTooOldForKeyChange'
import useKeyChangeFlow from '@/features/settings/hooks/useKeyChangeFlow'
import { passkeyStepUpAfterChange } from '@/app/account/keyChange'
import { verifiedMatchesNotice } from '@/app/account/keyChange/passkeyNotice'
import { checkKeyChangePasskeys } from '@/app/account/keyChange/passkeyNoticeRuntime'
import { useKeyChangePasskeyNotice } from '@/app/account/keyChange/passkeyNoticeStore'
import { addPasskeyWithToasts as addWebPasskeyWithToasts } from '@/app/web-sign-in/addPasskeyWithToasts'
import { letAnyUnlockWithToasts } from '@/features/settings/components/account/passkeys/passkeyActions'
import type { KeyChangeProblem } from '@/features/settings/lib/keyChangeFlow'
import { analytics } from '@/lib/analytics'
import { formatDateTime } from '@/lib/dates'
import i18n, { type TranslationKey } from '@/lib/locales'
import type { RootStackNavigation, RootStackParamList } from '@/types/rootStack'

const PROBLEM: Record<KeyChangeProblem, TranslationKey> = {
  offline: 'accountKeyChange_problemOffline',
  server: 'accountKeyChange_problemServer',
  mismatch: 'accountKeyChange_problemMismatch',
  sessionTooNew: 'accountKeyChange_problemSessionTooNew',
  noPasskey: 'accountKeyChange_problemNoPasskey',
  stepUpRequired: 'accountKeyChange_problemStepUp',
  unsupported: 'accountKeyChange_problemUnsupported',
}

const FINAL: ReadonlySet<KeyChangeProblem> = new Set([
  'mismatch',
  'sessionTooNew',
  'noPasskey',
  'unsupported',
])

const ChangeAccountKeyScreen = () => {
  const navigation = useNavigation<RootStackNavigation>()
  const route = useRoute<RouteProp<RootStackParamList, 'Change Account Key'>>()
  const entry = route.params?.entry ?? 'settings'
  const { flow, state } = useKeyChangeFlow(entry === 'resume')
  const tooOld = useDevicesTooOldForKeyChange()

  useEffect(() => {
    analytics.capture('account_key_change_opened', { entry })
  }, [entry])

  const busy =
    state.step === 'loading' ||
    state.step === 'preparing' ||
    state.step === 'changing'
  const showingKey = state.step === 'recoveryKey'
  usePreventRemove(busy || showingKey, ({ data }) => {
    if (busy) return
    Alert.alert(
      i18n.t('accountKeyChange_discardTitle'),
      i18n.t('accountKeyChange_leaveBody'),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('accountKeyChange_resumeDiscard'),
          style: 'destructive',
          onPress: () => navigation.dispatch(data.action),
        },
      ]
    )
  })
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !busy && !showingKey })
  }, [navigation, busy, showingKey])

  const params = route.params
  const openedWith = useRef(params)
  useEffect(() => {
    if (openedWith.current === params) return
    openedWith.current = params
    if (flow.restart() && params?.entry === 'resume')
      void flow.resume().catch(() => undefined)
  }, [flow, params])

  const passkeyNotice = useKeyChangePasskeyNotice((s) => s.notice)
  const verifiedPasskeyNotice = useKeyChangePasskeyNotice((s) => s.verified)
  const [passkeyBusy, setPasskeyBusy] = useState(false)
  const [passkeyNotFoundHere, setPasskeyNotFoundHere] = useState(false)
  const isDone = state.step === 'done'
  useEffect(() => {
    if (!isDone) return
    setPasskeyNotFoundHere(false)
    void checkKeyChangePasskeys({ force: true })
  }, [isDone])

  const needsPasskeyAction =
    verifiedPasskeyNotice !== null &&
    verifiedMatchesNotice(verifiedPasskeyNotice, passkeyNotice)

  const passkeyPrompt: KeyChangeDonePasskeyPrompt | null = !needsPasskeyAction
    ? null
    : Platform.OS === 'web'
      ? {
          kind: 'addWeb',
          busy: passkeyBusy,
          onAdd: () => {
            if (passkeyBusy) return
            setPasskeyBusy(true)
            void addWebPasskeyWithToasts({
              source: 'key_change',
              ...(passkeyStepUpAfterChange && {
                stepUp: passkeyStepUpAfterChange(),
              }),
            })
              .then(async (added) => {
                if (!added) return
                const result = await checkKeyChangePasskeys({ force: true })
                if (!result || result.status !== 'needs_unlock')
                  navigation.goBack()
              })
              .finally(() => setPasskeyBusy(false))
          },
        }
      : verifiedPasskeyNotice.canUpdateHere && !passkeyNotFoundHere
        ? {
            kind: 'update',
            busy: passkeyBusy,
            onUpdate: () => {
              if (passkeyBusy) return
              setPasskeyBusy(true)
              void letAnyUnlockWithToasts(
                verifiedPasskeyNotice.credentialIds,
                'key_change'
              )
                .then((result) => {
                  if (result?.status === 'unlocks') {
                    navigation.goBack()
                    return
                  }
                  if (
                    (result?.status === 'failed' &&
                      result.reason === 'no_credentials') ||
                    (result?.status === 'signInOnly' &&
                      result.signInOnly === 'no_prf')
                  )
                    setPasskeyNotFoundHere(true)
                  else void checkKeyChangePasskeys({ force: true })
                })
                .finally(() => setPasskeyBusy(false))
            },
          }
        : {
            kind: 'manage',
            onManage: () => navigation.replace('Account Passkeys'),
          }

  const done = {
    label: i18n.t('done'),
    onPress: () => navigation.goBack(),
    testID: 'key-change-done',
  }

  const content = () => {
    switch (state.step) {
      case 'loading':
        return <HandoffStatus loading testID='key-change-loading' />
      case 'intro':
        return (
          <KeyChangeIntro
            tooOld={tooOld}
            ownerFailed={state.ownerFailed === true}
            onStart={() => void flow.begin()}
          />
        )
      case 'preparing':
        return (
          <HandoffStatus
            loading
            title={i18n.t('accountKeyChange_preparing')}
            detail={i18n.t('accountKeyChange_preparingDetail')}
            testID='key-change-preparing'
          />
        )
      case 'recoveryKey':
        return (
          <KeyChangeNewKey
            recoveryKey={state.recoveryKey}
            saved={state.saved}
            onSavedChange={(saved) => flow.setSaved(saved)}
            onChange={() => void flow.change()}
          />
        )
      case 'changing':
        return (
          <KeyChangeProgress
            stage={state.stage}
            confirming={state.confirming === true}
          />
        )
      case 'done':
        return (
          <KeyChangeDone passkeyPrompt={passkeyPrompt} onDone={done.onPress} />
        )
      case 'finishing':
        return (
          <HandoffStatus
            icon={ClockIcon}
            title={i18n.t('accountKeyChange_finishingTitle')}
            body={i18n.t('accountKeyChange_finishingBody')}
            primary={done}
            secondary={{
              label: i18n.t('handoff_tryAgain'),
              onPress: () => void flow.retry(),
              testID: 'key-change-retry',
            }}
            testID='key-change-finishing'
          />
        )
      case 'lostRace':
        return (
          <HandoffStatus
            icon={CircleAlertIcon}
            tone='error'
            title={i18n.t('accountKeyChange_lostTitle')}
            body={i18n.t('accountKeyChange_lostBody')}
            primary={done}
            testID='key-change-lost'
          />
        )
      case 'problem':
        return (
          <HandoffStatus
            icon={state.problem === 'offline' ? WifiOffIcon : CircleAlertIcon}
            tone='error'
            body={
              state.problem === 'sessionTooNew' && state.availableAt
                ? i18n.t('accountKeyChange_problemSessionTooNewUntil', {
                    time: formatDateTime(state.availableAt, {
                      style: 'medium',
                    }),
                  })
                : i18n.t(PROBLEM[state.problem])
            }
            primary={
              FINAL.has(state.problem)
                ? done
                : {
                    label: i18n.t('handoff_tryAgain'),
                    onPress: () => void flow.retry(),
                    testID: 'key-change-retry',
                  }
            }
            testID='key-change-problem'
          />
        )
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
    </Wrapper>
  )
}

export default ChangeAccountKeyScreen
