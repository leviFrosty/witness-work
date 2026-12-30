import { useState, type ReactNode } from 'react'
import { Alert, View } from 'react-native'
import moment from 'moment'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import DateTimePicker from '@/components/ui/DateTimePicker'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import { analytics } from '@/lib/analytics'
import { formatDateTime } from '@/lib/dates'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import { atMinutesOfDay, localDayKey } from '@/lib/normalizeDate'
import { toast } from '@/stores/toasts'
import type { DayPlan } from '@/types/timeEntry'
import { buddiesEngine } from '../lib/buddiesService'
import { buddyDisplayName } from '../lib/buddyProfile'
import {
  canSuggest,
  matchesPlan,
  validSuggestion,
} from '../lib/planSuggestions'
import {
  incomingShareKey,
  type Buddy,
  type IncomingShare,
  type ReceivedSuggestion,
} from '../lib/state'
import { useBuddies } from '../stores/buddiesStore'
import BuddiesSection from './BuddiesSection'

const localTime = ({ d, s }: { d: string; s?: number }) =>
  atMinutesOfDay(moment(d, 'YYYY-MM-DD'), s ?? 540)
const label = (time: { d: string; s: number }) =>
  formatDateTime(localTime(time), { style: 'medium' })

export type SuggestionAction = {
  toggle: () => void
  label: string
  busy: boolean
}
type SuggestionProps = {
  share: IncomingShare
  renderActions?: (suggest?: SuggestionAction) => ReactNode
}
export function SuggestPlanTime({ share, renderActions }: SuggestionProps) {
  const enabled = useLab('buddyPlanning')
  const { now } = useNow()
  if (!enabled || !canSuggest(share, now))
    return renderActions ? (
      <View style={{ paddingHorizontal: 16 }}>{renderActions()}</View>
    ) : null
  return (
    <SuggestionForm
      key={share.suggestFor}
      share={share}
      now={now}
      renderActions={renderActions}
    />
  )
}

function SuggestionForm({
  share,
  now,
  renderActions,
}: SuggestionProps & { now: number }) {
  const theme = useTheme()
  const [draft, setDraft] = useState<Date>()
  const [busy, setBusy] = useState(false)
  const previous = share.suggestion
  const time = draft && {
    d: localDayKey(draft),
    s: draft.getHours() * 60 + draft.getMinutes(),
  }
  const valid =
    time &&
    validSuggestion(share.details, time, now) &&
    (time.d !== previous?.d || time.s !== previous.s)
  const hint = { color: theme.colors.textAlt, fontSize: theme.fontSize('sm') }
  const toggle = () => {
    if (draft) {
      setDraft(undefined)
      analytics.capture('buddy_time_suggestion', { action: 'cancelled' })
      return
    }
    analytics.capture('buddy_time_suggestion', { action: 'opened' })
    const editing =
      previous && !previous.result && localTime(previous).valueOf() > now
    const start = localTime(editing ? previous : share.details)
    if (!editing) {
      if (share.details.s !== undefined) start.add(30, 'minutes')
      else if (start.valueOf() <= now) start.add(1, 'day')
    }
    if (!editing && previous && start.isSame(localTime(previous), 'minute')) {
      start.add(30, 'minutes')
    }
    setDraft(start.toDate())
  }
  const submit = async () => {
    if (!time || !valid || share.suggestFor === undefined || busy) return
    setBusy(true)
    const result = await buddiesEngine.suggestPlanTime(
      incomingShareKey(share.from, share.shareId),
      share.suggestFor,
      time
    )
    setBusy(false)
    setDraft(undefined)
    analytics.capture('buddy_time_suggestion', { action: result })
    if (result === 'stale') toast.error(i18n.t('planSuggestion_stale'))
    else if (result === 'queued') toast.info(i18n.t('planSuggestion_queued'))
    else toast.success(i18n.t('planSuggestion_sent'))
  }
  const actionLabel = i18n.t(
    draft
      ? 'cancel'
      : previous && !previous.result
        ? 'planSuggestion_change'
        : 'planSuggestion_button'
  )
  return (
    <View
      style={{
        borderTopWidth: renderActions ? 0 : 1,
        borderColor: theme.colors.border,
        paddingHorizontal: 16,
        paddingBottom: draft ? 16 : renderActions ? 0 : 4,
      }}
    >
      {previous && (previous.result !== 'accepted' || share.planChange) ? (
        <Text style={{ ...hint, paddingTop: 12 }}>
          {i18n.t(
            previous.result === 'accepted'
              ? 'planSuggestion_accepted'
              : previous.result === 'declined'
                ? 'planSuggestion_declined'
                : localTime(previous).valueOf() <= now
                  ? 'planSuggestion_expired'
                  : previous.unsent
                    ? 'planSuggestion_waiting'
                    : 'planSuggestion_pending',
            { when: label(previous) }
          )}
        </Text>
      ) : null}
      {renderActions && !draft ? (
        renderActions({ toggle, label: actionLabel, busy })
      ) : (
        <Button
          onPress={toggle}
          disabled={busy}
          accessibilityRole='button'
          style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: 'center' }}
        >
          <Text
            style={{
              color: theme.colors.accent,
              fontFamily: theme.fonts.medium,
            }}
          >
            {actionLabel}
          </Text>
        </Button>
      )}
      {draft ? (
        <View style={{ gap: 12 }}>
          <DateTimePicker
            iOSMode='datetime'
            value={draft}
            minimumDate={new Date(now)}
            onChange={(_, next) => next && setDraft(next)}
            testID='suggest-plan-time'
          />
          <Text style={hint}>
            {i18n.t(
              valid ? 'planSuggestion_privacy' : 'planSuggestion_invalid'
            )}
          </Text>
          <ActionButton disabled={!valid || busy} onPress={submit}>
            {i18n.t('planSuggestion_submit')}
          </ActionButton>
        </View>
      ) : null}
    </View>
  )
}

export function ReviewPlanTimes({
  plan,
  buddies,
  now,
}: {
  plan: DayPlan
  buddies: Buddy[]
  now: number
}) {
  const enabled = useLab('buddyPlanning')
  const suggestions = useBuddies((s) => s.planSuggestions)
  if (!enabled) return null
  const pending = Object.values(suggestions).filter(
    (item) => !item.decision && matchesPlan(plan, item, now)
  )
  return pending.map((item) => {
    const buddy = buddies.find(
      (b) => b.inboxId === item.from && b.status === 'active'
    )
    return buddy ? <Review key={item.from} item={item} buddy={buddy} /> : null
  })
}

function Review({ item, buddy }: { item: ReceivedSuggestion; buddy: Buddy }) {
  const theme = useTheme()
  const when = label(item)
  const decide = (result: 'accepted' | 'declined') => {
    const done = buddiesEngine.decidePlanTime(item, result)
    analytics.capture('buddy_time_suggestion_review', {
      action: done ? result : 'stale',
    })
    if (!done) toast.error(i18n.t('planSuggestion_stale'))
    else
      toast.success(
        i18n.t(
          result === 'accepted' ? 'planSuggestion_moved' : 'planSuggestion_kept'
        )
      )
  }
  const confirm = () =>
    Alert.alert(
      i18n.t('planSuggestion_confirm', { when }),
      i18n.t('planSuggestion_everyone'),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('planSuggestion_move'),
          onPress: () => decide('accepted'),
        },
      ]
    )
  return (
    <BuddiesSection title={i18n.t('planSuggestion_review')}>
      <View style={{ padding: 20, gap: 12 }}>
        <Text>
          {i18n.t('planSuggestion_from', { name: buddyDisplayName(buddy) })}
        </Text>
        <Text style={{ fontFamily: theme.fonts.semiBold }}>{when}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <Button
            onPress={() => decide('declined')}
            accessibilityRole='button'
            style={{
              minHeight: MIN_TOUCH_TARGET,
              flexGrow: 1,
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <Text style={{ color: theme.colors.textAlt }}>
              {i18n.t('buddies_decline')}
            </Text>
          </Button>
          <ActionButton
            submitShortcut={false}
            onPress={confirm}
            style={{ flexGrow: 1 }}
          >
            {i18n.t('planSuggestion_move')}
          </ActionButton>
        </View>
      </View>
    </BuddiesSection>
  )
}
