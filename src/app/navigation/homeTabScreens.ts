import type { ComponentType } from 'react'
import { canvasKitScreen } from '@/lib/canvasKit/canvasKitScreen'
import type { HomeTabStackParamList } from '@/types/homeStack'

export type HomeTabName = keyof HomeTabStackParamList
export type LazyHomeTabName = Exclude<HomeTabName, 'Home'>

export const homeTabScreens: Record<
  LazyHomeTabName,
  { getComponent: () => ComponentType }
> = {
  Schedule: {
    getComponent: () =>
      require('@/features/plans/screens/ScheduleScreen').default,
  },
  Contacts: {
    getComponent: () => require('@/app/contacts/ContactsTabScreen').default,
  },
  Map: {
    getComponent: () => require('@/app/contacts/MapTabScreen').default,
  },
  Progress: {
    getComponent: () =>
      require('@/features/progress/screens/ProgressScreen').default,
  },
  Territories: {
    getComponent: () =>
      require('@/features/territories/screens/TerritoriesScreen').default,
  },
  Buddies: {
    getComponent: () => require('@/app/buddies/BuddiesTabScreen').default,
  },
  Settings: {
    getComponent: () => require('@/app/navigation/SettingsSplitScreen').default,
  },
  Tools: {
    getComponent: canvasKitScreen(
      () => require('@/app/navigation/ToolsScreen').default
    ),
  },
}

export const isLazyHomeTabName = (name: string): name is LazyHomeTabName =>
  Object.prototype.hasOwnProperty.call(homeTabScreens, name)
