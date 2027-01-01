import { Platform } from 'react-native'
import { androidUpdateSource } from '@/lib/appUpdate/androidSource'

export type PlatformCapability =
  | 'homeScreenWidgets'
  | 'liveActivities'
  | 'siriShortcuts'
  | 'watchApps'
  | 'alternateAppIcons'
  | 'iCloudSync'
  | 'googleDriveSync'
  | 'calendarBridge'
  | 'deviceNotifications'
  | 'storeReview'
  | 'storeListings'
  | 'haptics'
  | 'appLock'
  | 'photoLibrarySave'
  | 'otaUpdates'
  | 'syncedAvatarPhotos'
  | 'syncedNotePhotos'
  | 'scribeVoice'
  | 'scribePhotos'
  | 'sharedCars'
  | 'territorySharing'
  | 'contactSharing'
  | 'phoneContacts'
  | 'camera'
  | 'reverseGeocoding'
  | 'appSettings'
  | 'inlineNoteEditor'
  | 'linkPreviews'

type OS = typeof Platform.OS

const capabilities: Record<PlatformCapability, readonly OS[]> = {
  homeScreenWidgets: ['ios'],
  liveActivities: ['ios'],
  siriShortcuts: ['ios'],
  watchApps: ['ios', 'android'],
  alternateAppIcons: ['ios'],
  iCloudSync: ['ios'],
  googleDriveSync: ['android'],
  calendarBridge: ['ios', 'android'],
  deviceNotifications: ['ios', 'android'],
  storeReview: ['ios', 'android'],
  storeListings: ['ios', 'android'],
  haptics: ['ios', 'android'],
  appLock: ['ios', 'android', 'web'],
  photoLibrarySave: ['ios', 'android'],
  otaUpdates: ['ios', 'android'],
  syncedAvatarPhotos: ['ios', 'android', 'web'],
  syncedNotePhotos: ['ios', 'android', 'web'],
  scribeVoice: ['ios', 'android'],
  scribePhotos: ['ios', 'android'],
  sharedCars: ['ios', 'android'],
  territorySharing: ['ios', 'android'],
  contactSharing: ['ios', 'android', 'web'],
  phoneContacts: ['ios', 'android'],
  camera: ['ios', 'android'],
  reverseGeocoding: ['ios', 'android'],
  appSettings: ['ios', 'android'],
  inlineNoteEditor: ['web'],
  linkPreviews: ['ios', 'android'],
}

export function hasCapability(capability: PlatformCapability): boolean {
  if (capability === 'storeReview' && Platform.OS === 'android')
    return androidUpdateSource() === 'play'
  return capabilities[capability].includes(Platform.OS)
}
