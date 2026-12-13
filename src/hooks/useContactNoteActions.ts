import { useSharedContacts } from '@/contexts/sharedContacts'
import { formatNoteAccessWho } from '@/hooks/useContactNotes'
import { useOpenNoteEditor } from '@/hooks/useOpenNoteEditor'
import confirmDestructive from '@/lib/confirmDestructive'
import i18n from '@/lib/locales'
import { richTextFromDoc } from '@/lib/richText/notes'
import type { RichTextDoc } from '@/types/richText'
import type { ContactNoteItem } from '@/types/visit'

const EMPTY_DOC: RichTextDoc = { type: 'doc', content: [{ type: 'paragraph' }] }

export function useContactNoteActions({
  contactId,
  targetVisitId,
  sharedAccessNames,
  canAddShared,
}: {
  contactId: string
  targetVisitId?: string
  sharedAccessNames: string[]
  canAddShared: boolean
}) {
  const openEditor = useOpenNoteEditor()
  const {
    addSharedVisitNote,
    editSharedVisitNote,
    deleteSharedVisitNote,
    addPrivateNote,
    editPrivateNote,
    deletePrivateNote,
    setNoteVisibility,
  } = useSharedContacts()

  const who = formatNoteAccessWho(sharedAccessNames)

  const openAddShared = () => {
    if (!targetVisitId || !canAddShared) return
    openEditor({
      surface: 'visit',
      doc: EMPTY_DOC,
      title: who
        ? i18n.t('sharedContacts.addSharedNoteWithNames', { who })
        : i18n.t('sharedContacts.addVisitNoteTitle'),
      placeholder: i18n.t('sharedContacts.addVisitNotePlaceholder'),
      allowImages: false,
      onChange: (doc) => {
        const { note, noteDoc } = richTextFromDoc(doc)
        if (!note) return
        void addSharedVisitNote({
          contactId,
          visitId: targetVisitId,
          note,
          noteDoc,
        })
      },
    })
  }

  const openAddPrivate = () => {
    openEditor({
      surface: 'visit',
      doc: EMPTY_DOC,
      title: i18n.t('sharedContacts.addPrivateNoteTitle'),
      placeholder: i18n.t('sharedContacts.addPrivateNotePlaceholder'),
      allowImages: false,
      onChange: (doc) => {
        const { note, noteDoc } = richTextFromDoc(doc)
        if (!note) return
        addPrivateNote({
          contactId,
          visitId: targetVisitId,
          note,
          noteDoc,
        })
      },
    })
  }

  const openEdit = (entry: ContactNoteItem) => {
    openEditor({
      surface: 'visit',
      doc: entry.noteDoc.doc,
      title:
        entry.visibility === 'private'
          ? i18n.t('sharedContacts.addPrivateNoteTitle')
          : i18n.t('sharedContacts.editVisitNoteTitle'),
      placeholder:
        entry.visibility === 'private'
          ? i18n.t('sharedContacts.addPrivateNotePlaceholder')
          : i18n.t('sharedContacts.addVisitNotePlaceholder'),
      allowImages: false,
      onChange: (doc) => {
        const { note, noteDoc } = richTextFromDoc(doc)
        if (entry.visibility === 'private') {
          editPrivateNote({
            contactId,
            entryId: entry.id,
            note,
            noteDoc,
          })
          return
        }
        if (!entry.visitId) return
        void editSharedVisitNote({
          contactId,
          visitId: entry.visitId,
          entryId: entry.id,
          note,
          noteDoc,
        })
      },
    })
  }

  const toggleVisibility = (entry: ContactNoteItem) => {
    const next = entry.visibility === 'private' ? 'shared' : 'private'
    void setNoteVisibility({
      contactId,
      visitId: entry.visitId ?? targetVisitId,
      entryId: entry.id,
      visibility: next,
    })
  }

  const confirmDelete = (entry: ContactNoteItem) => {
    if (entry.visibility === 'private') {
      confirmDestructive({
        title: i18n.t('sharedContacts.deletePrivateNoteTitle'),
        description: i18n.t('sharedContacts.deletePrivateNoteDesc'),
        onConfirm: () => {
          deletePrivateNote({
            contactId,
            entryId: entry.id,
          })
        },
      })
      return
    }
    if (!entry.visitId) return
    const visitId = entry.visitId
    confirmDestructive({
      title: i18n.t('sharedContacts.deleteVisitNoteTitle'),
      description: i18n.t('sharedContacts.deleteVisitNoteDesc', {
        name: entry.authorName,
      }),
      onConfirm: () => {
        void deleteSharedVisitNote({
          contactId,
          visitId,
          entryId: entry.id,
        })
      },
    })
  }

  const updateInlineNoteDoc = (
    entry: ContactNoteItem,
    note: string,
    noteDoc: ContactNoteItem['noteDoc']
  ) => {
    if (entry.visibility === 'private') {
      editPrivateNote({
        contactId,
        entryId: entry.id,
        note,
        noteDoc,
      })
      return
    }
    if (!entry.visitId) return
    void editSharedVisitNote({
      contactId,
      visitId: entry.visitId,
      entryId: entry.id,
      note,
      noteDoc,
    })
  }

  return {
    openAddShared,
    openAddPrivate,
    openEdit,
    toggleVisibility,
    confirmDelete,
    updateInlineNoteDoc,
  }
}
