import { Alert } from 'react-native'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import i18n from '@/lib/locales'
import { noteUserAction } from '@/lib/userAction'

export async function confirmBuddyClaim(inviteId: string) {
  await buddiesEngine.confirmClaim(inviteId)
  noteUserAction('buddy')
}

export function promptRejectBuddyClaim({
  inviteId,
  name,
  run,
}: {
  inviteId: string
  name: string
  run: (action: () => Promise<void>) => Promise<void>
}) {
  Alert.alert(
    i18n.t('buddies_requestTitle', { name }),
    i18n.t('buddies_requestBody', { name }),
    [
      { text: i18n.t('cancel'), style: 'cancel' },
      {
        text: i18n.t('buddies_notWhoIInvited'),
        style: 'destructive',
        onPress: () => run(() => buddiesEngine.rejectClaim(inviteId)),
      },
    ]
  )
}
