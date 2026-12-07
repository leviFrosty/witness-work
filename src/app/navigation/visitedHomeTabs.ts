import type { HomeTabName } from '@/app/navigation/homeTabScreens'

export function readVisitedHomeTabs(): HomeTabName[] {
  return []
}

export function recordVisitedHomeTab(_name: string): void {}

export function clearVisitedHomeTabs(): void {}
