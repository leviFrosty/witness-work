import { useEffect, useEffectEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import usePublisher from '@/hooks/usePublisher'
import { useFormattedMinutes } from '@/lib/minutes'
import i18n from '@/lib/locales'
import useCategories from '@/stores/categories'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import { appLocale } from '@/features/scribe/lib/locale'
import {
  extractSuggestionPersonalizationState,
  personalizeSuggestionTemplates,
} from '@/features/scribe/lib/suggestionsContext'
import { useScribeAvailability } from '@/features/scribe/hooks/useScribeAvailability'
import type { ScribeStores } from '@/features/scribe/runtime/snapshot'
import { useScribeConsent } from '@/features/scribe/stores/consent'
import { useScribeMemory } from '@/features/scribe/stores/memory'
import { refreshScribeSuggestions } from '@/features/scribe/runtime/suggestions'
import {
  commitRenderedSuggestions,
  isSuggestionsCatalogFresh,
  useScribeSuggestionsStore,
} from '@/features/scribe/stores/suggestions'

export type ScribeSuggestionSource = 'ai' | 'fallback'

export interface ScribeSuggestionsResult {
  suggestions: string[]
  source: ScribeSuggestionSource
}

export function useScribeSuggestions(): ScribeSuggestionsResult {
  const { showsTimeEntry } = usePublisher()
  const availability = useScribeAvailability()
  const termsAcceptedAt = useScribeConsent((s) => s.termsAcceptedAt)
  const stored = useScribeSuggestionsStore()
  const contacts = useContacts((s) => s.contacts)
  const visits = useConversations((s) => s.conversations)
  const serviceReports = useServiceReport((s) => s.serviceReports)
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurringPlans = useServiceReport((s) => s.recurringPlans)
  const categories = useCategories((s) => s.categories)
  const buddies = useBuddies((s) => s.buddies)
  const buddyCards = useBuddies((s) => s.cards)
  const prefs = usePreferences(
    useShallow((s) => ({
      role: s.role,
      roleHistory: s.roleHistory,
      publisherHours: s.publisherHours,
      userSpecifiedHasAnnualGoal: s.userSpecifiedHasAnnualGoal,
      milestoneOverrides: s.milestoneOverrides,
      overrideCreditLimit: s.overrideCreditLimit,
      customCreditLimitHours: s.customCreditLimitHours,
      logsHours: s.logsHours,
      monthlyGoalOverrides: s.monthlyGoalOverrides,
      dataProtectionMode: s.dataProtectionMode,
      startOfWeek: s.startOfWeek,
      timeFormat: s.timeFormat,
      formatRegion: s.formatRegion,
      planAlwaysNotify: s.planAlwaysNotify,
      planNotificationOffset: s.planNotificationOffset,
      returnVisitAlwaysNotify: s.returnVisitAlwaysNotify,
      returnVisitNotificationOffset: s.returnVisitNotificationOffset,
      onboardingComplete: s.onboardingComplete,
      timeDisplayFormat: s.timeDisplayFormat,
    }))
  )
  const memory = useScribeMemory(
    useShallow((s) => ({ enabled: s.enabled, text: s.text }))
  )
  const locale = appLocale()
  const twoHours = useFormattedMinutes(120)

  const canFetch =
    termsAcceptedAt !== null &&
    availability.status === 'available' &&
    !availability.limited
  const catalogFresh = isSuggestionsCatalogFresh(stored, { locale })

  useEffect(() => {
    if (!canFetch || catalogFresh) return
    void refreshScribeSuggestions()
  }, [canFetch, catalogFresh, locale])

  const stores: ScribeStores = {
    contacts,
    visits,
    serviceReports,
    dayPlans,
    recurringPlans,
    categories,
    buddies,
    buddyCards,
    preferences: {
      role: prefs.role,
      roleHistory: prefs.roleHistory,
      publisherHours: prefs.publisherHours,
      userSpecifiedHasAnnualGoal: prefs.userSpecifiedHasAnnualGoal,
      milestoneOverrides: prefs.milestoneOverrides,
      overrideCreditLimit: prefs.overrideCreditLimit,
      customCreditLimitHours: prefs.customCreditLimitHours,
      logsHours: prefs.logsHours,
      monthlyGoalOverrides: prefs.monthlyGoalOverrides,
      dataProtectionMode: prefs.dataProtectionMode,
      startOfWeek: prefs.startOfWeek,
      timeFormat: prefs.timeFormat,
      formatRegion: prefs.formatRegion,
      planAlwaysNotify: prefs.planAlwaysNotify,
      planNotificationOffset: prefs.planNotificationOffset,
      returnVisitAlwaysNotify: prefs.returnVisitAlwaysNotify,
      returnVisitNotificationOffset: prefs.returnVisitNotificationOffset,
      onboardingComplete: prefs.onboardingComplete,
    },
    memory: { enabled: memory.enabled, text: memory.text },
  }

  const hasCatalog = stored.templates.length >= 4 && stored.locale === locale

  const state = extractSuggestionPersonalizationState(stores, {
    locale,
    timeDisplayFormat: prefs.timeDisplayFormat,
    bustCount: stored.bustCount,
  })

  const cacheHit =
    hasCatalog &&
    stored.renderedFingerprint === state.actionFingerprint &&
    stored.renderedCatalogAt === stored.fetchedAt &&
    stored.renderedSuggestions.length >= 3

  const nextRevision = cacheHit ? stored.revision : stored.revision + 1
  const personalized = hasCatalog
    ? cacheHit
      ? stored.renderedSuggestions
      : personalizeSuggestionTemplates(stored.templates, state, nextRevision)
    : []

  const persistRendered = useEffectEvent(() => {
    if (!hasCatalog || cacheHit || personalized.length < 3) return
    commitRenderedSuggestions({
      suggestions: personalized,
      fingerprint: state.actionFingerprint,
      catalogAt: stored.fetchedAt,
      revision: nextRevision,
    })
  })

  useEffect(() => {
    persistRendered()
  }, [hasCatalog, cacheHit, state.actionFingerprint, stored.fetchedAt])

  if (personalized.length >= 3) {
    return {
      suggestions: personalized.slice(0, 4),
      source: 'ai',
    }
  }

  const fallback = showsTimeEntry
    ? [
        i18n.t('scribe_suggestionAddTime', { duration: twoHours.formatted }),
        i18n.t('scribe_suggestionNextPlan'),
        i18n.t('scribe_suggestionPace'),
        i18n.t('scribe_suggestionFollowUps'),
      ]
    : [
        i18n.t('scribe_suggestionPlanService'),
        i18n.t('scribe_suggestionNextPlan'),
        i18n.t('scribe_suggestionFollowUps'),
        i18n.t('scribe_suggestionLogVisit'),
      ]

  return {
    suggestions: fallback,
    source: 'fallback',
  }
}
