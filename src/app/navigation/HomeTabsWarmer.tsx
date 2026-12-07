import type {
  NavigationAction,
  TabNavigationState,
} from '@react-navigation/native'
import type { HomeTabStackParamList } from '@/types/homeStack'

export type HomeTabsWarmerProps = {
  state: TabNavigationState<HomeTabStackParamList>
  navigation: { dispatch: (action: NavigationAction) => void }
  hasSidebar: boolean
}

export default function HomeTabsWarmer(_props: HomeTabsWarmerProps) {
  return null
}
