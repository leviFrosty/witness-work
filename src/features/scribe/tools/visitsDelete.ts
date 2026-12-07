import { z } from 'zod/v4'
import { defineWriteTool } from '@/features/scribe/tools/types'
import {
  oneLine,
  optionalDay,
  optionalRef,
  resolveContact,
  visitsFor,
} from '@/features/scribe/tools/shared'
import { resolveVisitByRef } from '@/features/scribe/tools/visitsUpdate'
import { localDayKey } from '@/features/scribe/runtime/snapshot'
import { isOwnVisit } from '@/lib/conversations'

const MAX_LISTED = 5

export default defineWriteTool({
  name: 'visits_delete',
  area: 'visits',
  destructive: true,
  description:
    'Propose deleting one Visit, only when the User asks to remove it, by visitRef (from visits_list) or contactRef with optional onDate. To edit a Visit or clear its Follow-up without deleting the Visit, use visits_update.',
  input: z.strictObject({
    visitRef: optionalRef,
    contactRef: optionalRef,
    onDate: optionalDay,
  }),
  propose: (input, ctx) => {
    if ((input.visitRef === null) === (input.contactRef === null))
      return {
        ok: false,
        error: 'Send exactly one of visitRef or contactRef; the other null.',
      }
    let visit
    if (input.visitRef) {
      const found = resolveVisitByRef(ctx, input.visitRef)
      if (!found.ok) return found
      visit = found.visit
    } else {
      const contact = resolveContact(ctx, input.contactRef!, {
        allowPending: false,
      })
      if (!contact.ok) return contact
      const own = visitsFor(ctx.stores.visits, contact.contact!.id)
        .filter(isOwnVisit)
        .filter(
          (candidate) =>
            input.onDate === null ||
            localDayKey(candidate.date) === input.onDate
        )
      if (!own.length)
        return {
          ok: false,
          error: input.onDate
            ? `No visit for ${contact.name} on ${input.onDate}. Check with visits_list.`
            : `${contact.name} has no visits to delete.`,
        }
      if (own.length > 1) {
        const listed = own
          .slice(0, MAX_LISTED)
          .map((v) => `${ctx.refs.issue('v', v.id)} ${localDayKey(v.date)}`)
          .join(', ')
        return {
          ok: false,
          error: `${contact.name} has ${own.length} matching visits: ${listed}. Send visitRef for the one to delete, or ask which.`,
        }
      }
      visit = own[0]
    }

    if (
      ctx.draft.effects.some(
        (effect) =>
          effect.kind === 'visit.delete' && effect.visitId === visit.id
      )
    )
      return {
        ok: false,
        error: 'That visit is already proposed for deletion.',
      }

    return {
      ok: true,
      effects: [
        {
          kind: 'visit.delete',
          visitId: visit.id,
          contactId: visit.contact.id,
          visitDate: localDayKey(visit.date),
          notAtHome: !!visit.notAtHome,
          bibleStudy: !!visit.isBibleStudy,
          note: visit.note ? oneLine(visit.note, 120) : null,
          expectUpdatedAt: visit.updatedAt ?? null,
        },
      ],
    }
  },
})
