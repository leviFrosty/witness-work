import { useCallback, useLayoutEffect, useState } from 'react'
import { RefreshControl, ScrollView, View } from 'react-native'
import { useFocusEffect, useNavigation } from '@react-navigation/native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { CalendarSearch, Ellipsis as EllipsisIcon } from 'lucide-react-native'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import Section from '@/components/ui/inputs/Section'
import { useLab } from '@/lib/labs'
import LucideIcon from '@/components/ui/LucideIcon'
import PullDownMenu from '@/components/ui/PullDownMenu'
import Header from '@/components/ui/layout/Header'
import RootHeader from '@/components/RootHeader'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { logger } from '@/lib/logger'
import { RootStackNavigation } from '@/types/rootStack'
import AddBuddySheet, {
  type AddBuddyMenu,
} from '@/features/buddies/components/AddBuddySheet'
import BuddiesList from '@/features/buddies/components/BuddiesList'
import BuddiesNotificationsCard from '@/features/buddies/components/BuddiesNotificationsCard'
import BuddiesOnTheirWay from '@/features/buddies/components/BuddiesOnTheirWay'
import BuddiesPausedNotice from '@/features/buddies/components/BuddiesPausedNotice'
import BuddiesSyncNotice from '@/features/buddies/components/BuddiesSyncNotice'
import useBuddiesSyncStatus from '@/features/buddies/hooks/useBuddiesSyncStatus'
import useInviteAction from '@/features/buddies/hooks/useInviteAction'
import useLiveBuddiesSync from '@/features/buddies/hooks/useLiveBuddiesSync'
import { buddiesEngine } from '@/features/buddies/lib/buddiesService'
import { alertBuddiesError } from '@/features/buddies/lib/buddiesErrorAlert'
import { refreshBuddyAvatarThumbnail } from '@/features/buddies/lib/buddyProfile'
import { syncReadInbox } from '@/features/buddies/lib/syncStatus'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { useFoldColumn } from '@/components/ui/layout/FoldPane'
import PageColumn, {
  usePageColumnFrame,
} from '@/components/ui/layout/PageColumn'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'

function BuddiesMenu() {
  const navigation = useNavigation<RootStackNavigation>()
  const theme = useTheme()
  return (
    <PullDownMenu
      accessibilityLabel={i18n.t('moreActions')}
      actions={[
        [
          {
            id: 'settings',
            title: i18n.t('buddies_settingsTitle'),
            systemImage: 'gearshape',
            onPress: () => navigation.navigate('Buddies Settings'),
          },
          {
            id: 'feedback',
            title: i18n.t('buddies_sendFeedback'),
            systemImage: 'bubble.left.and.bubble.right',
            onPress: () =>
              navigation.navigate('Buddies Feedback', { source: 'menu' }),
          },
        ],
      ]}
    >
      <View
        style={{
          width: 44,
          height: 44,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      >
        <LucideIcon icon={EllipsisIcon} size={24} color={theme.colors.text} />
      </View>
    </PullDownMenu>
  )
}

export default function BuddiesScreen({
  asTab = false,
  onTheirWay = 'no',
}: {
  asTab?: boolean

  onTheirWay?: 'checking' | 'onTheirWay' | 'no'
}) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const navigation = useNavigation<RootStackNavigation>()
  const findTimeTogether = useLab('buddyPlanning')
  const hasActiveBuddies = useBuddies((state) =>
    state.buddies.some((buddy) => buddy.status === 'active')
  )
  const hasInbox = useBuddies((state) => state.registeredInboxId !== null)
  const [menu, setMenu] = useState<AddBuddyMenu | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const syncStatus = useBuddiesSyncStatus()
  const { invite, inviting } = useInviteAction()
  const foldColumn = useFoldColumn(720)
  const { isWide } = useAdaptiveLayout()
  const pageFrame = usePageColumnFrame()
  const wideTab = asTab && isWide

  useLiveBuddiesSync()

  const refresh = async () => {
    setRefreshing(true)
    const startedAt = Date.now()
    try {
      await buddiesEngine.sync()
    } catch (error) {
      if (!syncReadInbox(useBuddies.getState().lastSyncAt, startedAt))
        alertBuddiesError(i18n.t('buddies_errorRefreshTitle'), error)
    } finally {
      setRefreshing(false)
    }
  }

  useLayoutEffect(() => {
    if (asTab) return
    navigation.setOptions({
      header: () => (
        <Header
          buttonType='back'
          title={i18n.t('buddies_title')}
          rightElement={
            <View style={{ position: 'absolute', right: 0 }}>
              <BuddiesMenu />
            </View>
          }
        />
      ),
    })
  }, [asTab, navigation])

  const rootHeader = asTab ? (
    <RootHeader
      title={i18n.t('buddies_title')}
      contentStyle={wideTab ? pageFrame : undefined}
      actions={<BuddiesMenu />}
    />
  ) : null

  useFocusEffect(
    useCallback(() => {
      void refreshBuddyAvatarThumbnail().catch((error) =>
        logger.warn('[buddies] avatar thumbnail', error)
      )
    }, [])
  )

  if (onTheirWay !== 'no')
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
        {rootHeader}
        <BuddiesOnTheirWay checking={onTheirWay === 'checking'} />
      </View>
    )

  const content = (
    <>
      <BuddiesSyncNotice
        notice={syncStatus.notice}
        syncing={syncStatus.syncing}
        onRetry={syncStatus.retry}
      />
      <BuddiesPausedNotice />
      {findTimeTogether && hasActiveBuddies && (
        <Section>
          <InputRowButton
            leftIcon={CalendarSearch}
            label={i18n.t('buddies_findTimeTogether')}
            onPress={() => navigation.navigate('Find Time Together')}
            testID='buddies-find-time'
            lastInSection
          >
            <IconButton icon={ChevronForwardIcon} />
          </InputRowButton>
        </Section>
      )}
      <BuddiesList
        onAdd={setMenu}
        inviting={inviting}
        loading={syncStatus.firstLoad}
      />
      {hasInbox && <BuddiesNotificationsCard />}
    </>
  )

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      {rootHeader}
      <AddBuddySheet
        menu={menu}
        onClose={() => setMenu(null)}
        onShare={invite}
      />
      <ScrollView
        keyboardShouldPersistTaps='handled'
        keyboardDismissMode='on-drag'
        style={{ flex: 1 }}
        contentContainerStyle={
          wideTab
            ? { paddingTop: 8, paddingBottom: insets.bottom + 40 }
            : [
                {
                  gap: 24,
                  paddingTop: 8,
                  paddingHorizontal: 15,
                  paddingBottom: insets.bottom + 40,
                  width: '100%',
                  maxWidth: 720,
                  alignSelf: 'center',
                },
                foldColumn,
              ]
        }
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={theme.colors.accent}
          />
        }
      >
        {wideTab ? (
          <PageColumn style={{ gap: 24 }}>{content}</PageColumn>
        ) : (
          content
        )}
      </ScrollView>
    </View>
  )
}
