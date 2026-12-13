import { useEffect } from 'react'
import { Alert } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import {
  CalendarClock as CalendarClockIcon,
  X as XIcon,
} from 'lucide-react-native'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import DetailsLayout from '@/components/ui/layout/DetailsLayout'
import LucideIcon from '@/components/ui/LucideIcon'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import useNow from '@/hooks/useNow'
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import { toast } from '@/stores/toasts'
import type { RootStackParamList } from '@/types/rootStack'
import BuddiesSection from '@/features/buddies/components/BuddiesSection'
import FollowUpInvitationCard from '@/features/buddies/components/FollowUpInvitationCard'
import InvitationAnswerSection from '@/features/buddies/components/InvitationAnswerSection'
import useAnswerShare from '@/features/buddies/hooks/useAnswerShare'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import { isOpenFollowUpInvitation } from '@/features/buddies/lib/linkedPlans'
import { incomingShareKey } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

type Props = NativeStackScreenProps<RootStackParamList, 'Follow-Up Invitation'>

export default function FollowUpInvitationScreen({ route, navigation }: Props) {
  const theme = useTheme()
  const { from, shareId } = route.params
  const { now } = useNow()
  const enabled = useBuddiesEnabled()
  const sharedContactsLab = useLab('sharedContacts')
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const { cancelAcceptedFollowUp } = useSharedContacts()
  const share = useBuddies(
    (state) => state.incomingShares[incomingShareKey(from, shareId)]
  )
  const buddy = useBuddies((state) =>
    state.buddies.find((candidate) => candidate.inboxId === from)
  )
  const { busy, answer } = useAnswerShare('follow_up_details')
  const open = enabled && !!buddy && isOpenFollowUpInvitation(share, now)

  useEffect(() => {
    if (!open && navigation.canGoBack()) navigation.goBack()
  }, [open, navigation])

  if (!open || !buddy) return null

  const buddyName = buddyDisplayName(buddy)
  const showProposals =
    sharedContactsLab &&
    !dataProtectionMode &&
    (share.status === 'pending' || share.status === 'going')

  const cancelWithReason = (reason?: string) => {
    void cancelAcceptedFollowUp({
      fromInboxId: from,
      shareId,
      reason,
    }).then((ok) => {
      if (!ok) return
      toast.success(
        i18n.t('followUpProposals.canceledToast', { name: buddyName })
      )
      if (navigation.canGoBack()) navigation.goBack()
    })
  }

  const handleCancelPlans = () => {
    Alert.alert(
      i18n.t('followUpProposals.cancelPlansTitle'),
      i18n.t('followUpProposals.cancelPlansMessage', { name: buddyName }),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('followUpProposals.cancelReasonSchedule'),
          onPress: () =>
            cancelWithReason(i18n.t('followUpProposals.cancelReasonSchedule')),
        },
        {
          text: i18n.t('followUpProposals.cancelReasonLate'),
          onPress: () =>
            cancelWithReason(i18n.t('followUpProposals.cancelReasonLate')),
        },
        {
          text: i18n.t('followUpProposals.cancelPlansConfirm'),
          style: 'destructive',
          onPress: () => cancelWithReason(),
        },
      ]
    )
  }

  return (
    <DetailsLayout sheet title={i18n.t('buddies_followUp')}>
      <FollowUpInvitationCard share={share} buddyName={buddyName} now={now} />
      <InvitationAnswerSection
        from={from}
        share={share}
        status={share.status === 'cancelled' ? 'pending' : share.status}
        answering={{
          busy,
          answer: (target, reply) =>
            void answer(
              incomingShareKey(target.from, target.shareId),
              'followUp',
              reply
            ),
        }}
      />
      {showProposals ? (
        <BuddiesSection>
          <InputRowButton
            testID='follow-up-propose-changes'
            leftIcon={CalendarClockIcon}
            label={i18n.t('followUpProposals.proposeChanges')}
            lastInSection={share.status !== 'going'}
            onPress={() =>
              navigation.navigate('ProposeFollowUpChanges', {
                from,
                shareId,
              })
            }
          >
            <LucideIcon
              icon={ChevronForwardIcon}
              size={14}
              color={theme.colors.textAlt}
            />
          </InputRowButton>
          {share.status === 'going' ? (
            <InputRowButton
              testID='follow-up-cancel-plans'
              leftIcon={XIcon}
              leftIconColor={theme.colors.error}
              label={i18n.t('followUpProposals.cancelPlans')}
              lastInSection
              onPress={handleCancelPlans}
            />
          ) : null}
        </BuddiesSection>
      ) : null}
    </DetailsLayout>
  )
}
