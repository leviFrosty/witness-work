import FollowUpAttendees from '@/components/FollowUpAttendees'
import { useSharedContacts } from '@/contexts/sharedContacts'
import { followUpPeople, type FollowUpPerson } from '@/lib/followUpPeople'
import type { ReactNode } from 'react'
import { useNavigation } from '@react-navigation/native'
import DetailsHeaderActions from '@/components/DetailsHeaderActions'
import SharedVisitNotesCard from '@/components/SharedVisitNotesCard'
import DetailsLayout from '@/components/ui/layout/DetailsLayout'
import { useContactActionColor } from '@/hooks/useContactActionColor'
import useDismissFollowUp from '@/hooks/useDismissFollowUp'
import useLogNotAtHome from '@/hooks/useLogNotAtHome'
import useOpenContact from '@/hooks/useOpenContact'
import useVisitMenuActions from '@/hooks/useVisitMenuActions'
import { followUpAnswer } from '@/lib/conversations'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import type { Contact } from '@/types/contact'
import type { RootStackNavigation } from '@/types/rootStack'
import type { Visit } from '@/types/visit'
import VisitDetailsContact from '@/features/visits/components/VisitDetailsContact'
import VisitFollowUpCard from '@/features/visits/components/VisitFollowUpCard'
import VisitSummaryCard from '@/features/visits/components/VisitSummaryCard'
import { followUpStatus, nextVisit } from '@/features/visits/lib/visitDetails'
import {
  trackVisitDetailsAction,
  type VisitDetailsAction,
} from '@/features/visits/lib/visitDetailsAnalytics'

export type FollowUpDetailsBuddiesSlot = (props: {
  visit: Visit
  now: number
  onInvited: () => void
  people: FollowUpPerson[]
  hasSharedSpace: boolean
  onManage?: () => void
}) => ReactNode

export default function VisitDetails({
  visit,
  contact,
  now,
  renderFollowUpBuddies,
}: {
  visit: Visit
  contact: Contact
  now: number
  renderFollowUpBuddies?: FollowUpDetailsBuddiesSlot
}) {
  const navigation = useNavigation<RootStackNavigation>()
  const openContactDetails = useOpenContact()
  const sharedContacts = useSharedContacts()
  const sharedContactsLab = useLab('sharedContacts')
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const conversations = useConversations((s) => s.conversations)
  const childFollowUpSpaces = useSharedContactsStore(
    (s) => s.followUpChildSpaces
  )
  const hasPrivateNotesForVisit = useSharedContactsStore((s) =>
    (s.privateNotes[contact.id] ?? []).some(
      (n) => !n.visitId || n.visitId === visit.id
    )
  )
  const actionColor = useContactActionColor(contact)
  const dismissFollowUp = useDismissFollowUp()
  const notAtHome = useLogNotAtHome()
  const contactVisits = conversations.filter(
    (other) => other.contact.id === visit.contact.id
  )
  const status = followUpStatus(visit, contactVisits, now)
  const answer = followUpAnswer(visit, contactVisits)
  const track = (action: VisitDetailsAction) =>
    trackVisitDetailsAction(action, {
      notAtHome: !!visit.notAtHome,
      hasFollowUp: !!visit.followUp,
    })
  const { edit, reschedule, menu, canEditFollowUps, canLogVisits } =
    useVisitMenuActions(visit, {
      withoutEdit: true,
      overSheet: true,
      onDeleted: () => track('delete'),
    })

  const openContact = () => {
    const state = navigation.getState()
    const opener = state?.routes[state.index - 1]
    navigation.goBack()
    if (
      opener?.name === 'Contact Details' &&
      (opener.params as { id?: string } | undefined)?.id === contact.id
    )
      return
    setTimeout(() =>
      openContactDetails(
        { id: contact.id, highlightedVisitId: visit.id },
        'push'
      )
    )
  }

  const logVisit = () =>
    navigation.navigate('Visit Form', {
      contactId: contact.id,
      followUpVisitId: visit.id,
      returnOnSave: true,
      overSheet: true,
    })

  const planFollowUp = () =>
    navigation.navigate('Visit Form', {
      contactId: contact.id,
      visitToEditId: visit.id,
      notAtHome: visit.notAtHome,
      overSheet: true,
      planFollowUp: true,
    })

  const openVisit = (visitId: string) =>
    navigation.push('Visit Details', { visitId })

  const hasChildSpaceForVisit = Object.values(childFollowUpSpaces).some(
    (m) => m.contactId === contact.id && m.visitId === visit.id
  )
  const isSharedSurface =
    Boolean(contact.shared) ||
    hasChildSpaceForVisit ||
    hasPrivateNotesForVisit ||
    (visit.noteEntries?.length ?? 0) > 0 ||
    sharedContactsLab

  const pending = status === 'upcoming' || status === 'overdue'
  const showSharing = pending && !dataProtectionMode
  const shared = contact.shared
  const owner = !shared || shared.role === 'owner'
  const ownerInbox = shared?.members.find((m) => m.role === 'owner')?.inboxId
  const suggest =
    !owner &&
    shared?.myEffectiveAccess?.followUpChanges === 'suggest' &&
    ownerInbox
      ? () =>
          navigation.navigate('ProposeFollowUpChanges', {
            from: ownerInbox,
            shareId: shared.spaceId,
            contactId: contact.id,
            visitId: visit.id,
          })
      : undefined
  const manage =
    sharedContactsLab && owner
      ? () =>
          navigation.navigate('ShareContact', {
            contactId: contact.id,
            initialScope: 'followUp',
            visitId: visit.id,
          })
      : undefined
  const people = showSharing
    ? followUpPeople(visit, shared, childFollowUpSpaces, sharedContacts)
    : []
  const leadName =
    visit.followUp?.leadMemberId &&
    visit.followUp.leadMemberId === shared?.myMemberId
      ? i18n.t('sharedContacts.visitedByYou')
      : visit.followUp?.leadName
  const followUpFirst = pending || (status === 'kept' && !!answer?.notAtHome)
  const summary = (
    <VisitSummaryCard
      visit={visit}
      showAuthor={Boolean(contact.shared) || Boolean(visit.authorName)}
      myMemberId={contact.shared?.myMemberId}
    />
  )

  return (
    <DetailsLayout
      sheet
      title={i18n.t(visit.notAtHome ? 'notAtHome' : 'visitDetails_title')}
      actions={<DetailsHeaderActions onEdit={edit} menu={menu} />}
    >
      <VisitDetailsContact contact={contact} onOpen={openContact} />
      {followUpFirst ? null : summary}
      <VisitFollowUpCard
        visit={visit}
        contactId={contact.id}
        status={status}
        answer={answer}
        later={status ? undefined : nextVisit(visit, contactVisits)}
        now={now}
        actionColor={actionColor}
        invite={
          showSharing &&
          owner &&
          renderFollowUpBuddies?.({
            visit,
            now,
            people,
            onManage: manage,
            hasSharedSpace: Boolean(shared) || hasChildSpaceForVisit,
            onInvited: () => track('invite_buddy'),
          })
        }
        attendees={
          showSharing ? (
            <FollowUpAttendees
              people={people}
              leadName={leadName}
              onManage={manage}
              testID='visit-details-manage-buddies'
            />
          ) : null
        }
        canEdit={canEditFollowUps}
        canLogVisits={canLogVisits}
        onSuggest={suggest}
        onEdit={planFollowUp}
        onReschedule={reschedule}
        onDismiss={() => dismissFollowUp(visit)}
        onLogVisit={logVisit}
        onNotAtHome={() =>
          notAtHome.logWithUndo(contact, { source: 'visit_details' })
        }
        onOpenVisit={openVisit}
      />
      {isSharedSurface && !dataProtectionMode ? (
        <SharedVisitNotesCard
          contact={contact}
          visits={contactVisits}
          visitId={visit.id}
          onOpenAll={() =>
            navigation.navigate('ContactNotes', {
              contactId: contact.id,
            })
          }
        />
      ) : null}
      {followUpFirst ? summary : null}
    </DetailsLayout>
  )
}
