import { useOpenNoteEditor } from '@/hooks/useOpenNoteEditor'
import { analytics } from '@/lib/analytics'
import { canonicalJson } from '@/lib/canonicalJson'
import i18n from '@/lib/locales'
import { richTextImages } from '@/lib/richText/inspect'
import { getNoteDoc, hasNote, noteFields } from '@/lib/richText/notes'
import type { RoutineSettings } from '@/lib/routine/habits'
import { noteTiming, occurrenceDay, routineNoteId } from '@/lib/routine/notes'
import {
  deleteUnreferencedNoteImages,
  noteImageIdsOf,
} from '@/stores/noteImages'
import useRoutine from '@/stores/routine'
import type { RoutineHabit } from '@/types/routine'
import { routineNoteEditorTitle } from '@/features/routine/lib/noteLabels'

export default function useOpenRoutineNote({
  today,
  settings,
}: {
  today: string
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
}) {
  const openEditor = useOpenNoteEditor()

  return (
    habit: RoutineHabit,
    day: string,
    options: { hasEntry?: boolean } = {}
  ) => {
    const targetDay = options.hasEntry
      ? day
      : occurrenceDay(habit, day, settings)
    const id = routineNoteId(habit, targetDay)
    const before = useRoutine
      .getState()
      .routineNotes.find((note) => note.id === id)
    const beforeNote = before?.note
    const beforeDocJson = canonicalJson(before?.noteDoc)
    const sessionImages = noteImageIdsOf([before])

    openEditor({
      surface: 'routine',
      doc: getNoteDoc(before ?? {}),
      title: routineNoteEditorTitle({
        habit,
        day: targetDay,
        today,
        settings,
        hasEntry: options.hasEntry,
      }),
      placeholder: i18n.t('routine.notes.placeholder'),
      allowImages: true,
      onChange: (doc) => {
        for (const image of richTextImages(doc)) sessionImages.add(image.id)
        useRoutine.getState().setNote(habit, targetDay, noteFields(doc))
      },
      onClose: () => {
        const after = useRoutine
          .getState()
          .routineNotes.find((note) => note.id === id)
        void deleteUnreferencedNoteImages(sessionImages)
        if (!after || !hasNote(after)) return
        const changed =
          after.note !== beforeNote ||
          canonicalJson(after.noteDoc) !== beforeDocJson
        if (!changed) return
        analytics.capture('routine_note_saved', {
          habit,
          timing: noteTiming(habit, targetDay, today),
          is_new: !before,
          has_formatting: !!after.noteDoc,
          note_photos: after.noteDoc
            ? richTextImages(after.noteDoc.doc).length
            : 0,
        })
      },
    })
  }
}
