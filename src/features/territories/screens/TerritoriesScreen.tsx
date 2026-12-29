import { ScrollView, View } from 'react-native'
import { useContext, useEffect } from 'react'
import {
  type RouteProp,
  useNavigation,
  useRoute,
} from '@react-navigation/native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs'
import {
  Plus as PlusIcon,
  Signpost as SignpostIcon,
  SlidersHorizontal as SlidersHorizontalIcon,
} from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Empty from '@/components/ui/Empty'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import PointerTooltip from '@/components/ui/PointerTooltip'
import SortSummary from '@/components/sortFilter/SortSummary'
import Section from '@/components/ui/inputs/Section'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Header from '@/components/ui/layout/Header'
import PageColumn from '@/components/ui/layout/PageColumn'
import { CHIP_ROW_INSET } from '@/components/ui/SortableChipRow'
import useTheme from '@/contexts/theme'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import useHideBarsOnScroll from '@/hooks/useHideBarsOnScroll'
import i18n from '@/lib/locales'
import TerritoriesFilterChips from '@/features/territories/components/TerritoriesFilterChips'
import useTerritoriesQuery from '@/features/territories/hooks/useTerritoriesQuery'
import TerritoriesTabHeader from '@/features/territories/components/TerritoriesTabHeader'
import TerritoryInsightsCard from '@/features/territories/components/insights/TerritoryInsightsCard'
import TerritoryReceivedSection from '@/features/territories/components/sharing/TerritoryReceivedSection'
import TerritoryReturnedGroup from '@/features/territories/components/TerritoryReturnedGroup'
import TerritoryListRow from '@/features/territories/components/TerritoryListRow'
import {
  DEFAULT_TERRITORIES_QUERY,
  matchesTerritoryFilters,
  sortTerritories,
} from '@/features/territories/lib/listView'
import { handedStreetId } from '@/features/territories/lib/sharing'
import TerritorySectionTitle from '@/features/territories/components/TerritorySectionTitle'
import useDoorRecordPrivacy from '@/features/territories/hooks/useDoorRecordPrivacy'
import { useTerritories } from '@/features/territories/stores/territories'
import type { Territory } from '@/features/territories/types/territory'
import type { HomeTabStackParamList } from '@/types/homeStack'
import type { RootStackNavigation } from '@/types/rootStack'

export default function TerritoriesScreen({
  asTab = false,
}: {
  asTab?: boolean
} = {}) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { hasBottomBar, isWide } = useAdaptiveLayout()
  const Column = isWide ? PageColumn : ContentColumn
  const tabBarHeight = useContext(BottomTabBarHeightContext) ?? 0
  const bars = useHideBarsOnScroll({ enabled: asTab })
  const navigation = useNavigation<RootStackNavigation>()
  const territories = useTerritories((state) => state.territories)
  useDoorRecordPrivacy()

  const { sort, direction, filters, isSortDefault, clearFilters } =
    useTerritoriesQuery()
  const order = { sort, direction }

  const now = Date.now()
  const shown = territories.filter((territory) =>
    matchesTerritoryFilters(territory, filters, now)
  )
  const checkedOut = (list: Territory[]) =>
    list.filter(
      (territory) => !territory.received && territory.finishedAt === undefined
    )
  const active = sortTerritories(
    checkedOut(shown),
    order,
    (territory) => territory.checkedOutAt
  )
  const finished = sortTerritories(
    shown.filter(
      (territory) => !territory.received && territory.finishedAt !== undefined
    ),
    sort === 'number' || sort === 'recent' ? order : DEFAULT_TERRITORIES_QUERY,
    (territory) => territory.finishedAt ?? 0
  )

  const resume =
    useRoute<RouteProp<HomeTabStackParamList, 'Territories'>>().params?.resume
  const working = checkedOut(territories)
  const only = working.length === 1 ? working[0]?.id : undefined
  useEffect(() => {
    if (!resume) return
    navigation.setParams({ resume: false })
    if (only) navigation.navigate('TerritoryDetails', { territoryId: only })
  }, [resume, only, navigation])

  const add = () => navigation.navigate('TerritoryForm')

  const rows = (list: Territory[]) =>
    list.map((territory, index) => (
      <TerritoryListRow
        key={territory.id}
        territory={territory}
        onPress={() =>
          navigation.navigate('TerritoryDetails', { territoryId: territory.id })
        }
        lastInSection={index === list.length - 1}
      />
    ))

  const addLabel = i18n.t('territories.add')

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      {asTab ? (
        <TerritoriesTabHeader hidden={bars.hidden} onAdd={add} />
      ) : (
        <Header
          buttonType='back'
          title={i18n.t('territories.title')}
          rightElement={
            <View style={{ position: 'absolute', right: 0 }}>
              <PointerTooltip label={addLabel} effect='none'>
                <IconButton
                  icon={PlusIcon}
                  size='lg'
                  accessibilityLabel={addLabel}
                  testID='territories-add'
                  frame
                  style={{
                    backgroundColor: theme.colors.card,
                    justifyContent: 'center',
                    alignItems: 'center',
                    width: 44,
                    height: 44,
                    borderRadius: 22,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                  }}
                  color={theme.colors.text}
                  onPress={add}
                />
              </PointerTooltip>
            </View>
          }
        />
      )}
      <ScrollView {...(asTab ? bars.scrollProps : undefined)}>
        <Column
          style={{
            paddingVertical: inputLayout.horizontalPadding,
            paddingHorizontal: isWide ? 0 : inputLayout.horizontalPadding,
            paddingBottom:
              (asTab && hasBottomBar ? tabBarHeight : insets.bottom) + 40,
            gap: 24,
          }}
        >
          {territories.length === 0 && (
            <Empty
              style={{ marginTop: 40 }}
              icon={
                <LucideIcon
                  icon={SignpostIcon}
                  size={28}
                  color={theme.colors.textAlt}
                />
              }
              title={i18n.t('territories.emptyTitle')}
              description={i18n.t('territories.emptyDescription')}
              action={
                <ActionButton onPress={add} submitShortcut={false}>
                  {i18n.t('territories.add')}
                </ActionButton>
              }
            />
          )}
          {territories.length > 0 && <TerritoryInsightsCard />}
          {territories.length > 0 && (
            <View
              style={{
                marginHorizontal: isWide
                  ? -CHIP_ROW_INSET
                  : -inputLayout.horizontalPadding,
                gap: 10,
              }}
            >
              <TerritoriesFilterChips territories={territories} />
              {!isSortDefault && (
                <SortSummary
                  label={i18n.t(`territories.view.sort.${sort}`)}
                  direction={direction}
                  style={{ paddingHorizontal: 12 }}
                />
              )}
            </View>
          )}
          {territories.length > 0 && shown.length === 0 && (
            <Empty
              style={{ marginTop: 40 }}
              testID='territories-none-match'
              icon={
                <LucideIcon
                  icon={SlidersHorizontalIcon}
                  size={28}
                  color={theme.colors.textAlt}
                />
              }
              title={i18n.t('territories.view.noMatchTitle')}
              description={i18n.t('territories.view.noMatchDescription')}
              action={
                <ActionButton onPress={clearFilters} submitShortcut={false}>
                  {i18n.t('territories.view.clearFilters')}
                </ActionButton>
              }
            />
          )}
          {active.length > 0 && (
            <View style={{ gap: 8 }}>
              <TerritorySectionTitle>
                {i18n.t('territories.checkedOut')}
              </TerritorySectionTitle>
              <Section>{rows(active)}</Section>
            </View>
          )}
          {(['handoff', 'shared'] as const).map((kind) => (
            <TerritoryReceivedSection
              key={kind}
              kind={kind}
              territories={shown}
              sort={order}
              onOpen={(territory) => {
                const streetId = handedStreetId(territory)
                if (streetId)
                  return navigation.navigate('TerritoryStreet', {
                    territoryId: territory.id,
                    streetId,
                  })
                navigation.navigate('TerritoryDetails', {
                  territoryId: territory.id,
                })
              }}
            />
          ))}
          {finished.length > 0 && (
            <TerritoryReturnedGroup count={finished.length}>
              <Section>{rows(finished)}</Section>
            </TerritoryReturnedGroup>
          )}
        </Column>
      </ScrollView>
    </View>
  )
}
