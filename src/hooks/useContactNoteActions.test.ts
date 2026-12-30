import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useContactNoteActions } from '@/hooks/useContactNoteActions'
import type { NoteEditorOptions } from '@/lib/richText/noteEditorSession'
import { richTextFromPlainText } from '@/lib/richText/notes'
import type { ContactNoteItem } from '@/types/visit'

const editor = vi.hoisted(() => vi.fn<(options: NoteEditorOptions) => void>())
const actions = vi.hoisted(() => ({
  addPrivateNote: vi.fn(() => 'new-id'),
  editPrivateNote: vi.fn(() => true),
  addSharedVisitNote: vi.fn(async () => true),
  editSharedVisitNote: vi.fn(async () => true),
}))
vi.mock('@/contexts/sharedContacts', () => ({
  useSharedContacts: () => actions,
}))
vi.mock('@/hooks/useContactNotes', () => ({ formatNoteAccessWho: () => '' }))
vi.mock('@/hooks/useOpenNoteEditor', () => ({
  useOpenNoteEditor: () => editor,
}))
vi.mock('@/lib/confirmDestructive', () => ({ default: vi.fn() }))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/stores/preferences', () => ({ usePreferences: () => false }))
vi.mock('@/stores/toasts', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/stores/noteImages', () => ({
  deleteUnreferencedNoteImages: vi.fn(),
}))

const options = {
  contactId: 'contact',
  targetVisitId: 'visit',
  sharedAccessNames: [],
  canAddShared: true,
}
const original: ContactNoteItem = {
  id: 'entry',
  contactId: 'contact',
  visitId: 'visit',
  visibility: 'private',
  authorName: 'You',
  isMine: true,
  canModerate: true,
  createdAt: 1,
  updatedAt: 1,
  note: 'Original',
  noteDoc: richTextFromPlainText('Original'),
  accessNames: [],
}
const session = () => editor.mock.calls[0][0]
beforeEach(() => vi.clearAllMocks())

describe('contact note editor', () => {
  it.each(['private', 'shared'] as const)(
    'commits the final %s note once after typing, blur and Done',
    (visibility) => {
      const { openAddPrivate, openAddShared } = useContactNoteActions(options)
      const isPrivate = visibility === 'private'
      if (isPrivate) openAddPrivate()
      else openAddShared()
      const save = isPrivate
        ? actions.addPrivateNote
        : actions.addSharedVisitNote
      const { onChange, onClose, allowImages } = session()
      onChange(richTextFromPlainText('Test').doc)
      onChange(richTextFromPlainText('Testing').doc)
      onChange(richTextFromPlainText('Testing').doc)
      expect(save).not.toHaveBeenCalled()
      onClose?.()
      expect(save).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          contactId: 'contact',
          visitId: 'visit',
          note: 'Testing',
        })
      )
      expect(allowImages).toBe(isPrivate)
    }
  )

  it('keeps one private copy when a new shared note cannot be sent', async () => {
    actions.addSharedVisitNote.mockRejectedValueOnce(new Error('offline'))
    useContactNoteActions(options).openAddShared()
    session().onChange(original.noteDoc.doc)
    session().onClose?.()
    await vi.waitFor(() =>
      expect(actions.addPrivateNote).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ visitId: 'visit', note: 'Original' })
      )
    )
  })

  it('does not publish a discarded draft or re-save an unchanged note', () => {
    const { openAddShared, openEdit } = useContactNoteActions(options)
    openAddShared()
    session().onChange(original.noteDoc.doc)
    session().onChange(session().doc)
    session().onClose?.()
    expect(actions.addSharedVisitNote).not.toHaveBeenCalled()
    editor.mockClear()
    openEdit(original)
    session().onChange(session().doc)
    session().onClose?.()
    expect(actions.editPrivateNote).not.toHaveBeenCalled()
  })

  it('can clear and replace a private note with a picture in one edit', () => {
    useContactNoteActions(options).openEdit(original)
    const { onChange, onClose, allowImages } = session()
    expect(allowImages).toBe(true)
    onChange(richTextFromPlainText('').doc)
    const doc = {
      type: 'doc',
      content: [
        { type: 'image', attrs: { id: 'photo-1234', width: 100, height: 100 } },
      ],
    } as const
    onChange({ type: 'doc', content: [...doc.content] })
    onClose?.()
    expect(actions.editPrivateNote).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        entryId: 'entry',
        note: '',
        noteDoc: expect.objectContaining({ doc }),
      })
    )
  })
})
