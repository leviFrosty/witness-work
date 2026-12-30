import { useNavigation } from '@react-navigation/native'
import { toast } from '@/stores/toasts'
import type { ContextMenuEntries } from '@/components/ui/ContextMenu'
import { useLinkActions } from '@/components/RichLinkCard'
import { useCopyAction } from '@/components/ui/Copyeable'
import useDismissFollowUp from '@/hooks/useDismissFollowUp'
import confirmDestructive from '@/lib/confirmDestructive'
import { isAppointment } from '@/lib/conversations'
import i18n from '@/lib/locales'
import { richTextLinks } from '@/lib/richText/inspect'
import { getNoteDoc } from '@/lib/richText/notes'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import type { RootStackNavigation } from '@/types/rootStack'
import type { Visit } from '@/types/visit'

export default function useVisitMenuActions(
  visit: Visit,
  options: {
    withoutEdit?: boolean
    overSheet?: boolean
    onDeleted?: () => void
  } = {}
) {
  const navigation = useNavigation<RootStackNavigation>()
  const deleteConversation = useConversations((s) => s.deleteConversation)
  const contact = useContacts((s) =>
    s.contacts.find((c) => c.id === visit.contact.id)
  )
  const dismissFollowUp = useDismissFollowUp()
  const copyAction = useCopyAction()
  const { openLinksItem } = useLinkActions()
  const note = visit.note?.trim()
  const topic = visit.followUp?.topic?.trim()
  const appointment = isAppointment(visit)

  const shared = contact?.shared
  const isOwner = !shared || shared.role === 'owner'
  const isMyVisit =
    !visit.authorMemberId || visit.authorMemberId === shared?.myMemberId
  const canLogVisits = isOwner || shared?.myEffectiveAccess?.logVisits !== false
  const canEditFollowUps =
    isOwner || shared?.myEffectiveAccess?.followUpChanges === 'edit'

  const canModifyVisit = isOwner || (isMyVisit && canLogVisits)

  const open = () => navigation.navigate('Visit Details', { visitId: visit.id })

  const edit = () =>
    navigation.navigate('Visit Form', {
      contactId: visit.contact.id,
      visitToEditId: visit.id,
      notAtHome: visit.notAtHome,
      overSheet: options.overSheet,
    })

  const reschedule = () =>
    navigation.navigate('RescheduleVisit', {
      contactId: visit.contact.id,
      visitId: visit.id,
    })

  const requestDelete = () => {
    if (!canModifyVisit) return
    confirmDestructive({
      title: i18n.t('deleteConversation'),
      description: i18n.t('deleteConversation_description'),
      onConfirm: () => {
        deleteConversation(visit.id)
        toast.success(i18n.t('success'), {
          message: i18n.t('deleted'),
        })
        options.onDeleted?.()
      },
    })
  }

  const menu: ContextMenuEntries = [
    [
      !options.withoutEdit &&
        canModifyVisit && {
          id: 'edit',
          title: i18n.t('edit'),
          systemImage: 'pencil',
          onPress: edit,
        },
      appointment &&
        canEditFollowUps && {
          id: 'reschedule_follow_up',
          title: i18n.t('rescheduleFollowUp'),
          systemImage: 'calendar.badge.clock',
          onPress: reschedule,
        },
      openLinksItem(richTextLinks(getNoteDoc(visit))),
      !!note &&
        copyAction(note, { id: 'copy_note', title: i18n.t('copyNote') }),
      !!topic &&
        copyAction(topic, { id: 'copy_topic', title: i18n.t('copyTopic') }),
    ],
    [
      appointment &&
        canEditFollowUps && {
          id: 'dismiss_follow_up',
          title: i18n.t('dismissFollowUpAction'),
          systemImage: 'bell.slash',
          onPress: () => dismissFollowUp(visit),
        },
      canModifyVisit && {
        id: 'delete',
        title: i18n.t('delete'),
        systemImage: 'trash',
        destructive: true,
        onPress: requestDelete,
      },
    ],
  ]

  return {
    open,
    edit: canModifyVisit ? edit : undefined,
    reschedule: canEditFollowUps ? reschedule : undefined,
    requestDelete,
    canModifyVisit,
    canLogVisits,
    canEditFollowUps,
    menu,
  }
}
