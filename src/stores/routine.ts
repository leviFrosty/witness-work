import { create } from 'zustand'
import { combine, createJSONStorage } from 'zustand/middleware'
import { canonicalJson } from '@/lib/canonicalJson'
import { isDayKey } from '@/lib/dayKeys'
import { hasNote, type NoteUpdate } from '@/lib/richText/notes'
import { routineEntryId } from '@/lib/routine/habits'
import { routineNoteId } from '@/lib/routine/notes'
import { amountFields, planAmount, planBooks } from '@/lib/routine/readingPlans'
import { syncTimestamp } from '@/lib/syncClock'
import { stampPastTombstone } from '@/lib/syncTombstones'
import { PersistStorage } from '@/stores/mmkv'
import { persist } from '@/stores/persist'
import {
  isRoutineHabit,
  isWeeklyHabit,
  type ReadingPlanKind,
  type ReadingPlanRun,
  type RoutineEntry,
  type RoutineHabit,
  type RoutineNote,
  type RoutineTombstone,
} from '@/types/routine'

const initialState = {
  routineEntries: [] as RoutineEntry[],

  readingPlans: [] as ReadingPlanRun[],

  routineNotes: [] as RoutineNote[],

  deletedRoutineRecords: [] as RoutineTombstone[],
}

type State = typeof initialState

const stampFor = (state: State, id: string, previous?: number): number =>
  stampPastTombstone(state.deletedRoutineRecords, id, previous)

const newRunId = (): string =>
  `plan-${Date.now().toString(36)}-${Math.floor(Math.random() * 0x100000000)
    .toString(36)
    .padStart(7, '0')}`

const tombstone = (record: { id: string; updatedAt: number }) => ({
  id: record.id,
  deletedAt: syncTimestamp(record.updatedAt),
})

const withoutEntry = (state: State, existing: RoutineEntry) => ({
  routineEntries: state.routineEntries.filter(
    (entry) => entry.id !== existing.id
  ),
  deletedRoutineRecords: [
    ...state.deletedRoutineRecords.filter((t) => t.id !== existing.id),
    tombstone(existing),
  ],
})

const withoutNote = (state: State, existing: RoutineNote) => ({
  routineNotes: state.routineNotes.filter((note) => note.id !== existing.id),
  deletedRoutineRecords: [
    ...state.deletedRoutineRecords.filter((t) => t.id !== existing.id),
    tombstone(existing),
  ],
})

export type CheckOptions = {
  run?: string

  portion?: number
}

export const useRoutine = create(
  persist(
    combine(initialState, (set, get) => ({
      set,

      check: (
        habit: RoutineHabit,
        day: string,
        options: CheckOptions = {}
      ): boolean => {
        if (!isDayKey(day)) return false
        const id = routineEntryId(habit, day)
        const existing = get().routineEntries.find((entry) => entry.id === id)
        const { run, portion } = options
        const addsPortion =
          habit === 'bibleReading' &&
          run !== undefined &&
          portion !== undefined &&
          Number.isInteger(portion) &&
          portion >= 0
        if (existing && existing.on === day) {
          if (!addsPortion) return false
          if (existing.run === run && existing.portions?.includes(portion!))
            return false
        }
        set((state) => {
          const kept =
            existing && existing.on === day && existing.run === run
              ? (existing.portions ?? [])
              : []
          const entry: RoutineEntry = {
            id,
            habit,
            on: day,
            ...(addsPortion
              ? {
                  run,
                  portions: [...new Set([...kept, portion!])].sort(
                    (a, b) => a - b
                  ),
                }
              : {}),
            updatedAt: stampFor(state, id, existing?.updatedAt),
          }
          return {
            routineEntries: [
              ...state.routineEntries.filter((other) => other.id !== id),
              entry,
            ],
          }
        })
        return true
      },

      uncheck: (habit: RoutineHabit, day: string): boolean => {
        const id = routineEntryId(habit, day)
        const existing = get().routineEntries.find((entry) => entry.id === id)
        if (!existing) return false
        if (!isWeeklyHabit(habit) && existing.on !== day) return false
        set((state) => withoutEntry(state, existing))
        return true
      },

      uncheckPortion: (day: string, run: string, portion: number): boolean => {
        const id = routineEntryId('bibleReading', day)
        const existing = get().routineEntries.find((entry) => entry.id === id)
        if (
          !existing ||
          existing.on !== day ||
          existing.run !== run ||
          !existing.portions?.includes(portion)
        )
          return false
        const portions = existing.portions.filter((p) => p !== portion)
        if (portions.length === 0) {
          set((state) => withoutEntry(state, existing))
          return true
        }
        set((state) => ({
          routineEntries: state.routineEntries.map((entry) =>
            entry.id === id
              ? {
                  ...entry,
                  portions,
                  updatedAt: stampFor(state, id, entry.updatedAt),
                }
              : entry
          ),
        }))
        return true
      },

      startPlan: (args: {
        kind: ReadingPlanKind
        startBook?: number
        endBook?: number
        chaptersPerDay?: number
        versesPerDay?: number
        today: string
      }): string | null => {
        if (!isDayKey(args.today)) return null
        const id = newRunId()
        set((state) => ({
          readingPlans: [
            ...state.readingPlans,
            {
              id,
              kind: args.kind,
              ...(args.kind === 'custom' ? planBooks(args) : {}),
              ...amountFields(planAmount(args)),
              startedOn: args.today,
              updatedAt: stampFor(state, id),
            },
          ],
        }))
        return id
      },

      changePlan: (
        id: string,
        args: {
          kind: ReadingPlanKind
          startBook?: number
          endBook?: number
          chaptersPerDay?: number
          versesPerDay?: number
          today: string
        }
      ): boolean => {
        const run = get().readingPlans.find((plan) => plan.id === id)
        if (!run || run.finishedOn || !isDayKey(args.today)) return false
        if (get().routineEntries.some((entry) => entry.run === id)) return false
        set((state) => ({
          readingPlans: state.readingPlans.map((plan) => {
            if (plan.id !== id) return plan
            const {
              startBook: _startBook,
              endBook: _endBook,
              chaptersPerDay: _chaptersPerDay,
              versesPerDay: _versesPerDay,
              ...kept
            } = plan
            return {
              ...kept,
              kind: args.kind,
              ...(args.kind === 'custom' ? planBooks(args) : {}),
              ...amountFields(planAmount(args)),
              startedOn: args.today,
              updatedAt: stampFor(state, id, plan.updatedAt),
            }
          }),
        }))
        return true
      },

      setPlanDates: (
        id: string,
        dates: { startedOn?: string; finishBy?: string | null }
      ): boolean => {
        const run = get().readingPlans.find((plan) => plan.id === id)
        if (!run) return false
        const startedOn = dates.startedOn ?? run.startedOn
        const finishBy =
          dates.finishBy === undefined ? run.finishBy : dates.finishBy
        if (!isDayKey(startedOn) || (finishBy != null && !isDayKey(finishBy)))
          return false
        if (
          startedOn === run.startedOn &&
          (finishBy ?? null) === (run.finishBy ?? null)
        )
          return false
        set((state) => ({
          readingPlans: state.readingPlans.map((plan) => {
            if (plan.id !== id) return plan
            const { finishBy: _finishBy, ...rest } = plan
            return {
              ...rest,
              startedOn,
              ...(finishBy ? { finishBy } : {}),
              updatedAt: stampFor(state, id, plan.updatedAt),
            }
          }),
        }))
        return true
      },

      finishPlan: (id: string, day: string): boolean => {
        const run = get().readingPlans.find((plan) => plan.id === id)
        if (!run || run.finishedOn || !isDayKey(day)) return false
        set((state) => ({
          readingPlans: state.readingPlans.map((plan) =>
            plan.id === id
              ? {
                  ...plan,
                  finishedOn: day,
                  updatedAt: stampFor(state, id, plan.updatedAt),
                }
              : plan
          ),
        }))
        return true
      },

      reopenPlan: (id: string): boolean => {
        const run = get().readingPlans.find((plan) => plan.id === id)
        if (!run?.finishedOn) return false
        set((state) => ({
          readingPlans: state.readingPlans.map((plan) => {
            if (plan.id !== id) return plan
            const { finishedOn: _finishedOn, ...open } = plan
            return { ...open, updatedAt: stampFor(state, id, plan.updatedAt) }
          }),
        }))
        return true
      },

      setNote: (
        habit: RoutineHabit,
        day: string,
        update: NoteUpdate
      ): boolean => {
        if (!isRoutineHabit(habit) || !isDayKey(day)) return false
        const id = routineNoteId(habit, day)
        const existing = get().routineNotes.find((note) => note.id === id)
        if (!hasNote(update)) {
          if (!existing) return false
          set((state) => withoutNote(state, existing))
          return true
        }
        if (
          existing &&
          existing.note === update.note &&
          canonicalJson(existing.noteDoc) === canonicalJson(update.noteDoc)
        ) {
          return false
        }
        set((state) => {
          const next: RoutineNote = {
            id,
            habit,
            on: day,
            ...(update.note !== undefined ? { note: update.note } : {}),
            ...(update.noteDoc !== undefined
              ? { noteDoc: update.noteDoc }
              : {}),
            updatedAt: stampFor(state, id, existing?.updatedAt),
          }
          return {
            routineNotes: [
              ...state.routineNotes.filter((other) => other.id !== id),
              next,
            ],
          }
        })
        return true
      },

      _WARNING_forceDeleteRoutine: () => set(initialState),
    })),
    {
      name: 'routine',
      storage: createJSONStorage(() => PersistStorage),
      version: 1,
      migrate: (persistedState) => persistedState as State,
    }
  )
)

export default useRoutine
