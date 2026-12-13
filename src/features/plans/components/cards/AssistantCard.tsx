import { Fragment, useCallback, useMemo, useState } from 'react'
import { View } from 'react-native'
import {
  Lightbulb as LightbulbIcon,
  Settings as SettingsIcon,
} from 'lucide-react-native'
import { useNavigation } from '@react-navigation/native'
import { useShallow } from 'zustand/react/shallow'
import moment from 'moment'
import AssistantPlannerSheet from '@/components/assistant/AssistantPlannerSheet'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import useMonthPlan from '@/hooks/useMonthPlan'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import { analytics } from '@/lib/analytics'
import { formatDisplay, formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n, { TranslationKey } from '@/lib/locales'
import { formatMinutes } from '@/lib/minutes'
import { otherWeekdays, summarizeProposedPlans } from '@/lib/monthPlanner'
import { getPeriodTense, segmentBoldMarkup } from '@/lib/projectedTotalCopy'
import { tracking } from '@/lib/tracking'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

const SPECIAL_RATIONALES = new Set([
  'layered_on_conversation_days',
  'rest_recommended_then_resume',
  'best_effort_unreachable_goal',
])

export default function AssistantCard({
  month,
  year,
  editing,
  onDismissCard,
}: ScheduleCardProps) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const {
    offDays,
    hasSeenAvailabilityOnboarding,
    assistantHistory,
    timeDisplayFormat,
    recordAssistantEvent,
  } = usePreferences(
    useShallow((s) => ({
      offDays: s.offDays,
      hasSeenAvailabilityOnboarding: s.hasSeenAvailabilityOnboarding,
      assistantHistory: s.assistantHistory,
      timeDisplayFormat: s.timeDisplayFormat,
      recordAssistantEvent: s.recordAssistantEvent,
    }))
  )

  const { effectiveGoalHours: monthlyGoalHours } = useMonthlyGoal({
    month,
    year,
  })
  const needsSetup = !hasSeenAvailabilityOnboarding && offDays.length === 0
  const serviceDays = useMemo(
    () => (needsSetup ? [] : otherWeekdays(offDays)),
    [needsSetup, offDays]
  )

  const plan = useMonthPlan({
    target: { month, year },
    serviceDays,
    includePastDays: false,
  })

  const [plannerOpen, setPlannerOpen] = useState(false)

  const openPlanPreferences = useCallback(() => {
    navigation.navigate('PreferencesPlans')
  }, [navigation])

  const openPlanner = useCallback(() => {
    analytics.capture('assistant_preview_opened', {
      shape: plan.recommendation?.shape ?? (needsSetup ? 'setup' : 'manual'),
    })
    setPlannerOpen(true)
  }, [plan.recommendation?.shape, needsSetup])

  const handleDismiss = useCallback(() => {
    if (plan.recommendation) {
      recordAssistantEvent({
        shape: plan.recommendation.shape,
        action: 'dismissed',
        at: Date.now(),
      })
      analytics.capture('assistant_recommendation_dismissed', {
        shape: plan.recommendation.shape,
      })
    }
    onDismissCard?.()
  }, [plan.recommendation, recordAssistantEvent, onDismissCard])

  const tense = getPeriodTense({ kind: 'month', month, year }, plan.today)
  if (monthlyGoalHours <= 0 || tense === 'past') return null

  if (plan.alreadyOnTrack) {
    const last = assistantHistory[assistantHistory.length - 1]
    const justAccepted =
      last?.action === 'accepted' &&
      plan.projection.state === 'projected_over_goal'
    if (!justAccepted) return null
    return (
      <Card style={{ gap: 0 }}>
        <Text
          style={{
            color: theme.colors.accent,
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('sm'),
          }}
        >
          {i18n.t('assistant.collapsedAfterAccept')}
        </Text>
      </Card>
    )
  }

  const format = (minutes: number) =>
    formatMinutes(minutes, timeDisplayFormat).formatted
  const monthName = formatDisplay({ year, month, day: 1 }, 'MMMM')
  const summary = summarizeProposedPlans(plan.plans, { month, year })

  const header = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <LucideIcon
        icon={LightbulbIcon}
        size={12}
        style={{ color: theme.colors.warn }}
      />
      <Text
        style={{
          fontFamily: theme.fonts.semiBold,
          fontSize: theme.fontSize('xs'),
          color: theme.colors.textAlt,
          textTransform: 'uppercase',
          letterSpacing: tracking(0.5),
          flex: 1,
        }}
      >
        {i18n.t('assistant.label')}
      </Text>
      {!editing ? (
        <IconButton
          icon={SettingsIcon}
          size='xs'
          color={theme.colors.textAlt}
          onPress={openPlanPreferences}
          accessibilityLabel={i18n.t('assistant.settingsA11y')}
        />
      ) : null}
    </View>
  )

  const headline = (() => {
    if (needsSetup) {
      return i18n.t('assistant.planner.title', { month: monthName })
    }
    if (summary.count === 0) {
      return i18n.t('assistant.card.noOpenDaysTitle', { month: monthName })
    }
    if (summary.count === 1 && summary.singleDate) {
      return i18n.t(
        plan.reachesGoal
          ? 'assistant.card.singleDayGoal'
          : 'assistant.card.singleDayToward',
        {
          hours: format(summary.totalMinutes),
          day: formatWeekdayMonthDayCompact(moment(summary.singleDate)),
        }
      )
    }
    if (summary.uniformMinutes !== null) {
      return i18n.t(
        plan.reachesGoal
          ? 'assistant.card.uniformDaysGoal'
          : 'assistant.card.uniformDaysToward',
        {
          hours: format(summary.uniformMinutes),
          days: summary.count,
        }
      )
    }
    return i18n.t(
      plan.reachesGoal
        ? 'assistant.card.spreadDaysGoal'
        : 'assistant.card.spreadDaysToward',
      {
        total: format(summary.totalMinutes),
        days: summary.count,
      }
    )
  })()

  const subtext = (() => {
    if (needsSetup) {
      return i18n.t('assistant.card.setupBody', {
        goal: format(plan.goalMinutes),
      })
    }
    if (summary.count === 0) {
      return i18n.t('assistant.card.noOpenDaysBody', {
        gap: format(plan.remainingGapMinutes),
      })
    }
    const code = plan.recommendation?.rationale.code
    if (code && SPECIAL_RATIONALES.has(code)) {
      return i18n.t(`assistant.rationale.${code}` as TranslationKey, {
        ...plan.recommendation?.rationale.values,
      })
    }
    return i18n.t('assistant.card.gapContext', {
      gap: format(plan.remainingGapMinutes),
      month: monthName,
    })
  })()

  const primaryLabel =
    needsSetup || summary.count === 0
      ? i18n.t('assistant.planner.title', { month: monthName })
      : i18n.t('assistant.button.reviewAndEdit')

  return (
    <Card style={{ gap: 10 }}>
      {header}

      <View style={{ gap: 4 }}>
        <Text
          style={{
            fontSize: theme.fontSize('sm'),
            color: theme.colors.text,
            fontFamily:
              needsSetup || summary.count === 0
                ? theme.fonts.semiBold
                : undefined,
            lineHeight: theme.fontSize('sm') * 1.4,
          }}
        >
          {segmentBoldMarkup(headline).map((segment, i) => (
            <Fragment key={i}>
              <Text
                style={
                  segment.bold
                    ? {
                        fontFamily: theme.fonts.bold,
                        fontSize: theme.fontSize('sm'),
                      }
                    : { fontSize: theme.fontSize('sm') }
                }
              >
                {segment.text}
              </Text>
            </Fragment>
          ))}
        </Text>
        <Text
          style={{
            fontSize: theme.fontSize('xs'),
            color: theme.colors.textAlt,
            lineHeight: theme.fontSize('xs') * 1.45,
          }}
        >
          {segmentBoldMarkup(subtext).map((segment, i) => (
            <Fragment key={i}>
              <Text
                style={
                  segment.bold
                    ? {
                        fontFamily: theme.fonts.semiBold,
                        color: theme.colors.text,
                        fontSize: theme.fontSize('xs'),
                      }
                    : {
                        color: theme.colors.textAlt,
                        fontSize: theme.fontSize('xs'),
                      }
                }
              >
                {segment.text}
              </Text>
            </Fragment>
          ))}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', gap: 10, marginTop: 2 }}>
        <Button
          testID='assistant-open-planner'
          disabled={editing}
          onPress={openPlanner}
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 44,
            backgroundColor: theme.colors.accent,
            paddingHorizontal: 14,
            borderRadius: 999,
          }}
        >
          <Text
            style={{
              color: theme.colors.textInverse,
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('sm'),
            }}
          >
            {primaryLabel}
          </Text>
        </Button>
        {onDismissCard ? (
          <Button
            testID='assistant-dismiss'
            disabled={editing}
            onPress={handleDismiss}
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 44,
              borderColor: theme.colors.border,
              borderWidth: 1,
              paddingHorizontal: 14,
              borderRadius: 999,
            }}
            noTransform
          >
            <Text
              style={{
                color: theme.colors.textAlt,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {i18n.t('assistant.button.dismiss')}
            </Text>
          </Button>
        ) : null}
      </View>

      <AssistantPlannerSheet
        open={plannerOpen}
        onOpenChange={setPlannerOpen}
        target={{ month, year }}
      />
    </Card>
  )
}
