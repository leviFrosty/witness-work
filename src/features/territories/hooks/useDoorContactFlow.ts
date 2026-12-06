import { useEffect, useState } from 'react'
import * as Crypto from 'expo-crypto'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { analytics } from '@/lib/analytics'
import { shareContactPayload } from '@/lib/contactShare/shareContact'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import { toast } from '@/stores/toasts'
import type { Contact, Coordinate } from '@/types/contact'
import type { RootStackParamList } from '@/types/rootStack'
import type { Visit } from '@/types/visit'
import type { DoorQuickContact } from '@/features/territories/components/DoorQuickContactForm'
import { linkDoorContact } from '@/features/territories/lib/doors'
import { formatDoorAddress } from '@/features/territories/lib/territoryTitle'
import type {
  DoorOutcome,
  TerritoryDoor,
  TerritoryStreet,
} from '@/features/territories/types/territory'

type PendingLink = {
  contactId: string
  doorId?: string
  label: string
}

type Draft = {
  name: string
  note: string
}

export default function useDoorContactFlow({
  street,
  label,
  recorded,
  pinned,
  sharedTerritory,
  navigation,
  change,
  recordDoor,
}: {
  street: TerritoryStreet | undefined
  label: string
  recorded: TerritoryDoor | undefined
  pinned: boolean
  sharedTerritory: boolean
  navigation: NativeStackNavigationProp<RootStackParamList, 'TerritoryStreet'>
  change: (apply: (current: TerritoryStreet) => TerritoryStreet) => void
  recordDoor: (
    outcome: DoorOutcome,
    options?: {
      described?: string
      contactId?: string
      label?: string
      onPinned?: (coordinate: Coordinate) => void
    }
  ) => void
}) {
  const contacts = useContacts((state) => state.contacts)
  const addContact = useContacts((state) => state.addContact)
  const updateContact = useContacts((state) => state.updateContact)
  const addConversation = useConversations((state) => state.addConversation)
  const dataProtectionMode = usePreferences((state) => state.dataProtectionMode)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [pending, setPending] = useState<PendingLink | null>(null)

  const contactsById = new Map(contacts.map((contact) => [contact.id, contact]))

  const contactForDoor = (door: TerritoryDoor | undefined) =>
    door?.contactId ? contactsById.get(door.contactId) : undefined

  useEffect(() => {
    if (!pending) return
    if (!contacts.some((contact) => contact.id === pending.contactId)) return
    const { contactId, doorId, label: doorLabel } = pending
    setPending(null)
    if (doorId) {
      change((current) => linkDoorContact(current, doorId, contactId))
    } else if (street) {
      const existing = street.doors.find(
        (door) => door.label === doorLabel.trim()
      )
      if (existing) {
        change((current) => linkDoorContact(current, existing.id, contactId))
      } else {
        recordDoor('spoke', { contactId, label: doorLabel })
      }
    }
  }, [change, contacts, pending, recordDoor, street])

  const addressFor = (targetLabel: string, door?: TerritoryDoor) => {
    if (!street) return targetLabel.trim()
    return street.numbering === 'none'
      ? street.name
      : formatDoorAddress(street, door ?? { label: targetLabel.trim() })
  }

  const openContactDetails = (contactId: string) =>
    navigation.navigate('Contact Details', { id: contactId })

  const openFullForm = ({
    targetLabel = label,
    door = recorded,
    name = '',
    note = '',
  }: {
    targetLabel?: string
    door?: TerritoryDoor
    name?: string
    note?: string
  } = {}) => {
    const id = Crypto.randomUUID()
    setDraft(null)
    setPending({
      contactId: id,
      doorId: door?.id,
      label: targetLabel.trim(),
    })
    navigation.navigate('Contact Form', {
      id,
      name: name.trim() || undefined,
      initialAddressLine: addressFor(targetLabel, door),
      initialCoordinate: door?.coordinate,
      initialNote: note.trim() || undefined,
      returnOnSave: true,
    })
  }

  const openQuickOrContact = () => {
    const existing = contactForDoor(recorded)
    if (existing) {
      openContactDetails(existing.id)
      return
    }
    if (dataProtectionMode) {
      openFullForm()
      return
    }
    setDraft({ name: '', note: '' })
  }

  const buildPayload = (
    contactId: string,
    name: string,
    note: string,
    addressLine: string,
    coordinate?: Coordinate
  ): { contact: Contact; visit: Visit } => {
    const now = new Date()
    const contact: Contact = {
      id: contactId,
      name: name.trim() || addressLine,
      createdAt: now,
      address: { line1: addressLine },
      ...(coordinate && {
        coordinate,
        userDraggedCoordinate: true,
      }),
      customFields: {},
    }
    const visit: Visit = {
      id: Crypto.randomUUID(),
      contact: { id: contactId },
      date: now,
      isBibleStudy: false,
      ...(note.trim() ? { note: note.trim() } : {}),
    }
    return { contact, visit }
  }

  const saveQuickContact = () => {
    if (!draft || !street) return
    const addressLine = addressFor(label, recorded)
    const id = Crypto.randomUUID()
    const { contact, visit } = buildPayload(
      id,
      draft.name,
      draft.note,
      addressLine,
      recorded?.coordinate
    )
    addContact(contact)
    addConversation(visit)
    analytics.capture('contact_created', {
      custom_field_count: 0,
      has_address: true,
      has_location: !!contact.coordinate,
    })
    setDraft(null)
    recordDoor('spoke', {
      contactId: id,
      onPinned: contact.coordinate
        ? undefined
        : (coordinate) => {
            const latest = useContacts
              .getState()
              .contacts.find((item) => item.id === id)
            if (latest && !latest.coordinate)
              updateContact({
                id,
                coordinate,
                userDraggedCoordinate: true,
              })
          },
    })
    toast.success(
      i18n.t('territories.quickContact.savedToast', { name: contact.name })
    )
  }

  const passQuickContact = () => {
    if (!draft || !street || dataProtectionMode) return
    const addressLine = addressFor(label, recorded)
    const { contact, visit } = buildPayload(
      Crypto.randomUUID(),
      draft.name,
      draft.note,
      addressLine,
      recorded?.coordinate
    )
    setDraft(null)
    recordDoor('spoke')
    void shareContactPayload(contact, [visit])
  }

  const passSavedContact = (contact: Contact) => {
    if (dataProtectionMode) return
    const visits = useConversations
      .getState()
      .conversations.filter((visit) => visit.contact.id === contact.id)
    const { customFieldDefs } = useContacts.getState()
    void shareContactPayload(contact, visits, customFieldDefs)
  }

  const quickContact: DoorQuickContact | null =
    draft && street
      ? {
          address: addressFor(label, recorded),
          pinned: pinned || Boolean(recorded?.coordinate),
          name: draft.name,
          note: draft.note,
          sharedTerritory,
          canPass: !dataProtectionMode,
          onChangeName: (name) =>
            setDraft((current) => (current ? { ...current, name } : null)),
          onChangeNote: (note) =>
            setDraft((current) => (current ? { ...current, note } : null)),
          onSave: saveQuickContact,
          onPass: passQuickContact,
          onOpenFullForm: () =>
            openFullForm({ name: draft.name, note: draft.note }),
          onBack: () => setDraft(null),
        }
      : null

  return {
    canPass: !dataProtectionMode,
    contactForDoor,
    quickContact,
    closeQuickContact: () => setDraft(null),
    openQuickOrContact,
    openFullForm,
    openContactDetails,
    passSavedContact,
  }
}
