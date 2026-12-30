import { useSharedContacts } from '@/contexts/sharedContacts'
import { formatNoteAccessWho } from '@/hooks/useContactNotes'
import { useOpenNoteEditor } from '@/hooks/useOpenNoteEditor'
import { canonicalJson } from '@/lib/canonicalJson'
import confirmDestructive from '@/lib/confirmDestructive'
import i18n from '@/lib/locales'
import { isRichTextEmpty, richTextImages } from '@/lib/richText/inspect'
import { richTextFromDoc } from '@/lib/richText/notes'
import { deleteUnreferencedNoteImages } from '@/stores/noteImages'
import { usePreferences } from '@/stores/preferences'
import { toast } from '@/stores/toasts'
import type { RichTextDoc } from '@/types/richText'
import type { ContactNoteItem, NoteVisibility } from '@/types/visit'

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
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)

  const openNote = (visibility: NoteVisibility, entry?: ContactNoteItem) => {
    const isPrivate = visibility === 'private'
    const visitId = entry?.visitId ?? targetVisitId
    if (!isPrivate && (!visitId || (!entry && !canAddShared))) return

    const initial = entry?.noteDoc.doc ?? EMPTY_DOC
    const images = new Set(richTextImages(initial).map((image) => image.id))
    let draft = initial

    openEditor({
      surface: 'visit',
      doc: initial,
      title: isPrivate
        ? i18n.t('sharedContacts.addPrivateNoteTitle')
        : entry
          ? i18n.t('sharedContacts.editVisitNoteTitle')
          : who
            ? i18n.t('sharedContacts.addSharedNoteWithNames', { who })
            : i18n.t('sharedContacts.addVisitNoteTitle'),
      placeholder: isPrivate
        ? i18n.t('sharedContacts.addPrivateNotePlaceholder')
        : i18n.t('sharedContacts.addVisitNotePlaceholder'),
      allowImages: isPrivate && !dataProtectionMode,
      onChange: (doc) => {
        draft = doc
        for (const image of richTextImages(doc)) images.add(image.id)
      },
      onClose: () => {
        if (canonicalJson(initial) !== canonicalJson(draft)) {
          const { note, noteDoc } = richTextFromDoc(draft)
          if (entry) {
            if (!isPrivate && !note) confirmDelete(entry)
            else updateInlineNoteDoc(entry, note, noteDoc)
          } else if (isPrivate && !isRichTextEmpty(draft)) {
            addPrivateNote({ contactId, visitId, note, noteDoc })
          } else if (!isPrivate && note && visitId) {
            const input = { contactId, visitId, note, noteDoc }
            void addSharedVisitNote(input)
              .catch(() => false)
              .then((saved) => {
                if (!saved && addPrivateNote(input)) {
                  toast.error(i18n.t('sharedContacts.noteSavedPrivately'))
                }
              })
          }
        }
        if (images.size) void deleteUnreferencedNoteImages(images)
      },
    })
  }

  const openAddShared = () => openNote('shared')
  const openAddPrivate = () => openNote('private')
  const openEdit = (entry: ContactNoteItem) => openNote(entry.visibility, entry)

  const reportFailure = (saved: boolean) => {
    if (!saved) toast.error(i18n.t('sharedContacts.noteChangeFailed'))
  }

  const toggleVisibility = (entry: ContactNoteItem) => {
    const next = entry.visibility === 'private' ? 'shared' : 'private'
    void setNoteVisibility({
      contactId,
      visitId: entry.visitId ?? targetVisitId,
      entryId: entry.id,
      visibility: next,
    })
      .catch(() => false)
      .then(reportFailure)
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
          void deleteUnreferencedNoteImages(
            new Set(richTextImages(entry.noteDoc.doc).map((image) => image.id))
          )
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
          .catch(() => false)
          .then(reportFailure)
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
      .catch(() => false)
      .then(reportFailure)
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
