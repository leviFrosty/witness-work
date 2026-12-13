import { Pencil as PencilIcon, Star as StarIcon } from 'lucide-react-native'
import { Alert, View } from 'react-native'

import IconButton from '@/components/ui/IconButton'
import PointerTooltip from '@/components/ui/PointerTooltip'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import useShareContact from '@/features/contacts/hooks/useShareContact'
import { formatSharedNames } from '@/features/contacts/lib/sharedContactLabels'
import { useContactRemovalActions } from '@/hooks/useContactMenuActions'
import { isContactDismissed } from '@/lib/dismissedContacts'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import { permanentlyDeleteHouseholderContacts } from '@/stores/householderData'
import { usePreferences } from '@/stores/preferences'
import { toast } from '@/stores/toasts'
import type { Contact } from '@/types/contact'
import type { RootStackNavigation } from '@/types/rootStack'

export type ContactDetailsNavigation = Pick<
  RootStackNavigation,
  'navigate' | 'replace' | 'popToTop' | 'goBack' | 'setOptions'
>

const MORE_SIZE = 22

export default function ContactDetailsActions({
  contact,
  navigation,
  embedded,
  color,
}: {
  contact: Contact
  navigation: ContactDetailsNavigation
  embedded: boolean
  color: string
}) {
  const theme = useTheme()
  const toggleFavoriteContact = useContacts((s) => s.toggleFavoriteContact)
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const sharedContactsLab = useLab('sharedContacts')
  const { stopSharingWith } = useSharedContacts()
  const legacyShare = useShareContact(contact)

  const share =
    sharedContactsLab && !dataProtectionMode
      ? () => navigation.navigate('ShareContact', { contactId: contact.id })
      : legacyShare

  const { dismiss, archive, remove } = useContactRemovalActions(contact, {
    onDismissed: () => {
      if (!embedded) navigation.goBack()
    },
    onRemoved: () => {
      if (!embedded) navigation.popToTop()
    },
  })

  const shared = contact.shared
  const otherSharedMembers =
    shared?.role === 'owner'
      ? shared.members.filter((m) => m.memberId !== shared.myMemberId)
      : []

  const guardedRemove =
    remove && otherSharedMembers.length > 0
      ? {
          ...remove,
          onPress: () => {
            Alert.alert(
              i18n.t('sharedContacts.deleteOwnerTitle', {
                names: formatSharedNames(otherSharedMembers.map((m) => m.name)),
              }),
              i18n.t('sharedContacts.deleteOwnerMessage'),
              [
                { text: i18n.t('cancel'), style: 'cancel' },
                {
                  text: i18n.t('sharedContacts.deleteOwnerTransfer'),
                  onPress: () =>
                    navigation.navigate('TransferContact', {
                      contactId: contact.id,
                    }),
                },
                {
                  text: i18n.t('sharedContacts.deleteOwnerConfirm'),
                  style: 'destructive',
                  onPress: () => {
                    for (const member of otherSharedMembers) {
                      void stopSharingWith(contact.id, {
                        memberId: member.memberId,
                      })
                    }
                    permanentlyDeleteHouseholderContacts([contact.id])
                    toast.success(i18n.t('success'), {
                      message: i18n.t('deleted'),
                    })
                    if (!embedded) navigation.popToTop()
                  },
                },
              ]
            )
          },
        }
      : remove

  const edit = () =>
    navigation.navigate('Contact Form', {
      id: contact.id,
      edit: true,
      returnToContacts: true,
    })

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',

        gap: MIN_TOUCH_TARGET - (MORE_SIZE + theme.fontSize()) / 2,
      }}
    >
      <PointerTooltip
        label={i18n.t(
          contact.isFavorite ? 'removeFromFavorites' : 'addToFavorites'
        )}
        effect='none'
      >
        <IconButton
          icon={StarIcon}
          color={color}
          fill={contact.isFavorite ? color : 'none'}
          accessibilityLabel={i18n.t(
            contact.isFavorite ? 'removeFromFavorites' : 'addToFavorites'
          )}
          frame
          onPress={() => toggleFavoriteContact(contact.id)}
        />
      </PointerTooltip>
      <PointerTooltip label={i18n.t('edit')} effect='none'>
        <IconButton
          icon={PencilIcon}
          color={color}
          accessibilityLabel={i18n.t('edit')}
          testID='contact-details-edit'
          frame
          onPress={edit}
        />
      </PointerTooltip>
      <PointerTooltip label={i18n.t('moreActions')} effect='none'>
        <PullDownMenu
          accessibilityLabel={i18n.t('moreActions')}
          triggerColor={color}
          triggerSize={MORE_SIZE}
          actions={[
            [
              sharedContactsLab &&
                !dataProtectionMode && {
                  id: 'notes',
                  title: i18n.t('sharedContacts.notesTitle'),
                  systemImage: 'note.text',
                  onPress: () =>
                    navigation.navigate('ContactNotes', {
                      contactId: contact.id,
                    }),
                },
              share && {
                id: 'share',
                title: i18n.t('shareEllipsis'),
                systemImage: 'square.and.arrow.up',
                onPress: share,
              },
            ],
            [!isContactDismissed(contact) && dismiss, archive, guardedRemove],
          ]}
        />
      </PointerTooltip>
    </View>
  )
}
