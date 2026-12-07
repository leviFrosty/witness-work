import moment from 'moment'
import { formatMinutes } from '@/lib/minutes'
import {
  calendarMonthOf,
  publisherCapabilitiesForMonth,
} from '@/lib/roleHistory'
import { resolveMonthlyGoalHours } from '@/lib/monthlyGoals'
import {
  adjustedMinutesForSpecificMonth,
  getMonthsReports,
} from '@/lib/serviceReport'
import type { MinuteDisplayFormat } from '@/types/timeEntry'
import type {
  ScribeSuggestionSlotWire,
  ScribeSuggestionTemplateWire,
  ScribeSuggestionWhenWire,
} from '@/features/scribe/lib/wire'
import { appLocale } from '@/features/scribe/lib/locale'
import { RefRegistry, emptyRefTable } from '@/features/scribe/runtime/refs'
import {
  buddyName,
  clip,
  contactsByRecency,
  localDayKey,
  plansOnDay,
  type ScribeStores,
} from '@/features/scribe/runtime/snapshot'

const LOOKAHEAD_DAYS = 14
const NAME_MAX = 40
const TARGET_SUGGESTIONS = 4

export interface SuggestionPersonalizationOptions {
  now?: Date
  locale?: string
  timeDisplayFormat?: MinuteDisplayFormat
  bustCount?: number
}

export interface SuggestionPersonalizationState {
  locale: string
  todayKey: string
  dataProtection: boolean
  showsTimeEntry: boolean
  hasGoal: boolean
  sharedThisMonth: boolean
  hoursText: string
  buddies: string[]
  followUpContacts: string[]
  visitContacts: string[]
  upcomingPlanWeekdays: string[]
  openPlanWeekday: string
  followUpTargetWeekday: string
  actionFingerprint: string
}

const localizedWeekday = (day: moment.Moment, locale: string): string => {
  try {
    return new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(
      day.toDate()
    )
  } catch {
    return day.format('dddd')
  }
}

export function extractSuggestionPersonalizationState(
  stores: ScribeStores,
  options: SuggestionPersonalizationOptions = {}
): SuggestionPersonalizationState {
  const now = options.now ?? new Date()
  const locale = options.locale ?? appLocale()
  const timeDisplayFormat = options.timeDisplayFormat ?? 'decimal'
  const bustCount = options.bustCount ?? 0
  const today = moment(now).startOf('day')
  const todayKey = today.format('YYYY-MM-DD')
  const prefs = stores.preferences
  const target = calendarMonthOf(now)
  const capabilities = publisherCapabilitiesForMonth(prefs, target)
  const showsTimeEntry = prefs.onboardingComplete
    ? capabilities.showsTimeEntry
    : true
  const goalHours = resolveMonthlyGoalHours(
    capabilities.monthlyGoalHours,
    prefs.monthlyGoalOverrides,
    target
  )
  const hasGoal = showsTimeEntry && goalHours > 0

  const monthEntries = getMonthsReports(
    stores.serviceReports,
    target.month,
    target.year
  )
  const sharedThisMonth = monthEntries.length > 0
  const adjusted = showsTimeEntry
    ? adjustedMinutesForSpecificMonth(
        monthEntries,
        target.month,
        target.year,
        capabilities.type,
        {
          enabled: prefs.overrideCreditLimit,
          customLimitHours: prefs.customCreditLimitHours,
        }
      )
    : null
  const monthLoggedMinutes = adjusted ? Math.round(adjusted.value) : 0

  const loggedTodayMinutes = monthEntries
    .filter((entry) => localDayKey(entry.date) === todayKey)
    .reduce(
      (sum, entry) => sum + (entry.hours ?? 0) * 60 + (entry.minutes ?? 0),
      0
    )

  const refs = new RefRegistry(emptyRefTable())
  let todayPlannedMinutes = 0
  const upcomingPlanWeekdays: string[] = []
  const planFingerprintParts: string[] = []

  for (let offset = 0; offset < LOOKAHEAD_DAYS; offset++) {
    const day = today.clone().add(offset, 'days')
    const onDay = plansOnDay(stores, refs, day)
    if (offset === 0) {
      todayPlannedMinutes = onDay.reduce((sum, plan) => sum + plan.minutes, 0)
    }
    if (onDay.length > 0) {
      const weekday = localizedWeekday(day, locale)
      if (!upcomingPlanWeekdays.includes(weekday)) {
        upcomingPlanWeekdays.push(weekday)
      }
      for (const plan of onDay.slice(0, 3)) {
        planFingerprintParts.push(
          `${plan.date}:${plan.minutes}:${plan.startMinutes ?? 'any'}:${plan.title ?? ''}`
        )
      }
    }
  }

  const suggestedMinutes =
    todayPlannedMinutes > loggedTodayMinutes &&
    todayPlannedMinutes - loggedTodayMinutes >= 30
      ? todayPlannedMinutes - loggedTodayMinutes
      : 120
  const hoursText = formatMinutes(suggestedMinutes, timeDisplayFormat).formatted

  const dataProtection = prefs.dataProtectionMode === true
  const activeBuddies = dataProtection
    ? []
    : [...stores.buddies]
        .filter((buddy) => buddy.status === 'active')
        .sort(
          (a, b) =>
            a.pairedAt - b.pairedAt || a.inboxId.localeCompare(b.inboxId)
        )
  const buddies = activeBuddies
    .map((buddy) => clip(buddyName(buddy), NAME_MAX))
    .filter((name) => name.length > 0)

  const contactNameById = new Map(
    (dataProtection ? [] : stores.contacts)
      .map(
        (contact) => [contact.id, clip(contact.name || '', NAME_MAX)] as const
      )
      .filter(([, name]) => name.length > 0)
  )

  const followUpEndKey = today
    .clone()
    .add(LOOKAHEAD_DAYS, 'days')
    .format('YYYY-MM-DD')
  const dueFollowUpEntries = (dataProtection ? [] : stores.visits)
    .filter((visit) => visit.followUp && !visit.followUp.dismissed)
    .map((visit) => ({
      id: visit.id,
      name: contactNameById.get(visit.contact.id) ?? '',
      date: localDayKey(visit.followUp!.date),
    }))
    .filter((entry) => entry.name.length > 0 && entry.date <= followUpEndKey)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))

  const followUpContacts: string[] = []
  for (const entry of dueFollowUpEntries) {
    if (!followUpContacts.includes(entry.name)) {
      followUpContacts.push(entry.name)
    }
  }

  const recentContacts = (dataProtection ? [] : contactsByRecency(stores))
    .map((contact) => clip(contact.name || '', NAME_MAX))
    .filter((name) => name.length > 0)
    .slice(0, 6)

  const visitContacts = [
    ...followUpContacts,
    ...recentContacts.filter((name) => !followUpContacts.includes(name)),
  ]

  const dow = today.day()
  const openPlanDay =
    dow === 6 ? today.clone().add(3, 'days') : today.clone().day(6)
  const followUpDay =
    dow >= 5 ? today.clone().add(4, 'days') : today.clone().day(6)

  const actionFingerprint = [
    locale,
    timeDisplayFormat,
    todayKey,
    dataProtection ? 'dp1' : 'dp0',
    showsTimeEntry ? 'h1' : 'h0',
    hasGoal ? 'g1' : 'g0',
    `m:${monthLoggedMinutes}:${monthEntries.length}`,
    `p:${planFingerprintParts.slice(0, 8).join(',')}`,
    `f:${dataProtection ? 0 : stores.visits.length}:${dueFollowUpEntries
      .slice(0, 6)
      .map((entry) => `${entry.id}@${entry.date}`)
      .join(',')}`,
    `b:${buddies.join(',')}`,
    `bust:${bustCount}`,
  ].join('|')

  return {
    locale,
    todayKey,
    dataProtection,
    showsTimeEntry,
    hasGoal,
    sharedThisMonth,
    hoursText,
    buddies,
    followUpContacts,
    visitContacts,
    upcomingPlanWeekdays,
    openPlanWeekday: localizedWeekday(openPlanDay, locale),
    followUpTargetWeekday: localizedWeekday(followUpDay, locale),
    actionFingerprint,
  }
}

const isWhenEligible = (
  when: ScribeSuggestionWhenWire,
  state: SuggestionPersonalizationState
): boolean => {
  switch (when) {
    case 'hours':
      return state.showsTimeEntry
    case 'goal':
      return state.showsTimeEntry && state.hasGoal
    case 'checkbox':
      return !state.showsTimeEntry && !state.sharedThisMonth
    case 'has_plan':
      return state.upcomingPlanWeekdays.length > 0
    case 'buddy':
      return !state.dataProtection && state.buddies.length > 0
    case 'followup':
    case 'visit':
      return !state.dataProtection
    case 'plan_new':
    case 'any':
      return true
  }
}

const pickRotated = (
  items: readonly string[],
  offset: number
): string | null =>
  items.length === 0 ? null : items[Math.abs(offset) % items.length]

const resolveSlotValue = (
  slot: ScribeSuggestionSlotWire,
  when: ScribeSuggestionWhenWire,
  state: SuggestionPersonalizationState,
  revision: number
): string | null => {
  switch (slot) {
    case 'hours':
      return state.showsTimeEntry ? state.hoursText : null
    case 'buddy':
      return pickRotated(state.buddies, revision)
    case 'contact':
      return when === 'followup'
        ? pickRotated(state.followUpContacts, revision)
        : pickRotated(state.visitContacts, revision)
    case 'day':
      if (when === 'has_plan') {
        return pickRotated(state.upcomingPlanWeekdays, revision)
      }
      if (when === 'followup') return state.followUpTargetWeekday
      return state.openPlanWeekday
  }
}

export function fillSuggestionTemplate(
  template: ScribeSuggestionTemplateWire,
  state: SuggestionPersonalizationState,
  revision = 0
): string | null {
  if (!isWhenEligible(template.when, state)) return null
  if (
    !state.showsTimeEntry &&
    /\b(?:hours?|hrs?|minutes?|mins?)\b/i.test(template.text)
  ) {
    return null
  }

  let filled = template.text
  const replacements = new Map<ScribeSuggestionSlotWire, string>()
  for (const slot of template.slots) {
    const value = resolveSlotValue(slot, template.when, state, revision)
    if (!value) return null
    replacements.set(slot, value)
  }

  filled = filled.replace(/\{(hours|buddy|contact|day)\}/g, (_, rawSlot) => {
    const slot = rawSlot as ScribeSuggestionSlotWire
    const existing =
      replacements.get(slot) ??
      resolveSlotValue(slot, template.when, state, revision)
    return existing ?? `{${rawSlot}}`
  })

  if (/[{}]/.test(filled)) return null
  const trimmed = filled.replace(/\s+/g, ' ').trim()
  return trimmed.length >= 3 ? trimmed : null
}

type Bucket = 'primary' | 'buddy' | 'followup' | 'plan' | 'goal'

const bucketFor = (when: ScribeSuggestionWhenWire): Bucket => {
  switch (when) {
    case 'hours':
    case 'checkbox':
      return 'primary'
    case 'buddy':
      return 'buddy'
    case 'followup':
    case 'visit':
      return 'followup'
    case 'has_plan':
    case 'plan_new':
      return 'plan'
    case 'goal':
    case 'any':
      return 'goal'
  }
}

const BUCKET_ORDER: readonly Bucket[] = [
  'primary',
  'followup',
  'buddy',
  'plan',
  'goal',
]

export function personalizeSuggestionTemplates(
  templates: readonly ScribeSuggestionTemplateWire[],
  state: SuggestionPersonalizationState,
  revision = 0
): string[] {
  const byBucket = new Map<Bucket, string[]>()
  for (const bucket of BUCKET_ORDER) byBucket.set(bucket, [])

  const seen = new Set<string>()
  templates.forEach((template, index) => {
    const filled = fillSuggestionTemplate(template, state, revision + index)
    if (!filled) return
    const key = filled.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    byBucket.get(bucketFor(template.when))?.push(filled)
  })

  const chosen: string[] = []
  const startBucket = Math.abs(revision) % BUCKET_ORDER.length
  for (let pass = 0; pass < 3 && chosen.length < TARGET_SUGGESTIONS; pass++) {
    for (let i = 0; i < BUCKET_ORDER.length; i++) {
      if (chosen.length >= TARGET_SUGGESTIONS) break
      const bucket = BUCKET_ORDER[(startBucket + i) % BUCKET_ORDER.length]
      const list = byBucket.get(bucket) ?? []
      if (list.length <= pass) continue
      const candidate = list[(pass + Math.abs(revision)) % list.length]
      if (!chosen.includes(candidate)) {
        chosen.push(candidate)
      }
    }
  }

  if (chosen.length < TARGET_SUGGESTIONS) {
    for (const bucket of BUCKET_ORDER) {
      for (const candidate of byBucket.get(bucket) ?? []) {
        if (chosen.length >= TARGET_SUGGESTIONS) break
        if (!chosen.includes(candidate)) chosen.push(candidate)
      }
    }
  }

  return chosen
}
