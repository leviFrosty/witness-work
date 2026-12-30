import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { Check, X } from 'lucide-react-native'
import moment from 'moment'
import Button from '@/components/ui/Button'
import { ArrowBackwardIcon } from '@/components/ui/DirectionalIcon'
import useReadableAccent from '@/hooks/useReadableAccent'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import FoldPane from '@/components/ui/layout/FoldPane'
import Wrapper from '@/components/ui/layout/Wrapper'
import useTheme, { ThemeContext } from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import { analytics } from '@/lib/analytics'
import { formatWeekdayMonthDayCompact } from '@/lib/dates'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import useServiceReport from '@/stores/serviceReport'
import type { RootStackParamList } from '@/types/rootStack'
import AskToJoinButton from '../components/AskToJoinButton'
import BuddyPicker from '../components/BuddyPicker'
import {
  ScheduleDates,
  ScheduleToolbar,
  type SchedulePanel,
} from '../components/ScheduleToolbar'
import ScheduleWeek from '../components/ScheduleWeek'
import ScheduleTimeline from '../components/ScheduleTimeline'
import useAskToJoin from '../hooks/useAskToJoin'
import useLiveBuddiesSync from '../hooks/useLiveBuddiesSync'
import {
  type InviteTarget,
  invitationEditParams,
  canInvite,
  plansOnDay,
} from '../lib/planOccurrences'
import { occurrencePlan } from '../lib/recurringInvites'
import { buddyDisplayName } from '../lib/buddyProfile'
import { buildBuddyCardDays, BUDDY_CARD_HORIZON_DAYS } from '../lib/card'
import { cardPlanLabel } from '../lib/cardPlanLabel'
import {
  covers,
  DAY_MINUTES,
  scheduleDays,
  suggestedDay,
  togetherPlanDraft,
  type PlanTime,
} from '../lib/findTimeTogether'
import { useBuddies } from '../stores/buddiesStore'

type Props = NativeStackScreenProps<RootStackParamList, 'Find Time Together'>

export default function FindTimeTogetherScreen({ route, navigation }: Props) {
  useLiveBuddiesSync()
  const theme = useTheme()
  const { colors, fonts } = theme
  const roster = useBuddies((s) => s.buddies)
  const cards = useBuddies((s) => s.cards)
  const active = useMemo(
    () => roster.filter((b) => b.status === 'active'),
    [roster]
  )
  const [selection, setSelection] = useState(() =>
    route.params
      ? [route.params.inboxId]
      : active.length === 1
        ? [active[0].inboxId]
        : []
  )
  const selected = useMemo(
    () => active.filter((b) => selection.includes(b.inboxId)),
    [active, selection]
  )
  const ids = selected.map((b) => b.inboxId)
  const { now } = useNow()
  const dayPlans = useServiceReport((s) => s.dayPlans)
  const recurring = useServiceReport((s) => s.recurringPlans)
  const today = moment(now).format('YYYY-MM-DD')
  const minute = moment(now).hours() * 60 + moment(now).minutes()
  const mine = useMemo(
    () => buildBuddyCardDays(dayPlans, recurring, moment(today).toDate()),
    [dayPlans, recurring, today]
  )
  const days = useMemo(
    () =>
      scheduleDays(
        today,
        BUDDY_CARD_HORIZON_DAYS,
        [mine, ...selected.map((b) => cards[b.inboxId]?.days ?? [])],
        minute
      ),
    [today, mine, selected, cards, minute]
  )
  const [date, setDate] = useState(route.params?.day)
  const day = days.find((d) => d.key === date) ?? suggestedDay(days)
  const [choice, setChoice] = useState<PlanTime>()
  const time = choice ?? day.proposal
  const [panel, setPanel] = useState<SchedulePanel>(
    selection.length ? 'schedule' : 'people'
  )
  const picking = panel === 'people' || !ids.length
  const [draftIds, setDraftIds] = useState<string[]>()
  const pendingIds = draftIds ?? ids
  const canConfirm = picking ? pendingIds.length > 0 : ids.length > 0
  const [focus, setFocus] = useState(0)
  const [wide, setWide] = useState(false)
  const [anytime, setAnytime] = useState(false)
  const [person, setPerson] = useState<number>()
  const [editing, setEditing] = useState<InviteTarget>()
  const askToJoin = useAskToJoin('find_time_together')
  const format = usePreferences((s) => s.timeDisplayFormat)
  const source = route.params ? 'buddy_detail' : 'buddies'
  useEffect(() => {
    analytics.capture('buddies_find_time_opened', { source })
  }, [source])
  const changeDate = useCallback((key: string) => {
    setDate(key)
    setChoice(undefined)
    setPanel('schedule')
  }, [])
  const changeTime = (value: PlanTime, refocus = true) => {
    setAnytime(false)
    if (refocus) setFocus((f) => f + 1)
    setDate(day.key)
    setChoice((prev) =>
      prev?.s === value.s && prev.m === value.m ? prev : value
    )
  }
  const newPlan = (proposal?: PlanTime) => {
    analytics.capture('buddy_plan_invite_opened', {
      source: 'find_time_together',
      multiple_buddies: ids.length > 1,
      has_start_time: !!proposal,
      overlap: !!proposal && day.plans.every((p) => covers(p, proposal)),
    })
    navigation.navigate(
      'PlanDay',
      togetherPlanDraft(day.day.toDate(), ids, proposal)
    )
  }
  const hints: Record<string, string> = {}
  if (picking)
    for (const buddy of active) {
      const next = cards[buddy.inboxId]?.days.find((d) =>
        date ? d.d === date : d.d >= today
      )
      if (next?.p.length)
        hints[buddy.inboxId] = date
          ? cardPlanLabel(next.p[0], format)
          : formatWeekdayMonthDayCompact(moment(next.d))
    }
  const buddy = person === undefined ? undefined : selected[person - 1]
  const own =
    person === 0
      ? plansOnDay(day.key, dayPlans, recurring)
          .filter((p) => p.minutes > 0)
          .map((item) =>
            item.source === 'day'
              ? item.plan
              : {
                  ...occurrencePlan(item.plan, day.day.toDate()),
                  recurringPlanId: item.plan.id,
                }
          )
      : []
  const plans = person === undefined ? [] : (day.plans[person] ?? [])
  const ios = Platform.OS === 'ios' && !wide
  const done = picking || (!ios && panel === 'date')

  const close = () => {
    if (picking && ids.length) {
      setDraftIds(undefined)
      setPanel('schedule')
    } else if (!picking && panel !== 'schedule') setPanel('schedule')
    else navigation.goBack()
  }
  const confirm = () => {
    if (!done) return newPlan(wide && anytime ? undefined : time)
    if (picking) {
      setSelection(pendingIds)
      setDraftIds(undefined)
    }
    setPanel('schedule')
  }
  const accent = useReadableAccent()
  const sheetTheme = useMemo(
    () => ({ ...theme, colors: { ...theme.colors, info: accent } }),
    [theme, accent]
  )
  const full = wide || ios
  const floating = !full || (picking && wide)
  const calendar = panel === 'date'
  const { height } = useWindowDimensions()
  return (
    <Wrapper
      insets={ios ? 'bottom' : 'both'}
      style={{
        flex: 1,
        backgroundColor: ios ? colors.backgroundLighter : 'rgba(0,0,0,0.6)',
      }}
    >
      <FoldPane>
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: full ? 0 : 6,
            paddingBottom:
              Platform.OS === 'web' && !wide && !calendar && !picking
                ? height * 0.08
                : full
                  ? 0
                  : 6,
          }}
          onLayout={(event) => setWide(event.nativeEvent.layout.width >= 700)}
        >
          <ThemeContext.Provider value={sheetTheme}>
            <View
              style={{
                backgroundColor: ios ? colors.backgroundLighter : colors.card,
                width: full ? '100%' : '90%',
                maxWidth: picking ? 600 : undefined,
                height: full ? '100%' : calendar ? 'auto' : height * 0.85,
                maxHeight: '100%',
                borderRadius: floating ? inputLayout.sectionRadius : 0,
                borderCurve: 'continuous',
                boxShadow: ios ? undefined : '0 12px 30px rgba(0,0,0,0.36)',
                overflow: 'hidden',
              }}
            >
              {ios && !picking && (
                <ScheduleWeek
                  {...{
                    day,
                    days,
                    panel,
                    setPanel,
                    close,
                    confirm,
                    changeDate,
                  }}
                />
              )}
              {(!full || picking) && (
                <View
                  style={{
                    minHeight: inputLayout.rowMinHeight,
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingHorizontal: 8,
                  }}
                >
                  <Pressable
                    accessibilityRole='button'
                    accessibilityLabel={i18n.t('close')}
                    onPress={close}
                    style={{
                      width: 48,
                      height: 48,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <LucideIcon
                      icon={calendar ? ArrowBackwardIcon : X}
                      size={22}
                      color={colors.text}
                    />
                  </Pressable>
                  <Text
                    accessibilityRole='header'
                    style={{
                      flex: 1,
                      paddingHorizontal: 10,
                      fontFamily: fonts.semiBold,
                      color: colors.text,
                      fontSize: 18,
                    }}
                  >
                    {i18n.t(
                      picking
                        ? 'buddies_chooseToCompare'
                        : calendar
                          ? 'buddies_chooseDate'
                          : 'buddies_chooseTime'
                    )}
                  </Text>
                  <Pressable
                    testID={done ? 'schedule-done' : 'find-time-new-plan'}
                    accessibilityRole='button'
                    accessibilityLabel={i18n.t(done ? 'done' : 'newPlan')}
                    disabled={!canConfirm}
                    onPress={confirm}
                    style={{
                      width: 48,
                      height: 48,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <LucideIcon
                      icon={Check}
                      size={25}
                      color={canConfirm ? accent : colors.textAlt}
                    />
                  </Pressable>
                </View>
              )}
              {picking ? (
                <ScrollView
                  keyboardShouldPersistTaps='handled'
                  contentContainerStyle={{
                    padding: 18,
                    gap: 20,
                    maxWidth: 680,
                    width: '100%',
                    alignSelf: 'center',
                  }}
                >
                  <BuddyPicker
                    chipsOnly
                    value={pendingIds}
                    onChange={setDraftIds}
                    hints={hints}
                  />
                  <Text
                    style={{
                      fontSize: 14,
                      color: colors.textAlt,
                    }}
                  >
                    {i18n.t('buddies_comparePrivacy')}
                  </Text>
                </ScrollView>
              ) : (
                <>
                  <ScheduleToolbar
                    ios={ios}
                    {...{
                      day,
                      time,
                      wide,
                      panel,
                      setPanel,
                      changeTime,
                      close,
                      confirm,
                      anytime,
                      setAnytime,
                    }}
                    onAnytime={() => newPlan()}
                    showMine={() => setPerson(0)}
                  />
                  {calendar && !ios ? (
                    <ScheduleDates
                      days={days}
                      selected={day}
                      pick={changeDate}
                    />
                  ) : (
                    <ScheduleTimeline
                      key={day.key + wide + focus}
                      anytime={wide && anytime}
                      people={selected}
                      day={day}
                      time={time}
                      wide={wide}
                      now={day.key === today ? minute : undefined}
                      onChange={(value) => changeTime(value, false)}
                      showPlans={setPerson}
                      editPeople={() => setPanel('people')}
                      remove={(b) =>
                        setSelection(ids.filter((id) => id !== b.inboxId))
                      }
                    />
                  )}
                </>
              )}
            </View>
          </ThemeContext.Provider>
        </View>
      </FoldPane>
      <Sheet
        open={person !== undefined && !editing}
        onOpenChange={(open) => {
          if (!open) setPerson(undefined)
        }}
        onClosed={() => {
          if (editing) {
            navigation.navigate('PlanDay', invitationEditParams(editing, ids))
            setEditing(undefined)
            setPerson(undefined)
          }
        }}
        accessibilityLabel={i18n.t('plans')}
      >
        <Sheet.ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ flex: 1, fontFamily: fonts.bold, fontSize: 20 }}>
              {buddy ? buddyDisplayName(buddy) : i18n.t('buddies_you')}
            </Text>
            <IconButton
              icon={X}
              accessibilityLabel={i18n.t('close')}
              onPress={() => setPerson(undefined)}
              size='lg'
            />
          </View>
          {!plans.length && (
            <Text>
              {i18n.t(buddy ? 'buddies_noSharedPlans' : 'noPlansThisDay')}
            </Text>
          )}
          {plans.map((plan, i) => {
            const label = cardPlanLabel(plan, format)
            const existing = own[i]
            return (
              <View
                key={i}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  minHeight: 44,
                }}
              >
                <Button
                  style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}
                  disabled={plan.s === undefined}
                  onPress={() => {
                    if (plan.s !== undefined)
                      changeTime({
                        s: plan.s,
                        m: Math.min(plan.m, DAY_MINUTES - plan.s),
                      })
                    setPerson(undefined)
                  }}
                >
                  <Text
                    style={{
                      color: plan.s === undefined ? colors.text : accent,
                    }}
                  >
                    {label}
                  </Text>
                </Button>
                {buddy && (
                  <AskToJoinButton
                    buddy={buddy}
                    d={day.key}
                    plan={plan}
                    label={formatWeekdayMonthDayCompact(day.day) + ', ' + label}
                    askToJoin={askToJoin}
                  />
                )}
                {existing && canInvite(existing, ids, now) && (
                  <Button
                    style={{ minHeight: 44, justifyContent: 'center' }}
                    onPress={() => {
                      analytics.capture('buddy_plan_invite_opened', {
                        source: 'find_time_existing',
                        multiple_buddies: ids.length > 1,
                      })
                      setEditing(existing)
                    }}
                  >
                    <Text style={{ color: accent }}>
                      {i18n.t('buddies_usePlan')}
                    </Text>
                  </Button>
                )}
              </View>
            )
          })}
        </Sheet.ScrollView>
      </Sheet>
    </Wrapper>
  )
}
