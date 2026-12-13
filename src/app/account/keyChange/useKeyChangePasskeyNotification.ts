import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import { UserRoundKey as UserRoundKeyIcon } from 'lucide-react-native'
import { letAnyUnlockWithToasts } from '@/features/settings/components/account/passkeys/passkeyActions'
import { addReconnectListener } from '@/lib/http/online'
import i18n from '@/lib/locales'
import { accountSessions, onAccountChange } from '@/lib/serverAccount'
import type { NotificationItem } from '@/types/notifications'
import type { RootStackNavigation } from '@/types/rootStack'
import {
  keyChangePasskeyNoticeId,
  noticeMatchesAccount,
  verifiedMatchesNotice,
} from './passkeyNotice'
import { checkKeyChangePasskeys } from './passkeyNoticeRuntime'
import {
  clearKeyChangePasskeyNotice,
  syncKeyChangePasskeyNoticeAccount,
  useKeyChangePasskeyNotice,
} from './passkeyNoticeStore'

export function useKeyChangePasskeyNotification(): NotificationItem | null {
  const navigation = useNavigation<RootStackNavigation>()
  const notice = useKeyChangePasskeyNotice((state) => state.notice)
  const verified = useKeyChangePasskeyNotice((state) => state.verified)
  const [accountId, setAccountId] = useState<string | null>(
    () => accountSessions.snapshot()?.accountId ?? null
  )
  const [updating, setUpdating] = useState(false)
  const [notFoundForKey, setNotFoundForKey] = useState<string | null>(null)

  useEffect(() => {
    const sync = () => {
      const current = accountSessions.snapshot()?.accountId ?? null
      setAccountId(current)
      syncKeyChangePasskeyNoticeAccount(current)
    }
    sync()
    return onAccountChange(sync)
  }, [])

  const noticeKey = notice ? keyChangePasskeyNoticeId(notice) : null

  useEffect(() => {
    if (!noticeKey) return
    const check = () => void checkKeyChangePasskeys()
    check()
    const unsubscribeAccount = onAccountChange(check)
    const reconnect = addReconnectListener(check)
    return () => {
      unsubscribeAccount()
      reconnect.remove()
    }
  }, [noticeKey])

  if (
    !notice ||
    !noticeKey ||
    !verified ||
    !verifiedMatchesNotice(verified, notice) ||
    !noticeMatchesAccount(notice, accountId)
  )
    return null

  const notFoundHere = notFoundForKey === noticeKey
  const canUpdateInPlace = verified.canUpdateHere && !notFoundHere

  const openPasskeys = () => navigation.navigate('Account Passkeys')

  const updatePasskey = () => {
    if (updating) return
    setUpdating(true)
    void letAnyUnlockWithToasts(verified.credentialIds, 'key_change')
      .then((result) => {
        if (
          (result?.status === 'failed' && result.reason === 'no_credentials') ||
          (result?.status === 'signInOnly' && result.signInOnly === 'no_prf')
        )
          setNotFoundForKey(noticeKey)
      })
      .finally(() => setUpdating(false))
  }

  return {
    id: noticeKey,
    kind: 'passkey',
    at: notice.at,
    icon: UserRoundKeyIcon,
    tone: 'warn',
    title: i18n.t('accountKeyChange_passkeyNoticeTitle'),
    description: i18n.t(
      Platform.select({
        web: 'accountKeyChange_passkeyNoticeDescriptionWeb',
        default: 'accountKeyChange_passkeyNoticeDescription',
      })
    ),
    actions: canUpdateInPlace
      ? [
          {
            id: 'update_passkey',
            label: i18n.t(
              updating
                ? 'accountKeyChange_updatingPasskey'
                : 'accountKeyChange_updatePasskey'
            ),
            inPlace: true,
            onPress: updatePasskey,
          },
          {
            id: 'open_passkeys',
            label: i18n.t('accountKeyChange_openPasskeys'),
            onPress: openPasskeys,
          },
        ]
      : [
          {
            id: 'open_passkeys',
            label: i18n.t('accountKeyChange_openPasskeys'),
            onPress: openPasskeys,
          },
        ],
    onDismiss: clearKeyChangePasskeyNotice,
  }
}
