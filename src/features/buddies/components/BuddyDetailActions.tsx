import { useLab } from '@/lib/labs'
import { CalendarSearch } from 'lucide-react-native'
import { View } from 'react-native'
import PullDownMenu from '@/components/ui/PullDownMenu'
import type { ContextMenuEntries } from '@/components/ui/ContextMenu'
import useNow from '@/hooks/useNow'
import { formatStartTime, formatWeekdayMonthDayCompact } from '@/lib/dates'
import { storedDateToLocalDate } from '@/lib/normalizeDate'
import {
  nextPlansForBuddy,
  invitationEditParams,
  type InviteTarget,
} from '../lib/planOccurrences'
import useServiceReport from '@/stores/serviceReport'
import moment from 'moment'
import { useNavigation } from '@react-navigation/native'
import {
  CalendarDays as CalendarDaysIcon,
  CalendarPlus as CalendarPlusIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import { analytics } from '@/lib/analytics'
import i18n from '@/lib/locales'
import type { RootStackNavigation } from '@/types/rootStack'
import type { AppIcon } from '@/components/ui/LucideIcon'

function ActionTile({
  icon,
  label,
  onPress,
  actions,
}: {
  icon: AppIcon
  label: string
  onPress: () => void
  actions?: ContextMenuEntries
}) {
  const theme = useTheme()
  const content = (
    <View
      style={{
        alignItems: 'center',
        gap: 6,
        paddingVertical: 12,
        paddingHorizontal: 8,
        borderRadius: theme.numbers.borderRadiusLg,
        backgroundColor: theme.colors.backgroundLighter,
        borderWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <LucideIcon icon={icon} size={20} color={theme.colors.accent} />
      <Text
        style={{
          color: theme.colors.accent,
          fontFamily: theme.fonts.semiBold,
          fontSize: theme.fontSize('sm'),
          textAlign: 'center',
        }}
      >
        {label}
      </Text>
    </View>
  )
  return (
    <View style={{ flex: 1 }}>
      {actions ? (
        <PullDownMenu fill accessibilityLabel={label} actions={actions}>
          {content}
        </PullDownMenu>
      ) : (
        <Button onPress={onPress} accessibilityLabel={label}>
          {content}
        </Button>
      )}
    </View>
  )
}

export default function BuddyDetailActions({ inboxId }: { inboxId: string }) {
  const navigation = useNavigation<RootStackNavigation>()
  const { now } = useNow()
  const compare = useLab('buddyPlanning')
  const dayPlans = useServiceReport((state) => state.dayPlans)
  const series = useServiceReport((state) => state.recurringPlans)
  const plans = nextPlansForBuddy(dayPlans, compare ? series : [], inboxId, now)
  const open = (plan?: InviteTarget) => {
    analytics.capture('buddy_plan_invite_opened', {
      source: plan ? 'buddy_detail_existing' : 'buddy_detail',
    })
    navigation.navigate(
      'PlanDay',
      plan
        ? invitationEditParams(plan, [inboxId])
        : { prefill: { buddies: [inboxId] } }
    )
  }
  return (
    <XView style={{ gap: 12 }}>
      <ActionTile
        icon={CalendarPlusIcon}
        label={i18n.t('buddies_inviteToPlan')}
        onPress={() => open()}
        actions={
          plans.length
            ? [
                [
                  {
                    id: 'new',
                    title: i18n.t('createPlan'),
                    systemImage: 'calendar.badge.plus',
                    onPress: () => open(),
                  },
                ],
                plans.map((plan) => ({
                  id: plan.id,
                  systemImage: plan.recurringPlanId
                    ? ('repeat' as const)
                    : undefined,
                  title: [
                    formatWeekdayMonthDayCompact(
                      moment(storedDateToLocalDate(plan.date))
                    ),
                    plan.anytime || plan.startTimeInMinutes === undefined
                      ? undefined
                      : formatStartTime(plan.startTimeInMinutes),
                    plan.title,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                  onPress: () => open(plan),
                })),
              ]
            : undefined
        }
      />
      <ActionTile
        icon={compare ? CalendarSearch : CalendarDaysIcon}
        label={i18n.t(
          compare ? 'buddies_findTimeTogether' : 'buddies_viewOnCalendar'
        )}
        onPress={() =>
          compare
            ? navigation.navigate('Find Time Together', { inboxId })
            : navigation.navigate('Root', { screen: 'Schedule' } as never, {
                pop: true,
              })
        }
      />
    </XView>
  )
}
