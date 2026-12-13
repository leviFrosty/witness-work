import { useState } from 'react'
import { Platform } from 'react-native'
import {
  CircleCheckBig as CircleCheckIcon,
  UserRoundKey as UserRoundKeyIcon,
} from 'lucide-react-native'
import HandoffStatus from '@/features/settings/components/account/handoff/HandoffStatus'
import i18n from '@/lib/locales'

export type KeyChangeDonePasskeyPrompt =
  | { kind: 'update'; busy: boolean; onUpdate: () => void }
  | { kind: 'manage'; onManage: () => void }
  | { kind: 'addWeb'; busy: boolean; onAdd: () => void }

export default function KeyChangeDone({
  passkeyPrompt,
  onDone,
}: {
  passkeyPrompt: KeyChangeDonePasskeyPrompt | null
  onDone: () => void
}) {
  const [showingPasskey, setShowingPasskey] = useState(false)

  if (showingPasskey && passkeyPrompt) {
    const body =
      passkeyPrompt.kind === 'update'
        ? i18n.t('accountKeyChange_doneUpdatePasskey')
        : passkeyPrompt.kind === 'manage'
          ? i18n.t('accountKeyChange_doneManagePasskey')
          : i18n.t('accountKeyChange_doneAddPasskeyWeb')

    const primary =
      passkeyPrompt.kind === 'update'
        ? {
            label: i18n.t('accountKeyChange_updatePasskey'),
            onPress: passkeyPrompt.onUpdate,
            loading: passkeyPrompt.busy,
            disabled: passkeyPrompt.busy,
            testID: 'key-change-update-passkey',
          }
        : passkeyPrompt.kind === 'manage'
          ? {
              label: i18n.t('accountKeyChange_openPasskeys'),
              onPress: passkeyPrompt.onManage,
              testID: 'key-change-open-passkeys',
            }
          : {
              label: i18n.t('passkeys_add'),
              onPress: passkeyPrompt.onAdd,
              loading: passkeyPrompt.busy,
              disabled: passkeyPrompt.busy,
              testID: 'key-change-add-passkey',
            }

    return (
      <HandoffStatus
        icon={UserRoundKeyIcon}
        tone='warn'
        title={i18n.t('accountKeyChange_passkeyNoticeTitle')}
        body={body}
        primary={primary}
        secondary={{
          label: i18n.t('notNow'),
          onPress: onDone,
          testID: 'key-change-done',
        }}
        testID='key-change-passkey-step'
      />
    )
  }

  return (
    <HandoffStatus
      icon={CircleCheckIcon}
      tone='success'
      title={i18n.t('accountKeyChange_doneTitle')}
      body={i18n.t(
        Platform.select({
          web: 'accountKeyChange_doneBodyWeb',
          default: 'accountKeyChange_doneBody',
        })
      )}
      primary={
        passkeyPrompt
          ? {
              label: i18n.t('continue'),
              onPress: () => setShowingPasskey(true),
              testID: 'key-change-done-continue',
            }
          : {
              label: i18n.t('done'),
              onPress: onDone,
              testID: 'key-change-done',
            }
      }
      testID='key-change-done-status'
    />
  )
}
