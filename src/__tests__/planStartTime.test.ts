import moment from 'moment'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  combineDateAndStartTime,
  momentStoredDate,
  normalizeDateForStorage,
  splitDateAndStartTime,
} from '@/lib/normalizeDate'
import { RecurringPlanFrequencies } from '@/lib/serviceReport'
import { getEffectiveStartTimeInMinutesForRecurringPlan } from '@/lib/recurrence'
import useServiceReport from '@/stores/serviceReport'

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))
vi.mock('@/stores/mmkv', () => import('@/__tests__/mocks/mmkv'))
vi.mock(
  '@react-native-async-storage/async-storage',
  () => import('@/__tests__/mocks/asyncStorage')
)

const originalTZ = process.env.TZ
beforeAll(() => {
  process.env.TZ = 'America/Los_Angeles'
})
afterAll(() => {
  if (originalTZ === undefined) delete process.env.TZ
  else process.env.TZ = originalTZ
})

describe('splitDateAndStartTime / combineDateAndStartTime', () => {
  it('round-trips a local datetime through split → combine, preserving wall-clock time', () => {
    const local = new Date(2026, 3, 27, 9, 30, 0, 0)
    const { date, startTimeInMinutes } = splitDateAndStartTime(local)

    expect(startTimeInMinutes).toBe(9 * 60 + 30)

    expect(date.getUTCHours()).toBe(12)
    expect(momentStoredDate(date).format('YYYY-MM-DD')).toBe('2026-04-27')

    const combined = combineDateAndStartTime(date, startTimeInMinutes)
    expect(combined.getFullYear()).toBe(2026)
    expect(combined.getMonth()).toBe(3)
    expect(combined.getDate()).toBe(27)
    expect(combined.getHours()).toBe(9)
    expect(combined.getMinutes()).toBe(30)
  })

  it('combineDateAndStartTime falls back to noon when startTimeInMinutes is undefined', () => {
    const stored = normalizeDateForStorage(moment('2026-04-27').toDate())
    const combined = combineDateAndStartTime(stored, undefined)
    expect(combined.getHours()).toBe(12)
    expect(combined.getMinutes()).toBe(0)
  })
})

describe('getEffectiveStartTimeInMinutesForRecurringPlan', () => {
  const baseDate = normalizeDateForStorage(moment('2026-04-27').toDate())

  it('returns the override time when an override exists for the date', () => {
    const plan = {
      id: 'p1',
      startDate: baseDate,
      minutes: 60,
      startTimeInMinutes: 540,
      recurrence: {
        frequency: RecurringPlanFrequencies.WEEKLY,
        interval: 1,
        endDate: null,
      },
      overrides: [
        {
          date: baseDate,
          minutes: 90,
          startTimeInMinutes: 660,
        },
      ],
    }
    expect(getEffectiveStartTimeInMinutesForRecurringPlan(plan, baseDate)).toBe(
      660
    )
  })

  it('falls back to the parent plan time when the override has no startTimeInMinutes', () => {
    const plan = {
      id: 'p2',
      startDate: baseDate,
      minutes: 60,
      startTimeInMinutes: 540,
      recurrence: {
        frequency: RecurringPlanFrequencies.WEEKLY,
        interval: 1,
        endDate: null,
      },
      overrides: [{ date: baseDate, minutes: 90 }],
    }
    expect(getEffectiveStartTimeInMinutesForRecurringPlan(plan, baseDate)).toBe(
      540
    )
  })

  it('falls back to noon when neither override nor plan has a time set', () => {
    const plan = {
      id: 'p3',
      startDate: baseDate,
      minutes: 60,
      recurrence: {
        frequency: RecurringPlanFrequencies.WEEKLY,
        interval: 1,
        endDate: null,
      },
    }
    expect(getEffectiveStartTimeInMinutesForRecurringPlan(plan, baseDate)).toBe(
      720
    )
  })
})

describe('serviceReport store persists startTimeInMinutes', () => {
  beforeEach(() => {
    const state = useServiceReport.getState()
    state._WARNING_forceDeleteRecurringPlans()

    useServiceReport.setState({ dayPlans: [] })
  })

  it('getRecurringPlanForDate exposes the override time when present, parent time otherwise', () => {
    const {
      addRecurringPlan,
      addRecurringPlanOverride,
      getRecurringPlanForDate,
    } = useServiceReport.getState()
    const planDate = moment('2026-04-27').toDate()
    const overrideDate = moment('2026-05-04').toDate()
    addRecurringPlan({
      id: 'r3',
      startDate: planDate,
      minutes: 90,
      startTimeInMinutes: 540,
      recurrence: {
        frequency: RecurringPlanFrequencies.WEEKLY,
        interval: 1,
        endDate: null,
      },
    })
    addRecurringPlanOverride('r3', {
      date: overrideDate,
      minutes: 120,
      startTimeInMinutes: 660,
    })

    const onParent = getRecurringPlanForDate('r3', planDate)
    expect(onParent?.startTimeInMinutes).toBe(540)

    const onOverride = getRecurringPlanForDate('r3', overrideDate)
    expect(onOverride?.startTimeInMinutes).toBe(660)
  })
})
