export const SCHEDULE_CARD_IDS = [
  'schedulePace',
  'goalCoverage',
  'assistant',
  'leftToPlan',
  'followThrough',
  'plannedTime',
  'upcomingPlans',
  'recurringPlans',
  'availability',
  'buddyPlans',
  'serviceYearPace',
  'planStreak',
  'calendarKey',
] as const

export type ScheduleCardId = (typeof SCHEDULE_CARD_IDS)[number]

export type ScheduleCardSize = 'small' | 'wide'

export type ScheduleCardLayoutItem = {
  id: ScheduleCardId
  size: ScheduleCardSize
}

export const SCHEDULE_CARD_SIZES: Record<
  ScheduleCardId,
  readonly ScheduleCardSize[]
> = {
  schedulePace: ['small', 'wide'],
  goalCoverage: ['small', 'wide'],
  assistant: ['wide'],
  leftToPlan: ['small', 'wide'],
  followThrough: ['small', 'wide'],
  plannedTime: ['small', 'wide'],
  upcomingPlans: ['small', 'wide'],
  recurringPlans: ['small', 'wide'],
  availability: ['small', 'wide'],
  buddyPlans: ['small', 'wide'],
  serviceYearPace: ['small', 'wide'],
  planStreak: ['small', 'wide'],
  calendarKey: ['wide'],
}

const isScheduleCardId = (id: unknown): id is ScheduleCardId =>
  typeof id === 'string' &&
  (SCHEDULE_CARD_IDS as readonly string[]).includes(id)

export const scheduleSpansBothColumns = (size: ScheduleCardSize) =>
  size !== 'small'

export type ScheduleCardDefaultsInput = {
  hasMonthlyGoal: boolean
  includeAssistant?: boolean
}

export const defaultScheduleCards = ({
  hasMonthlyGoal,
  includeAssistant = true,
}: ScheduleCardDefaultsInput): ScheduleCardLayoutItem[] =>
  hasMonthlyGoal
    ? [
        { id: 'schedulePace', size: 'small' },
        { id: 'goalCoverage', size: 'small' },
        ...(includeAssistant
          ? [{ id: 'assistant' as const, size: 'wide' as const }]
          : []),
        { id: 'calendarKey', size: 'wide' },
      ]
    : [
        { id: 'schedulePace', size: 'wide' },
        { id: 'calendarKey', size: 'wide' },
      ]

export const getEffectiveScheduleCards = (
  stored: unknown,
  defaults: ScheduleCardLayoutItem[]
): ScheduleCardLayoutItem[] => {
  if (!Array.isArray(stored)) return defaults
  const seen = new Set<ScheduleCardId>()
  const out: ScheduleCardLayoutItem[] = []
  for (const item of stored) {
    const id = (item as Partial<ScheduleCardLayoutItem> | null)?.id
    if (!isScheduleCardId(id) || seen.has(id)) continue
    seen.add(id)
    const size = (item as Partial<ScheduleCardLayoutItem>).size
    const sizes = SCHEDULE_CARD_SIZES[id]
    out.push({
      id,
      size: size && sizes.includes(size) ? size : sizes[0],
    })
  }
  return out
}

export const keepUnknownScheduleCards = (
  stored: unknown,
  next: ScheduleCardLayoutItem[]
): ScheduleCardLayoutItem[] =>
  Array.isArray(stored)
    ? [
        ...next,
        ...(stored.filter(
          (item) =>
            !isScheduleCardId(
              (item as Partial<ScheduleCardLayoutItem> | null)?.id
            )
        ) as ScheduleCardLayoutItem[]),
      ]
    : next

export const addScheduleCard = (
  layout: ScheduleCardLayoutItem[],
  id: ScheduleCardId
): ScheduleCardLayoutItem[] =>
  layout.some((item) => item.id === id)
    ? layout
    : [{ id, size: SCHEDULE_CARD_SIZES[id][0] }, ...layout]

export const removeScheduleCard = (
  layout: ScheduleCardLayoutItem[],
  id: ScheduleCardId
): ScheduleCardLayoutItem[] => layout.filter((item) => item.id !== id)

export const resizeScheduleCard = (
  layout: ScheduleCardLayoutItem[],
  id: ScheduleCardId,
  size: ScheduleCardSize
): ScheduleCardLayoutItem[] =>
  layout.map((item) =>
    item.id === id && SCHEDULE_CARD_SIZES[id].includes(size)
      ? { ...item, size }
      : item
  )

export const moveScheduleCard = (
  layout: ScheduleCardLayoutItem[],
  id: ScheduleCardId,
  target: ScheduleCardId
): ScheduleCardLayoutItem[] => {
  const from = layout.findIndex((item) => item.id === id)
  const to = layout.findIndex((item) => item.id === target)
  if (from < 0 || to < 0 || from === to) return layout
  const next = [...layout]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export const stepScheduleCard = (
  layout: ScheduleCardLayoutItem[],
  shown: ScheduleCardId[],
  id: ScheduleCardId,
  direction: -1 | 1
): ScheduleCardLayoutItem[] => {
  const at = shown.indexOf(id)
  const target = shown[at + direction]
  if (at < 0 || target === undefined) return layout
  return moveScheduleCard(layout, id, target)
}

export const sameScheduleCards = (
  a: ScheduleCardLayoutItem[],
  b: ScheduleCardLayoutItem[]
) =>
  a.length === b.length &&
  a.every((item, i) => item.id === b[i].id && item.size === b[i].size)

export const describeScheduleCardChange = (
  before: ScheduleCardLayoutItem[],
  after: ScheduleCardLayoutItem[]
) => {
  const beforeIds = before.map((item) => item.id)
  const afterIds = after.map((item) => item.id)
  const kept = afterIds.filter((id) => beforeIds.includes(id))
  return {
    cards: after.map((item) => `${item.id}:${item.size}`).join(','),
    card_count: after.length,
    added: afterIds.filter((id) => !beforeIds.includes(id)).length,
    removed: beforeIds.filter((id) => !afterIds.includes(id)).length,
    resized: after.filter((item) =>
      before.some((b) => b.id === item.id && b.size !== item.size)
    ).length,
    moved: kept.join() !== beforeIds.filter((id) => kept.includes(id)).join(),
  }
}
