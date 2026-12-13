import { Alert } from 'react-native'
import {
  addAccountPasskey,
  letAnyPhonePasskeyUnlock,
  letPhonePasskeyUnlock,
  removeAccountPasskey,
} from '@/app/account/passkeys'
import { clearKeyChangePasskeyNotice } from '@/app/account/keyChange/passkeyNoticeStore'
import { stopPasskeyPrompt } from '@/app/account/passkeyPrompt'
import {
  passkeyFailureMessage,
  signInOnlyMessage,
} from '@/features/settings/components/account/passkeys/passkeyCopy'
import i18n from '@/lib/locales'
import { logger } from '@/lib/logger'
import type { PasskeySupport } from '@/lib/passkeys'
import type { Passkey } from '@/lib/serverAccount/passkeyClient'
import {
  isLastUnlocking,
  type PasskeyUnlockResult,
} from '@/lib/serverAccount/passkeyFlow'
import type { PasskeyAddSource } from '@/lib/serverAccount/passkeyServer'
import { toast } from '@/stores/toasts'

const unexpected = (title: string) => (error: unknown) => {
  logger.warn('[passkeys] action threw', error)
  toast.error(title, { message: i18n.t('passkeys_failed') })
}

export async function addPasskeyWithToasts(context: {
  count: number
  support: PasskeySupport | null
  source: PasskeyAddSource
}): Promise<boolean> {
  const title = i18n.t('passkeys_addFailed')
  return addAccountPasskey(context)
    .then((result) => {
      if (result.status === 'cancelled') return false
      if (result.status === 'failed') {
        toast.error(title, { message: passkeyFailureMessage(result.reason) })
        return false
      }
      if (result.canUnlock) {
        toast.success(i18n.t('passkeys_addedCanUnlock'), {
          message: i18n.t('passkeys_addedCanUnlockMessage'),
        })
        clearKeyChangePasskeyNotice()
      } else
        toast.info(i18n.t('passkeys_addedSignInOnly'), {
          message: signInOnlyMessage(result.signInOnly),
        })
      stopPasskeyPrompt()
      return true
    })
    .catch((error: unknown) => {
      unexpected(title)(error)
      return false
    })
}

function reportUnlockToast(result: PasskeyUnlockResult): void {
  const title = i18n.t('passkeys_unlockFailed')
  if (result.status === 'cancelled') return
  if (result.status === 'unlocks') {
    clearKeyChangePasskeyNotice()
    toast.success(i18n.t('passkeys_unlocks'))
    return
  }
  if (result.status === 'failed') {
    toast.error(title, { message: passkeyFailureMessage(result.reason) })
    return
  }
  if (result.signInOnly === 'no_prf')
    toast.info(i18n.t('passkeys_stillSignInOnly'), {
      message: signInOnlyMessage('no_prf'),
    })
  else toast.error(title, { message: i18n.t('passkeys_failed') })
}

export async function letUnlockWithToasts(passkey: Passkey): Promise<void> {
  const title = i18n.t('passkeys_unlockFailed')
  await letPhonePasskeyUnlock(passkey.credentialId)
    .then(reportUnlockToast)
    .catch(unexpected(title))
}

export async function letAnyUnlockWithToasts(
  credentialIds: readonly string[],
  source: PasskeyAddSource = 'key_change'
): Promise<PasskeyUnlockResult | null> {
  const title = i18n.t('passkeys_unlockFailed')
  return letAnyPhonePasskeyUnlock(credentialIds, source)
    .then((result) => {
      reportUnlockToast(result)
      return result
    })
    .catch((error: unknown) => {
      unexpected(title)(error)
      return null
    })
}

export function removeWithConfirm(
  passkey: Passkey,
  passkeys: readonly Passkey[]
): Promise<boolean> {
  const last = isLastUnlocking(passkeys, passkey.credentialId)
  const title = i18n.t('passkeys_removeFailed')
  return new Promise((resolve) =>
    Alert.alert(
      i18n.t('passkeys_removeTitle'),
      i18n.t(last ? 'passkeys_removeLastUnlockingBody' : 'passkeys_removeBody'),
      [
        {
          text: i18n.t('cancel'),
          style: 'cancel',
          onPress: () => resolve(false),
        },
        {
          text: i18n.t('remove'),
          style: 'destructive',
          onPress: () =>
            void removeAccountPasskey(passkey, last)
              .then((result) => {
                if (result.status === 'removed')
                  toast.success(i18n.t('passkeys_removed'), {
                    message: i18n.t('passkeys_removedMessage'),
                  })
                else if (result.status === 'failed')
                  toast.error(title, {
                    message: passkeyFailureMessage(result.reason),
                  })
                resolve(result.status === 'removed')
              })
              .catch((error: unknown) => {
                unexpected(title)(error)
                resolve(false)
              }),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  )
}
