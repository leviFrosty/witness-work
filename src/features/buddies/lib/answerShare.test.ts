import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeDateForStorage } from '@/lib/normalizeDate'
import { RecurringPlanFrequencies, type RecurringPlan } from '@/lib/recurrence'
import type { DayPlan } from '@/types/timeEntry'
import {
  answerShare,
  type ConflictReview,
} from '@/features/buddies/lib/answerShare'
import type { ConflictChoice } from '@/features/buddies/lib/invitationConflicts'
import type { IncomingShare } from '@/features/buddies/lib/state'

const { send, capture, note, lab, info } = vi.hoisted(() => ({
  send: vi.fn(),
  capture: vi.fn(),
  note: vi.fn(),
  lab: vi.fn(),
  info: vi.fn(),
}))

vi.mock('@/features/buddies/lib/buddiesService', () => ({
  buddiesEngine: { replyToShare: send },
}))
vi.mock('@/features/buddies/stores/buddiesStore', () => ({
  useBuddies: { getState: () => ({ incomingShares: { [key]: share } }) },
}))
vi.mock('@/stores/serviceReport', () => ({
  useServiceReport: { getState: () => report },
}))
vi.mock('@/stores/conversationStore', () => ({
  default: { getState: () => ({ conversations: [] }) },
}))
vi.mock('@/lib/labs', () => ({ isLabOn: lab }))
vi.mock('@/lib/analytics', () => ({ analytics: { capture } }))
vi.mock('@/lib/userAction', () => ({ noteUserAction: note }))
vi.mock('@/lib/locales', () => ({ default: { t: (key: string) => key } }))
vi.mock('@/stores/toasts', () => ({ toast: { info } }))

const key = 'anna|plan'
const d = '2026-10-08'
const date = normalizeDateForStorage(d + 'T12:00:00')
const mine: DayPlan = { id: 'mine', date, startTimeInMinutes: 540, minutes: 60 }
const report = {
  dayPlans: [] as DayPlan[],
  recurringPlans: [] as RecurringPlan[],
  deleteDayPlan: vi.fn(),
  deleteSingleEventFromRecurringPlan: vi.fn(),
}
let share: IncomingShare
const review = vi.fn<(request: ConflictReview) => Promise<ConflictChoice>>()

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date(d + 'T08:00:00'))
  lab.mockReturnValue(true)
  share = {
    from: 'anna',
    shareId: 'plan',
    type: 'plan',
    rev: 4,
    status: 'pending',
    receivedAt: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
    details: { d, s: 540, m: 120 },
  }
  report.dayPlans = [mine]
  report.recurringPlans = []
  send.mockImplementation(async (_key, status) => {
    share = { ...share, status }
    if (status === 'going' && share.type === 'plan')
      report.dayPlans = [
        ...report.dayPlans,
        {
          ...mine,
          id: 'added',
          buddyShare: { from: 'anna', shareId: 'plan' },
        },
      ]
  })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('answerShare', () => {
  it('can immediately review the same invitation after cancelling', async () => {
    review.mockResolvedValueOnce('cancel').mockResolvedValueOnce('keep_both')
    await answerShare('plan_details', key, 'going', review)
    await answerShare('plan_details', key, 'going', review)
    expect(review).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledOnce()
    expect(report.deleteDayPlan).not.toHaveBeenCalled()
  })
  it.each(['notifications', 'home', 'buddy_detail', 'plan_details'] as const)(
    'waits for review and cancels without answering from %s',
    async (source) => {
      const onCommit = vi.fn()
      review.mockImplementation(async () => {
        expect(send).not.toHaveBeenCalled()
        expect(note).not.toHaveBeenCalled()
        expect(capture).not.toHaveBeenCalled()
        return 'cancel'
      })
      await answerShare(source, key, 'going', review, onCommit)
      expect(review).toHaveBeenCalledOnce()
      expect(onCommit).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
      expect(report.deleteDayPlan).not.toHaveBeenCalled()
      expect(capture).toHaveBeenCalledExactlyOnceWith(
        'buddy_invite_overlap_resolved',
        expect.objectContaining({
          choice: 'cancel',
          source,
          outcome: 'cancelled',
        })
      )
    }
  )

  it('deduplicates concurrent and repeated answers across surfaces', async () => {
    review.mockResolvedValue('keep_both')
    await Promise.all([
      answerShare('home', key, 'going', review),
      answerShare('notifications', key, 'going', review),
    ])
    await answerShare('buddy_detail', key, 'going', review)
    expect(review).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledExactlyOnceWith(key, 'going', { holdMs: 0 })
    expect(note).toHaveBeenCalledExactlyOnceWith('going')
    expect(report.deleteDayPlan).not.toHaveBeenCalled()
  })

  it('replaces just the reviewed private occurrences after the Plan is linked', async () => {
    report.dayPlans.push(
      { ...mine, id: 'invited', buddies: ['lee'] },
      {
        ...mine,
        id: 'linked',
        buddyShare: { from: 'lee', shareId: 'other', ownMinutes: true },
      }
    )
    report.recurringPlans = [
      {
        id: 'weekly',
        startDate: date,
        startTimeInMinutes: 540,
        minutes: 60,
        recurrence: {
          frequency: RecurringPlanFrequencies.WEEKLY,
          interval: 1,
          endDate: null,
        },
      },
    ]
    review.mockResolvedValue('replace')
    await answerShare('notifications', key, 'going', review)
    expect(report.deleteDayPlan).toHaveBeenCalledExactlyOnceWith('mine')
    expect(
      report.deleteSingleEventFromRecurringPlan
    ).toHaveBeenCalledExactlyOnceWith('weekly', new Date(d + 'T00:00:00'))
    expect(send).toHaveBeenCalledBefore(report.deleteDayPlan)
    expect(capture).toHaveBeenCalledWith('buddy_invite_overlap_resolved', {
      source: 'notifications',
      choice: 'replace',
      outcome: 'replaced',
      includes_shared: true,
      includes_recurring: true,
      includes_follow_up: false,
    })
  })

  it.each(['revision', 'cancelled', 'ended', 'invited', 'edited'] as const)(
    'stops if the reviewed schedule becomes stale (%s)',
    async (reason) => {
      review.mockImplementation(async () => {
        if (reason === 'revision') share = { ...share, rev: 5 }
        if (reason === 'cancelled') share = { ...share, status: 'cancelled' }
        if (reason === 'ended') vi.setSystemTime(new Date(d + 'T11:00:00'))
        if (reason === 'invited')
          report.dayPlans = [{ ...mine, buddies: ['sam'] }]
        if (reason === 'edited')
          report.dayPlans = [{ ...mine, note: 'new note' }]
        return 'replace'
      })
      await answerShare('home', key, 'going', review)
      expect(info).toHaveBeenCalledOnce()
      expect(send).not.toHaveBeenCalled()
      expect(report.deleteDayPlan).not.toHaveBeenCalled()
    }
  )

  it('preserves a private Plan edited during delivery', async () => {
    review.mockResolvedValue('replace')
    send.mockImplementation(async () => {
      share = { ...share, status: 'going' }
      report.dayPlans = [
        { ...mine, title: 'changed' },
        {
          ...mine,
          id: 'linked',
          buddyShare: { from: 'anna', shareId: 'plan' },
        },
      ]
    })
    await answerShare('home', key, 'going', review)
    expect(info).toHaveBeenCalledWith('buddies_conflictKept')
    expect(report.deleteDayPlan).not.toHaveBeenCalled()
  })

  it('never deletes if the engine fails or does not link the invitation', async () => {
    review.mockResolvedValue('replace')
    send
      .mockRejectedValueOnce(new Error('failed'))
      .mockResolvedValueOnce(undefined)
    await expect(answerShare('home', key, 'going', review)).rejects.toThrow(
      'failed'
    )
    await answerShare('home', key, 'going', review)
    expect(send).toHaveBeenCalledTimes(2)
    expect(report.deleteDayPlan).not.toHaveBeenCalled()
  })

  it('never starts review or sends for expired or ended invitations', async () => {
    share = { ...share, expiresAt: Date.now() }
    await answerShare('home', key, 'going', review)
    share = { ...share, expiresAt: Number.MAX_SAFE_INTEGER }
    vi.setSystemTime(new Date(d + 'T11:00:00'))
    await answerShare('home', key, 'going', review)
    expect(review).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
  })

  it('keeps the original private Plan choice with the lab off', async () => {
    lab.mockReturnValue(false)
    report.dayPlans.push({ ...mine, id: 'invited', buddies: ['lee'] })
    review.mockResolvedValue('cancel')
    await answerShare('home', key, 'going', review)
    expect(review.mock.calls[0][0].conflicts.map((c) => c.kind)).toEqual([
      'private',
    ])
    report.dayPlans = report.dayPlans.slice(1)
    await answerShare('home', key, 'going', review)
    expect(review).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
  })

  it('never offers a replacement target when all conflicts are protected', async () => {
    report.dayPlans = [{ ...mine, buddies: ['lee'] }]
    review.mockImplementation(async ({ conflicts }) => {
      expect(conflicts.some((c) => c.replace)).toBe(false)
      return 'keep_both'
    })
    await answerShare('plan_details', key, 'going', review)
    expect(review).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
    expect(report.deleteDayPlan).not.toHaveBeenCalled()
  })

  it('passes declines and Follow-up answers through without a Plan review', async () => {
    await answerShare('home', key, 'declined', review)
    expect(send).toHaveBeenCalledWith(key, 'declined', {
      holdMs: expect.any(Number),
    })
    expect(send.mock.calls[0][2].holdMs).toBeGreaterThan(0)
    share = { ...share, type: 'followUp' }
    await answerShare('follow_up_details', key, 'going', review)
    expect(send).toHaveBeenCalledWith(key, 'going', { holdMs: 0 })
    expect(review).not.toHaveBeenCalled()
  })
})
