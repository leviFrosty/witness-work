import { useNavigation } from '@react-navigation/native'
import { Alert } from 'react-native'
import { useSharedContacts } from '@/contexts/sharedContacts'
import { formatSharedNames } from '@/lib/formatSharedNames'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { RootStackNavigation } from '@/types/rootStack'
import { toast } from '@/stores/toasts'

import { analytics } from '@/lib/analytics'
import confirmDestructive from '@/lib/confirmDestructive'
import i18n from '@/lib/locales'
import {
  deleteHouseholderContacts,
  permanentlyDeleteHouseholderContacts,
} from '@/stores/householderData'
import { usePreferences } from '@/stores/preferences'
import type { Contact } from '@/types/contact'

export default function useRemoveContacts() {
  const navigation = useNavigation<RootStackNavigation>()
  const { endContactSharing } = useSharedContacts()
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)

  const archiveNow = (contacts: Contact[], onDone?: () => void) => {
    deleteHouseholderContacts(contacts.map((c) => c.id))
    toast.success(i18n.t('success'), {
      message: i18n.t('archived'),
    })
    onDone?.()
  }

  const archive = (contacts: Contact[], onDone?: () => void) => {
    if (!contacts.length) return
    const count = contacts.length
    confirmDestructive({
      title:
        count === 1
          ? i18n.t('archiveContact_question')
          : i18n.t('archiveContacts_question', { count }),
      description: i18n.t(
        count === 1
          ? 'archiveContact_description'
          : 'archiveContacts_description'
      ),
      confirmLabel: i18n.t('archive'),
      onConfirm: () => archiveNow(contacts, onDone),
    })
  }

  const remove = (contacts: Contact[], onDone?: () => void) => {
    if (!contacts.length) return
    const count = contacts.length
    const children = Object.values(
      useSharedContactsStore.getState().followUpChildSpaces
    )
    const shared = contacts.filter(
      (contact) =>
        contact.shared ||
        children.some((child) => child.contactId === contact.id)
    )
    const deleteConfirmed = async () => {
      for (const contact of shared) {
        if (!(await endContactSharing(contact.id))) return
      }
      permanentlyDeleteHouseholderContacts(contacts.map((c) => c.id))
      analytics.capture('contact_deleted', { count })
      toast.success(i18n.t('success'), { message: i18n.t('deleted') })
      onDone?.()
    }
    const single = count === 1 ? contacts[0] : undefined
    const members =
      single?.shared?.role === 'owner'
        ? single.shared.members.filter(
            (m) => m.memberId !== single.shared?.myMemberId
          )
        : []
    if (single && members.length) {
      Alert.alert(
        i18n.t('sharedContacts.deleteOwnerTitle', {
          names: formatSharedNames(members.map((m) => m.name)),
        }),
        i18n.t('sharedContacts.deleteOwnerMessage'),
        [
          { text: i18n.t('cancel'), style: 'cancel' },
          {
            text: i18n.t('sharedContacts.deleteOwnerTransfer'),
            onPress: () =>
              navigation.navigate('TransferContact', { contactId: single.id }),
          },
          {
            text: i18n.t('sharedContacts.deleteOwnerConfirm'),
            style: 'destructive',
            onPress: () => void deleteConfirmed(),
          },
        ]
      )
      return
    }
    const warning = dataProtectionMode
      ? count === 1
        ? 'permanentlyDeleteContact_warning'
        : 'permanentlyDeleteContacts_warning'
      : count === 1
        ? 'deleteContactOrArchive_warning'
        : 'deleteContactsOrArchive_warning'
    confirmDestructive({
      title:
        count === 1
          ? i18n.t('permanentlyDeleteContact_question', {
              name: contacts[0].name,
            })
          : i18n.t('deleteContacts_question', { count }),
      description: shared.some((c) => c.shared?.role !== 'guest')
        ? [i18n.t(warning), i18n.t('sharedContacts.deleteSharingWarning')].join(
            '\n\n'
          )
        : i18n.t(warning),
      confirmLabel: i18n.t('deletePermanently'),
      alternative: dataProtectionMode
        ? undefined
        : {
            label: i18n.t('archiveInstead'),
            onPress: () => archiveNow(contacts, onDone),
          },
      onConfirm: () => void deleteConfirmed(),
    })
  }

  return { canArchive: !dataProtectionMode, archive, remove }
}
