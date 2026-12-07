import moment from 'moment'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET } from '@/stores/preferences'
import { reminderRequestId } from '@/lib/reminderSchedule'
import { offsetToMinutes, reminderFireDate } from '@/lib/notificationOffset'
import { parseDay } from '@/features/scribe/tools/shared'
import type { DraftEffectOf } from '@/features/scribe/proposals/model'
import type {
  ApplyContext,
  ApplyOutcome,
  UndoOutcome,
  VisitSnapshot,
} from '@/features/scribe/proposals/effects/types'
import type { Visit } from '@/types/visit'

const atTimeOfDay = (day: string, now: Date): Date => {
  const time = moment(now)
  return parseDay(day)
    .hours(time.hours())
    .minutes(time.minutes())
    .seconds(0)
    .milliseconds(0)
    .toDate()
}

export function applyVisitCreate(
  draft: DraftEffectOf<'visit.create'>,
  ctx: ApplyContext
): ApplyOutcome {
  const contactId =
    draft.contact.type === 'existing'
      ? draft.contact.id
      : ctx.bound.get(draft.contact.ref)
  if (
    !contactId ||
    !useContacts.getState().contacts.some((contact) => contact.id === contactId)
  )
    return { status: 'skipped', reason: 'missing' }
  const id = ctx.newId()
  let followUp: Visit['followUp']
  if (draft.followUp) {
    const date = atTimeOfDay(draft.followUp.date, ctx.now)
    const notifyMe = ctx.prefs.returnVisitAlwaysNotify
    const minutes = notifyMe
      ? offsetToMinutes(
          ctx.prefs.returnVisitNotificationOffset ??
            DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET
        )
      : null
    followUp = {
      date,
      notifyMe,
      ...(draft.followUp.topic ? { topic: draft.followUp.topic } : {}),
      reminderOffsetMinutes: minutes ?? undefined,
      notifications:
        minutes === null
          ? []
          : [
              {
                id: reminderRequestId('visit', id),
                date: reminderFireDate(date, minutes),
              },
            ],
    }
  }
  const visit: Visit = {
    id,
    contact: { id: contactId },
    date: atTimeOfDay(draft.date, ctx.now),
    isBibleStudy: draft.bibleStudy,
    ...(draft.notAtHome ? { notAtHome: true } : {}),
    ...(draft.note ? { note: draft.note } : {}),
    ...(followUp ? { followUp } : {}),
  }
  useConversations.getState().addConversation(visit)
  return { status: 'applied', undo: { kind: 'visit.create', visitId: id } }
}

export function undoVisitCreate(visitId: string): UndoOutcome {
  const { conversations, deleteConversation } = useConversations.getState()
  if (!conversations.some((visit) => visit.id === visitId)) return 'gone'
  deleteConversation(visitId)
  return 'undone'
}

const findVisit = (id: string) =>
  useConversations.getState().conversations.find((visit) => visit.id === id)

const snapshotOf = (visit: Visit): VisitSnapshot => ({
  contactId: visit.contact.id,
  dateIso: new Date(visit.date).toISOString(),
  isBibleStudy: !!visit.isBibleStudy,
  notAtHome: !!visit.notAtHome,
  note: visit.note ?? null,
  noteDoc: visit.noteDoc ?? null,
  followUp: visit.followUp
    ? structuredClone({
        ...visit.followUp,
        date: new Date(visit.followUp.date),
        ...(visit.followUp.autoRescheduledFrom
          ? {
              autoRescheduledFrom: new Date(visit.followUp.autoRescheduledFrom),
            }
          : {}),
        ...(visit.followUp.notifications
          ? {
              notifications: visit.followUp.notifications.map((n) => ({
                ...n,
                date: new Date(n.date),
              })),
            }
          : {}),
      })
    : null,
  customFields: visit.customFields ? { ...visit.customFields } : null,
})

const fromSnapshot = (id: string, snapshot: VisitSnapshot): Visit => ({
  id,
  contact: { id: snapshot.contactId },
  date: new Date(snapshot.dateIso),
  isBibleStudy: snapshot.isBibleStudy,
  ...(snapshot.notAtHome ? { notAtHome: true } : {}),
  ...(snapshot.note ? { note: snapshot.note } : {}),
  ...(snapshot.noteDoc ? { noteDoc: snapshot.noteDoc } : {}),
  ...(snapshot.followUp
    ? {
        followUp: {
          ...snapshot.followUp,
          date: new Date(snapshot.followUp.date),
          ...(snapshot.followUp.autoRescheduledFrom
            ? {
                autoRescheduledFrom: new Date(
                  snapshot.followUp.autoRescheduledFrom
                ),
              }
            : {}),
          ...(snapshot.followUp.notifications
            ? {
                notifications: snapshot.followUp.notifications.map((n) => ({
                  ...n,
                  date: new Date(n.date),
                })),
              }
            : {}),
        },
      }
    : {}),
  ...(snapshot.customFields
    ? { customFields: { ...snapshot.customFields } }
    : {}),
})

const editedSince = (visit: Visit, after: VisitSnapshot): boolean => {
  const now = snapshotOf(visit)
  const nowFollowUpDate = now.followUp
    ? new Date(now.followUp.date).toISOString()
    : null
  const afterFollowUpDate = after.followUp
    ? new Date(after.followUp.date).toISOString()
    : null
  return (
    now.dateIso !== after.dateIso ||
    now.isBibleStudy !== after.isBibleStudy ||
    now.notAtHome !== after.notAtHome ||
    now.note !== after.note ||
    JSON.stringify(now.noteDoc) !== JSON.stringify(after.noteDoc) ||
    nowFollowUpDate !== afterFollowUpDate ||
    (now.followUp?.topic ?? null) !== (after.followUp?.topic ?? null) ||
    !!now.followUp?.dismissed !== !!after.followUp?.dismissed
  )
}

export function applyVisitUpdate(
  draft: DraftEffectOf<'visit.update'>,
  ctx: ApplyContext
): ApplyOutcome {
  const visit = findVisit(draft.visitId)
  if (!visit) return { status: 'skipped', reason: 'missing' }
  if ((visit.updatedAt ?? null) !== draft.expectUpdatedAt)
    return { status: 'skipped', reason: 'changed' }
  const before = snapshotOf(visit)
  const { set } = draft

  let followUp = visit.followUp
  if (set.dismissFollowUp) {
    if (visit.followUp) {
      followUp = { ...visit.followUp, notifications: [], dismissed: true }
    }
  } else if (
    set.followUpDate !== undefined ||
    set.followUpTopic !== undefined
  ) {
    const existing = visit.followUp
    const baseTime = existing?.date ? new Date(existing.date) : ctx.now
    const date = set.followUpDate
      ? atTimeOfDay(set.followUpDate, baseTime)
      : existing
        ? new Date(existing.date)
        : atTimeOfDay(draft.visitDate, ctx.now)
    const notifyMe = existing
      ? existing.notifyMe
      : ctx.prefs.returnVisitAlwaysNotify
    const offset = notifyMe
      ? (existing?.reminderOffsetMinutes ??
        offsetToMinutes(
          ctx.prefs.returnVisitNotificationOffset ??
            DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET
        ))
      : null
    const topic =
      set.followUpTopic !== undefined
        ? (set.followUpTopic ?? undefined)
        : existing?.topic
    followUp = {
      ...(existing ?? {}),
      date,
      notifyMe,
      topic,
      dismissed: false,
      autoRescheduledFrom: undefined,
      autoRescheduledAt: undefined,
      autoRescheduleCount: undefined,
      autoRescheduleSkippedAt: undefined,
      reminderOffsetMinutes: offset ?? undefined,
      notifications:
        offset === null
          ? []
          : [
              {
                id: reminderRequestId('visit', visit.id),
                date: reminderFireDate(date, offset),
              },
            ],
    }
  }

  useConversations.getState().updateConversation({
    id: visit.id,
    ...(set.date !== undefined
      ? { date: atTimeOfDay(set.date, new Date(visit.date)) }
      : {}),
    ...(set.bibleStudy !== undefined ? { isBibleStudy: set.bibleStudy } : {}),
    ...(set.notAtHome !== undefined
      ? { notAtHome: set.notAtHome || undefined }
      : {}),
    ...(set.note !== undefined
      ? { note: set.note ?? undefined, noteDoc: undefined }
      : {}),
    followUp,
  })
  const updated = findVisit(visit.id)
  return {
    status: 'applied',
    undo: {
      kind: 'visit.update',
      visitId: visit.id,
      before,
      afterUpdatedAt: updated?.updatedAt ?? null,
      ...(updated ? { after: snapshotOf(updated) } : {}),
    },
  }
}

export function undoVisitUpdate(
  visitId: string,
  before: VisitSnapshot,
  afterUpdatedAt: number | null,
  after?: VisitSnapshot
): UndoOutcome {
  const visit = findVisit(visitId)
  if (!visit) return 'gone'
  if (
    after
      ? editedSince(visit, after)
      : (visit.updatedAt ?? null) !== afterUpdatedAt
  )
    return 'kept'
  const restored = fromSnapshot(visitId, before)
  useConversations.getState().updateConversation({
    id: visitId,
    date: restored.date,
    isBibleStudy: restored.isBibleStudy,
    notAtHome: restored.notAtHome,
    note: restored.note,
    noteDoc: restored.noteDoc,
    followUp: restored.followUp,
  })
  return 'undone'
}

export function applyVisitDelete(
  draft: DraftEffectOf<'visit.delete'>
): ApplyOutcome {
  const visit = findVisit(draft.visitId)
  if (!visit) return { status: 'skipped', reason: 'missing' }
  if ((visit.updatedAt ?? null) !== draft.expectUpdatedAt)
    return { status: 'skipped', reason: 'changed' }
  const snapshot = snapshotOf(visit)
  useConversations.getState().deleteConversation(visit.id)
  return {
    status: 'applied',
    undo: { kind: 'visit.delete', visitId: visit.id, visit: snapshot },
  }
}

export function undoVisitDelete(
  visitId: string,
  snapshot: VisitSnapshot
): UndoOutcome {
  if (findVisit(visitId)) return 'kept'
  useConversations.getState().addConversation(fromSnapshot(visitId, snapshot))
  return 'undone'
}
