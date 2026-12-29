import { View } from 'react-native'
import { useNavigation } from '@react-navigation/native'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { RootStackNavigation } from '@/types/rootStack'
import BuddiesSection from '@/features/buddies/components/BuddiesSection'
import PlanChangeSummary from '@/features/buddies/components/PlanChangeSummary'
import SharedEventSummary from '@/features/buddies/components/SharedEventSummary'
import ShareAnswerButtons from '@/features/buddies/components/ShareAnswerButtons'
import useAnswerShare from '@/features/buddies/hooks/useAnswerShare'
import { shareRefFromKey } from '@/features/buddies/lib/state'
import type { TogetherItem } from '@/features/buddies/lib/together'

export default function BuddyNeedsAnswerSection({
  items,
}: {
  items: TogetherItem[]
}) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const { busy, answer, conflictSheet } = useAnswerShare('buddy_detail')
  if (items.length === 0) return null

  return (
    <BuddiesSection
      overlay={conflictSheet}
      title={i18n.t('buddies_needsAnswer')}
    >
      {items.map((item, index) =>
        item.direction === 'incoming' ? (
          <View
            key={item.key}
            style={{
              gap: 12,
              paddingVertical: 12,
              paddingHorizontal: 15,
              borderBottomWidth: index === items.length - 1 ? 0 : 1,
              borderColor: theme.colors.border,
            }}
          >
            <SharedEventSummary
              details={item.details}
              isFollowUp={item.type === 'followUp'}
              onOpen={() => {
                const share = shareRefFromKey(item.shareKey)
                if (item.type === 'followUp')
                  navigation.navigate('Follow-Up Invitation', share)
                else navigation.navigate('Plan Details', { share })
              }}
            />
            <PlanChangeSummary
              change={item.planChange}
              details={item.details}
            />
            <ShareAnswerButtons
              disabled={busy}
              onAnswer={(reply) => answer(item.shareKey, reply)}
              plan={item.type === 'plan'}
            />
          </View>
        ) : null
      )}
    </BuddiesSection>
  )
}
