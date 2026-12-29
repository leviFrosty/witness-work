import { useNavigation } from '@react-navigation/native'
import { Signpost as SignpostIcon } from 'lucide-react-native'
import HomeShortcutCard from '@/components/ui/HomeShortcutCard'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import i18n from '@/lib/locales'
import { isReceivedLive } from '@/features/territories/lib/sharing'
import { useTerritories } from '@/features/territories/stores/territories'
import type { RootStackNavigation } from '@/types/rootStack'

export default function TerritoriesShortcutCard() {
  const navigation = useNavigation<RootStackNavigation>()
  const { hasSidebar } = useAdaptiveLayout()
  const territories = useTerritories((state) => state.territories)

  const open = territories.filter(
    (territory) =>
      territory.finishedAt === undefined && isReceivedLive(territory)
  )
  const ownedCount = open.filter((territory) => !territory.received).length
  const receivedCount = open.length - ownedCount

  const subtitle =
    ownedCount > 0
      ? i18n.t('territories.shortcut_checkedOut', { count: ownedCount })
      : receivedCount > 0
        ? i18n.t('territories.shortcut_shared', { count: receivedCount })
        : i18n.t('territories.shortcut_empty')

  const openTerritories = () =>
    hasSidebar
      ? navigation.navigate('Root', { screen: 'Territories' } as never)
      : navigation.navigate('Territories')

  return (
    <HomeShortcutCard
      icon={SignpostIcon}
      title={i18n.t('territories.title')}
      subtitle={subtitle}
      testID='home-shortcut-territories'
      onPress={openTerritories}
    />
  )
}
