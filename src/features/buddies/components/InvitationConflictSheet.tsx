import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import moment from 'moment'
import { X } from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import useTheme from '@/contexts/theme'
import { formatPlanWhen } from '@/lib/planWhen'
import i18n from '@/lib/locales'
import BuddiesSection from '@/features/buddies/components/BuddiesSection'
import type { ConflictReview } from '@/features/buddies/lib/answerShare'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import type {
  ConflictChoice,
  InvitationConflict,
} from '@/features/buddies/lib/invitationConflicts'
import { organizerMinutes } from '@/features/buddies/lib/linkedPlans'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

const labels = {
  private: 'buddies_conflictPrivate',
  recurring: 'buddies_conflictRecurring',
  linked: 'buddies_conflictLinked',
  invited: 'buddies_conflictInvited',
  invitation: 'buddies_conflictInvitation',
  followUp: 'buddies_followUp',
} as const

function when(day: string, start?: number, minutes?: number) {
  return formatPlanWhen({
    date: moment(day, 'YYYY-MM-DD').toDate(),
    startTimeInMinutes: start,
    anytime: start === undefined,
    minutes,
  })
}

function ConflictRow({
  item,
  last,
}: {
  item: InvitationConflict
  last: boolean
}) {
  const theme = useTheme()
  const buddy = useBuddies((state) =>
    state.buddies.find((b) => b.inboxId === item.from)
  )
  const label = i18n.t(labels[item.kind])
  return (
    <View
      style={{
        gap: 4,
        paddingVertical: 14,
        paddingHorizontal: 18,
        borderBottomWidth: last ? 0 : 1,
        borderColor: theme.colors.border,
      }}
    >
      <Text style={{ fontFamily: theme.fonts.semiBold }}>
        {[item.title || label, buddy && buddyDisplayName(buddy)]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      <Text
        style={{ color: theme.colors.textAlt, fontSize: theme.fontSize('sm') }}
      >
        {[when(item.day, item.start, item.minutes), item.title && label]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </View>
  )
}

export default function InvitationConflictSheet({
  review: { share, conflicts },
  onChoice,
}: {
  review: ConflictReview
  onChoice: (choice: ConflictChoice) => void
}) {
  const theme = useTheme()
  const buddy = useBuddies((state) =>
    state.buddies.find((b) => b.inboxId === share.from)
  )
  const [open, setOpen] = useState(false)
  const choice = useRef<ConflictChoice | null>(null)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(true))
    return () => {
      cancelAnimationFrame(frame)
      onChoice('cancel')
    }
  }, [onChoice])
  const choose = (value: ConflictChoice) => {
    if (choice.current) return
    choice.current = value
    setOpen(false)
  }
  const { d, s, title } = share.details
  const privateCount = conflicts.filter((c) => c.replace).length
  const heading = i18n.t('buddies_conflictTitle')
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) choose('cancel')
      }}
      onClosed={() => onChoice(choice.current ?? 'cancel')}
      accessibilityLabel={heading}
      testID='buddy-plan-conflicts'
    >
      <Sheet.ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Text
            accessibilityRole='header'
            style={{
              flex: 1,
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('xl'),
            }}
          >
            {heading}
          </Text>
          <IconButton
            icon={X}
            size='lg'
            accessibilityLabel={i18n.t('cancel')}
            onPress={() => choose('cancel')}
          />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: theme.fonts.semiBold }}>
            {[title || i18n.t('buddies_plan'), buddy && buddyDisplayName(buddy)]
              .filter(Boolean)
              .join(' · ')}
          </Text>
          <Text>{when(d, s, organizerMinutes(share))}</Text>
        </View>
        <BuddiesSection title={i18n.t('buddies_conflictSchedule')}>
          {conflicts.map((item, index) => (
            <ConflictRow
              key={item.key}
              item={item}
              last={index === conflicts.length - 1}
            />
          ))}
        </BuddiesSection>
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.colors.textAlt }}>
            {i18n.t(
              privateCount > 0
                ? 'buddies_conflictReplaceHint'
                : 'buddies_conflictKeepHint'
            )}
          </Text>
          {privateCount > 0 ? (
            <Button
              accessibilityRole='button'
              style={{
                minHeight: 48,
                alignSelf: 'center',
                justifyContent: 'center',
              }}
              onPress={() => choose('replace')}
            >
              <Text
                style={{
                  color: theme.colors.error,
                  fontFamily: theme.fonts.semiBold,
                }}
              >
                {i18n.t(
                  privateCount === 1
                    ? 'buddies_conflictReplaceOne'
                    : 'buddies_conflictReplace'
                )}
              </Text>
            </Button>
          ) : null}
          <ActionButton
            submitShortcut={false}
            onPress={() => choose('keep_both')}
          >
            {i18n.t(
              conflicts.length === 1
                ? 'buddies_keepBoth'
                : 'buddies_conflictKeepAll'
            )}
          </ActionButton>
        </View>
      </Sheet.ScrollView>
    </Sheet>
  )
}
