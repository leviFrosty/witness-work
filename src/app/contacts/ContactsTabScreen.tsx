import { useEffect } from 'react'
import type {
  BottomTabNavigationProp,
  BottomTabScreenProps,
} from '@react-navigation/bottom-tabs'
import {
  type RouteProp,
  useNavigation,
  useRoute,
} from '@react-navigation/native'
import ContactRow from '@/features/contacts/components/ContactRow'
import ContactsScreen from '@/features/contacts/screens/ContactsScreen'
import MapScreen from '@/features/map/screens/MapScreen'
import type {
  MapContactDetailRenderer,
  MapContactRowRenderer,
} from '@/features/map/components/MapContactInspector'
import type { MapRouteActions } from '@/features/map/types/map'
import useDayRouteStopCount from '@/features/route-planning/hooks/useDayRouteStopCount'
import useOpenRouteBuilder from '@/hooks/useOpenRouteBuilder'
import useToday from '@/hooks/useToday'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import MapContactDetailPane from './MapContactDetailPane'
import type { Contact } from '@/types/contact'

import { usePreferences } from '@/stores/preferences'
import { HomeTabStackParamList } from '@/types/homeStack'

type Props = BottomTabScreenProps<HomeTabStackParamList, 'Contacts'>

const renderMapContactRow: MapContactRowRenderer = (props) => (
  <ContactRow {...props} showsDisclosure={false} showOpenInMenu />
)

const renderMapContactDetail: MapContactDetailRenderer = (props) => (
  <MapContactDetailPane {...props} />
)

function useMapRouteActions(): MapRouteActions {
  const openRoute = useOpenRouteBuilder('contacts_map')

  const today = useToday()
  const { count } = useDayRouteStopCount(today)
  return {
    todayStopCount: count,
    openTodayRoute: () => openRoute(),
  }
}

export function ContactsMap(props: {
  contacts: Contact[]
  topInset: number
  onExplore: () => void
  onExploreEnd: () => void
}) {
  const routeActions = useMapRouteActions()
  const { params } =
    useRoute<RouteProp<HomeTabStackParamList, 'Contacts' | 'Map'>>()
  const navigation =
    useNavigation<
      BottomTabNavigationProp<HomeTabStackParamList, 'Contacts' | 'Map'>
    >()
  return (
    <MapScreen
      {...props}
      previewContactId={params?.previewContactId}
      onPreviewHandled={() =>
        navigation.setParams({ previewContactId: undefined })
      }
      renderContactRow={renderMapContactRow}
      renderContactDetail={renderMapContactDetail}
      routeActions={routeActions}
    />
  )
}

export default function ContactsTabScreen({ route, navigation }: Props) {
  const requestedView = route.params?.view
  const { hasSidebar } = useAdaptiveLayout()

  useEffect(() => {
    if (!requestedView) return
    navigation.setParams({ view: undefined })
    if (hasSidebar) {
      if (requestedView === 'map') navigation.navigate('Map')
      return
    }
    const { contactsView, set } = usePreferences.getState()
    if (requestedView !== contactsView) {
      set({ contactsView: requestedView })
    }
  }, [hasSidebar, navigation, requestedView])

  return (
    <ContactsScreen
      view={hasSidebar ? 'list' : undefined}
      focusSearch={route.params?.focusSearch}
      onSearchFocused={() => navigation.setParams({ focusSearch: undefined })}
      selectedContactId={route.params?.contactId}
      highlightedVisitId={route.params?.highlightedVisitId}
      onSelectContact={(contactId) =>
        navigation.setParams({ contactId, highlightedVisitId: undefined })
      }
      renderMap={(props) => <ContactsMap {...props} />}
    />
  )
}
