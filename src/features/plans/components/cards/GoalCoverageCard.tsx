import { X as XIcon } from 'lucide-react-native'
import { View } from 'react-native'
import PopoverCard from '@/components/PopoverCard'
import Button from '@/components/ui/Button'
import CircularProgress from '@/components/ui/CircularProgress'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import SimpleProgressBar from '@/components/ui/SimpleProgressBar'
import useTheme from '@/contexts/theme'
import useMonthlyGoal from '@/hooks/useMonthlyGoal'
import useProjectedTotal from '@/hooks/useProjectedTotal'
import { goalProgress } from '@/lib/goalProgress'
import i18n from '@/lib/locales'
import { useFormattedMinutes } from '@/lib/minutes'
import { tracking } from '@/lib/tracking'
import type { ScheduleCardProps } from '@/features/plans/components/cards/types'

const GoalStat = ({ label, value }: { label: string; value: string }) => {
  const theme = useTheme()

  return (
    <View
      style={{
        flex: 1,
        gap: 4,
        padding: 12,
        borderRadius: theme.numbers.borderRadiusMd,
        backgroundColor: theme.colors.backgroundLighter,
      }}
    >
      <Text
        style={{
          color: theme.colors.textAlt,
          fontSize: theme.fontSize('xs'),
          textTransform: 'uppercase',
          letterSpacing: tracking(0.5),
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          color: theme.colors.text,
          fontFamily: theme.fonts.semiBold,
          fontSize: theme.fontSize('lg'),
        }}
      >
        {value}
      </Text>
    </View>
  )
}

const GoalInsightContent = ({
  onClose,
  coveredPercent,
  projected,
  goal,
  leftToPlan,
  goalProgress: progressValue,
  onEditGoal,
}: {
  onClose: () => void
  coveredPercent: number
  projected: string
  goal: string
  leftToPlan: string
  goalProgress: number
  onEditGoal?: () => void
}) => {
  const theme = useTheme()

  return (
    <>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            flexShrink: 1,
            gap: 8,
          }}
        >
          <CircularProgress
            progress={progressValue}
            size={18}
            strokeWidth={3}
            color={theme.colors.accent}
            trackColor={theme.colors.border}
          />
          <Text
            accessibilityRole='header'
            style={{
              flexShrink: 1,
              color: theme.colors.text,
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('xl'),
            }}
          >
            {i18n.t('scheduleInsights.goalCoverage')}
          </Text>
        </View>
        <IconButton
          icon={XIcon}
          size='lg'
          onPress={onClose}
          accessibilityLabel={i18n.t('close')}
        />
      </View>

      <View style={{ gap: 8 }}>
        <Text
          style={{
            color: theme.colors.accent,
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize('2xl'),
          }}
        >
          {i18n.t('scheduleInsights.percentCovered', {
            percent: coveredPercent,
          })}
        </Text>
        <Button
          noTransform
          accessibilityRole={onEditGoal ? 'button' : undefined}
          onPress={
            onEditGoal
              ? () => {
                  onClose()
                  setTimeout(onEditGoal, 150)
                }
              : undefined
          }
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Text
              style={{
                color: theme.colors.textAlt,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                textTransform: 'uppercase',
                letterSpacing: tracking(0.5),
              }}
            >
              {i18n.t('scheduleInsights.monthlyGoal')}
            </Text>
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontFamily: theme.fonts.semiBold,
                }}
              >
                {goal}
              </Text>
              {onEditGoal ? (
                <LucideIcon
                  icon={ChevronForwardIcon}
                  color={theme.colors.textAlt}
                  size={12}
                />
              ) : null}
            </View>
          </View>
        </Button>
        <SimpleProgressBar
          percentage={progressValue}
          color={theme.colors.accent}
          height={10}
          animated={false}
        />
      </View>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        <GoalStat
          label={i18n.t('scheduleInsights.projected')}
          value={projected}
        />
        <GoalStat
          label={i18n.t('scheduleInsights.leftToPlan')}
          value={leftToPlan}
        />
      </View>

      <Text
        style={{
          color: theme.colors.textAlt,
          fontSize: theme.fontSize('sm'),
        }}
      >
        {i18n.t('scheduleInsights.coverageDescription')}
      </Text>
    </>
  )
}

export default function GoalCoverageCard({
  month,
  year,
  size,
  editing,
  onEditGoal,
}: ScheduleCardProps) {
  const theme = useTheme()
  const { effectiveGoalHours } = useMonthlyGoal({ month, year })
  const goalMinutes = Math.round(effectiveGoalHours * 60)
  const { projection } = useProjectedTotal(
    { kind: 'month', month, year },
    goalMinutes
  )

  const coverageProgress =
    goalMinutes > 0
      ? goalProgress({
          minutes: projection.projectedMinutes,
          goalMinutes,
        })
      : null
  const coveredPercent = coverageProgress
    ? Math.round(coverageProgress.percent)
    : 0
  const goalProgressFraction = coverageProgress?.fraction ?? 0

  const projected = useFormattedMinutes(projection.projectedMinutes)
  const goal = useFormattedMinutes(goalMinutes)
  const leftToPlan = useFormattedMinutes(projection.standardGapMinutes)
  const value = i18n.t('scheduleInsights.percentCovered', {
    percent: coveredPercent,
  })
  const label = i18n.t('scheduleInsights.ofGoal', {
    goal: goal.formatted,
  })

  if (goalMinutes <= 0) return null
  const wide = size === 'wide'

  return (
    <PopoverCard
      containerStyle={{ flex: 1 }}
      cardStyle={{
        minHeight: 84,
        padding: wide ? 16 : 12,
        gap: 10,
        justifyContent: 'space-between',
      }}
      fill
      disabled={editing}
      accessibilityLabel={`${value}. ${label}`}
      accessibilityHint={i18n.t('scheduleInsights.tapForDetails')}
      popoverContent={({ close }) => (
        <GoalInsightContent
          onClose={close}
          coveredPercent={coveredPercent}
          projected={projected.formatted}
          goal={goal.formatted}
          leftToPlan={leftToPlan.formatted}
          goalProgress={goalProgressFraction}
          onEditGoal={onEditGoal}
        />
      )}
    >
      <View style={{ flex: 1, justifyContent: 'center', gap: wide ? 10 : 6 }}>
        <View
          style={{
            flexDirection: wide ? 'row' : 'column',
            alignItems: wide ? 'baseline' : 'stretch',
            justifyContent: 'space-between',
            gap: wide ? 8 : 6,
          }}
        >
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            style={{
              color: theme.colors.text,
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('2xl'),
              flexShrink: 1,
            }}
          >
            {value}
          </Text>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                flexShrink: 1,
              }}
            >
              <CircularProgress
                progress={goalProgressFraction}
                size={16}
                strokeWidth={3}
                color={theme.colors.accent}
                trackColor={theme.colors.border}
              />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{
                  flexShrink: 1,
                  color: theme.colors.textAlt,
                  fontFamily: theme.fonts.semiBold,
                  fontSize: theme.fontSize('sm'),
                }}
              >
                {label}
              </Text>
            </View>
            {!editing ? (
              <LucideIcon
                icon={ChevronForwardIcon}
                color={theme.colors.textAlt}
                size={12}
              />
            ) : null}
          </View>
        </View>
        {wide ? (
          <View style={{ gap: 8 }}>
            <SimpleProgressBar
              percentage={goalProgressFraction}
              color={theme.colors.accent}
              height={7}
              animated={false}
            />
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('xs'),
                }}
              >
                {`${i18n.t('scheduleInsights.projected')}: `}
                <Text
                  style={{
                    color: theme.colors.text,
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('xs'),
                  }}
                >
                  {projected.formatted}
                </Text>
              </Text>
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('xs'),
                }}
              >
                {`${i18n.t('scheduleInsights.leftToPlan')}: `}
                <Text
                  style={{
                    color: theme.colors.text,
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('xs'),
                  }}
                >
                  {leftToPlan.formatted}
                </Text>
              </Text>
            </View>
          </View>
        ) : null}
      </View>
    </PopoverCard>
  )
}
