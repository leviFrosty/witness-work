import { z } from 'zod/v4'
import {
  defineWriteTool,
  type ToolContext,
} from '@/features/scribe/tools/types'
import {
  addDays,
  optionalDay,
  optionalRef,
  PROTECTED_NOT_AT_HOME_ERROR,
  resolveContact,
  spoken,
  visitsFor,
} from '@/features/scribe/tools/shared'
import { localDayKey } from '@/features/scribe/runtime/snapshot'
import { isOwnVisit } from '@/lib/conversations'
import type { Visit } from '@/types/visit'
import type { VisitFields } from '@/features/scribe/proposals/model'

const FOLLOW_UP_MAX_DAYS = 365
const MAX_LISTED = 5

export default defineWriteTool({
  name: 'visits_update',
  area: 'visits',
  description:
    "Propose changing an existing Visit or rescheduling/dismissing a Contact's Follow-up. Send visitRef (from visits_list) or contactRef (resolves their active Follow-up or latest Visit without listing first). Null keeps a field; set dismissFollowUp true to clear a Follow-up.",
  input: z.strictObject({
    visitRef: optionalRef,
    contactRef: optionalRef,
    date: optionalDay,
    bibleStudy: z.boolean().nullable(),
    notAtHome: z.boolean().nullable(),
    note: z.string().max(1000).nullable(),
    followUpDate: optionalDay,
    followUpTopic: z.string().max(120).nullable(),
    dismissFollowUp: z.boolean(),
    dateSpoken: spoken,
    followUpDateSpoken: spoken,
  }),
  propose: (input, ctx) => {
    if ((input.visitRef === null) === (input.contactRef === null))
      return {
        ok: false,
        error: 'Send exactly one of visitRef or contactRef; the other null.',
      }
    if (
      input.dismissFollowUp &&
      (input.followUpDate !== null || input.followUpTopic !== null)
    )
      return {
        ok: false,
        error:
          'To dismiss a follow-up, send dismissFollowUp true with followUpDate and followUpTopic null.',
      }

    const targetsFollowUp =
      input.dismissFollowUp ||
      input.followUpDate !== null ||
      input.followUpTopic !== null
    const found = input.visitRef
      ? resolveVisitByRef(ctx, input.visitRef)
      : resolveVisitByContact(ctx, input.contactRef!, targetsFollowUp)
    if (!found.ok) return found
    const { visit } = found

    const currentDate = localDayKey(visit.date)
    const nextDate = input.date ?? currentDate
    if (nextDate > ctx.today)
      return {
        ok: false,
        error: `${nextDate} is after today (${ctx.today}). Use followUpDate to schedule a future return visit.`,
      }
    const nextNotAtHome = input.notAtHome ?? !!visit.notAtHome
    const nextStudy = input.bibleStudy ?? !!visit.isBibleStudy
    if (nextNotAtHome && ctx.dataProtection)
      return { ok: false, error: PROTECTED_NOT_AT_HOME_ERROR }
    if (nextNotAtHome && nextStudy)
      return { ok: false, error: "A Not at Home visit can't be a Bible study." }

    const activeFollowUp =
      visit.followUp && !visit.followUp.dismissed ? visit.followUp : null
    if (input.dismissFollowUp && !activeFollowUp)
      return {
        ok: false,
        error: 'That visit has no active follow-up to dismiss.',
      }
    if (
      input.followUpTopic !== null &&
      input.followUpDate === null &&
      !activeFollowUp
    )
      return {
        ok: false,
        error:
          'Send followUpDate when adding a follow-up to a visit that has none.',
      }
    const currentFollowUpDate = activeFollowUp
      ? localDayKey(activeFollowUp.date)
      : null
    const nextFollowUpDate = input.dismissFollowUp
      ? null
      : (input.followUpDate ?? currentFollowUpDate)
    if (
      (input.date !== null || input.followUpDate !== null) &&
      nextFollowUpDate !== null &&
      nextFollowUpDate < nextDate
    )
      return {
        ok: false,
        error:
          input.followUpDate === null
            ? `The active follow-up (${currentFollowUpDate}) would be before the visit date (${nextDate}). Update followUpDate or set dismissFollowUp true.`
            : 'The follow-up date must be on or after the visit date.',
      }
    if (
      input.followUpDate !== null &&
      input.followUpDate > addDays(ctx.today, FOLLOW_UP_MAX_DAYS)
    )
      return {
        ok: false,
        error: 'The follow-up is too far ahead; plan it within a year.',
      }

    const current: Required<VisitFields> = {
      date: currentDate,
      notAtHome: !!visit.notAtHome,
      bibleStudy: !!visit.isBibleStudy,
      note: visit.note ?? null,
      followUpDate: currentFollowUpDate,
      followUpTopic: activeFollowUp?.topic ?? null,
      dismissFollowUp: false,
    }

    const set: VisitFields = {}
    const before: VisitFields = {}
    const change = <K extends keyof VisitFields>(
      key: K,
      value: VisitFields[K] | undefined
    ) => {
      if (value === undefined || value === current[key]) return
      set[key] = value
      before[key] = current[key]
    }
    change('date', input.date ?? undefined)
    change('notAtHome', input.notAtHome ?? undefined)
    change('bibleStudy', input.bibleStudy ?? undefined)
    change('note', input.note === null ? undefined : input.note.trim() || null)
    if (input.dismissFollowUp) {
      set.dismissFollowUp = true
      before.dismissFollowUp = false
    } else {
      change('followUpDate', input.followUpDate ?? undefined)
      change(
        'followUpTopic',
        input.followUpTopic === null
          ? undefined
          : input.followUpTopic.trim() || null
      )
    }

    if (!Object.keys(set).length)
      return {
        ok: false,
        error:
          'Nothing would change. Send the fields to change, or no call at all.',
      }

    return {
      ok: true,
      effects: [
        {
          kind: 'visit.update',
          visitId: visit.id,
          contactId: visit.contact.id,
          visitDate: currentDate,
          expectUpdatedAt: visit.updatedAt ?? null,
          set,
          before,
          spoken: { date: input.dateSpoken, time: null },
          followUpSpoken: { date: input.followUpDateSpoken, time: null },
        },
      ],
    }
  },
})

export function resolveVisitByRef(
  ctx: ToolContext,
  visitRef: string
): { ok: true; visit: Visit } | { ok: false; error: string } {
  const resolved = ctx.refs.resolve(visitRef)
  if (!resolved || resolved.kind !== 'v')
    return {
      ok: false,
      error: `Unknown visit ref ${visitRef}. Use a v ref from visits_list.`,
    }
  const visit = ctx.stores.visits.find(
    (candidate) => candidate.id === resolved.id
  )
  if (!visit)
    return {
      ok: false,
      error: `Visit ${visitRef} no longer exists. List visits again.`,
    }
  if (!isOwnVisit(visit))
    return {
      ok: false,
      error: 'Shared visits from buddies cannot be changed.',
    }
  return { ok: true, visit }
}

function resolveVisitByContact(
  ctx: ToolContext,
  contactRef: string,
  targetsFollowUp: boolean
): { ok: true; visit: Visit } | { ok: false; error: string } {
  const contact = resolveContact(ctx, contactRef, { allowPending: false })
  if (!contact.ok) return contact
  const own = visitsFor(ctx.stores.visits, contact.contact!.id).filter(
    isOwnVisit
  )
  if (!own.length)
    return {
      ok: false,
      error: `${contact.name} has no logged visits yet. Log one with visits_log.`,
    }
  if (targetsFollowUp) {
    const withActiveFollowUp = own.filter(
      (visit) => visit.followUp && !visit.followUp.dismissed
    )
    if (withActiveFollowUp.length === 1)
      return { ok: true, visit: withActiveFollowUp[0] }
    if (withActiveFollowUp.length > 1) {
      const listed = withActiveFollowUp
        .slice(0, MAX_LISTED)
        .map(
          (v) =>
            `${ctx.refs.issue('v', v.id)} (visit ${localDayKey(v.date)}, follow-up ${localDayKey(v.followUp!.date)})`
        )
        .join(', ')
      return {
        ok: false,
        error: `${contact.name} has ${withActiveFollowUp.length} active follow-ups: ${listed}. Send visitRef for the one to change.`,
      }
    }
    return { ok: true, visit: own[0] }
  }
  if (own.length === 1) return { ok: true, visit: own[0] }
  const todayVisits = own.filter((v) => localDayKey(v.date) === ctx.today)
  if (todayVisits.length === 1) return { ok: true, visit: todayVisits[0] }
  const listed = own
    .slice(0, MAX_LISTED)
    .map((v) => `${ctx.refs.issue('v', v.id)} ${localDayKey(v.date)}`)
    .join(', ')
  return {
    ok: false,
    error: `${contact.name} has ${own.length} visits (${listed}). Send visitRef for the one the User means.`,
  }
}
