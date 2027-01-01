import moment from 'moment'
import { DAY_MINUTES } from '@/lib/layoutTimeBlocks'
import {
  atMinutesOfDay,
  localDayFromUtcCursor,
  momentStoredDate,
  normalizeDateForStorage,
  splitDateAndStartTime,
  storedDateToLocalDate,
} from '@/lib/normalizeDate'
import type { RootStackParamList } from '@/types/rootStack'

const SLOT_MINUTES = 30

export function timelinePlanDraft(
  date: Date,
  minute: number
): RootStackParamList['PlanDay'] {
  const slot = Math.floor(minute / SLOT_MINUTES) * SLOT_MINUTES
  const start = Math.max(0, Math.min(slot, DAY_MINUTES - SLOT_MINUTES))
  return {
    source: 'day_timeline',
    date: date.toISOString(),
    prefill: {
      startTime: atMinutesOfDay(date, start).toISOString(),
      minutes: SLOT_MINUTES,
    },
  }
}

export const planDayFromRouteDate = (routeDate?: string): Date => {
  const m = moment(routeDate)
  return new Date(m.year(), m.month(), m.date(), 12)
}

export const splitPlanDate = (
  pickerValue: Date
): { date: Date; startTimeInMinutes: number } => {
  const { date, startTimeInMinutes } = splitDateAndStartTime(pickerValue)
  return { date: storedDateToLocalDate(date), startTimeInMinutes }
}

export const allEventsStartDate = (
  seriesStart: Date | string,
  editedDay: Date,
  pickedDay: Date
): Date => {
  const shift = momentStoredDate(normalizeDateForStorage(pickedDay)).diff(
    momentStoredDate(normalizeDateForStorage(editedDay)),
    'days'
  )
  return localDayFromUtcCursor(momentStoredDate(seriesStart).add(shift, 'days'))
}
