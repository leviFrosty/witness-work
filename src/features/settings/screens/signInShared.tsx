import { CircleAlert as CircleAlertIcon } from 'lucide-react-native'
import { platformKey } from '@/app/account/attestationCopy'
import type { KeyChangeStage } from '@/lib/accountKey/keyChangeRecord'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import HandoffStatus from '@/features/settings/components/account/handoff/HandoffStatus'
import UseRecoveryKeySheet from '@/features/settings/components/account/UseRecoveryKeySheet'
import { completeOnboardingFromRestore } from '@/features/settings/lib/completeOnboardingFromRestore'

export function SignInGuardStatus({
  unverified,
  keyChangeStage,
  onDone,
  testIDPrefix,
}: {
  unverified: boolean
  keyChangeStage: KeyChangeStage | null
  onDone: () => void
  testIDPrefix: 'passkey-sign-in' | 'handoff'
}) {
  if (unverified)
    return (
      <HandoffStatus
        icon={CircleAlertIcon}
        tone='error'
        title={i18n.t('account_unverifiedTitle')}
        body={i18n.t(
          platformKey(
            'handoff_signInUnverified',
            'handoff_signInUnverifiedAndroid'
          )
        )}
        primary={{
          label: i18n.t('done'),
          onPress: onDone,
          testID: `${testIDPrefix}-unverified-done`,
        }}
        testID={`${testIDPrefix}-unverified`}
      />
    )
  if (keyChangeStage !== null) {
    const committed =
      keyChangeStage !== 'pending' && keyChangeStage !== 'confirmed'
    return (
      <HandoffStatus
        icon={CircleAlertIcon}
        title={i18n.t(
          committed
            ? 'accountKeyChange_finishing'
            : 'accountKeyChange_resumeTitle'
        )}
        body={i18n.t(
          committed
            ? 'accountKeyChange_finishingBody'
            : 'accountKeyChange_unfinishedSwitchBody'
        )}
        primary={{
          label: i18n.t('done'),
          onPress: onDone,
          testID: `${testIDPrefix}-key-change-done`,
        }}
        testID={`${testIDPrefix}-key-change-unfinished`}
      />
    )
  }
  return null
}

export function SignInRecoveryKeySheet({
  open,
  onClose,
  onDone,
}: {
  open: boolean
  onClose: () => void
  onDone: () => void
}) {
  return (
    <UseRecoveryKeySheet
      open={open}
      onClose={onClose}
      onDone={onDone}
      onRestored={() => {
        if (!usePreferences.getState().onboardingComplete)
          completeOnboardingFromRestore('account_backup')
      }}
    />
  )
}
