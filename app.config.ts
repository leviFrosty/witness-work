import enUS from './src/locales/en-US.json'
import otaEnvironments from './config/ota-environments.json'
import nativeLanguages from './scripts/native-languages.json'
import { execSync } from 'child_process'
import { readdirSync } from 'fs'
import path from 'path'
import { ExpoConfig, ConfigContext } from 'expo/config'
import appLinks from './src/constants/appLinks.json'

type AppVariant = 'development' | 'beta' | 'production'
const APP_VARIANT: AppVariant =
  process.env.APP_VARIANT === 'development' ||
  process.env.APP_VARIANT === 'beta'
    ? process.env.APP_VARIANT
    : 'production'
const IS_DEV = APP_VARIANT === 'development'
const IS_BETA = APP_VARIANT === 'beta'

process.env.EXPO_PUBLIC_COMMIT_HASH = execSync('git rev-parse --short HEAD')
  .toString()
  .trim()

process.env.EXPO_PUBLIC_APP_VARIANT = APP_VARIANT

const PERF_PROBE = IS_DEV && process.env.EXPO_PUBLIC_PERF_PROBE === '1'

const WEB_BUILD = process.env.WW_WEB_BUILD === '1'

const BUNDLE_ID = {
  development: 'com.leviwilkerson.jwtimedev',
  beta: 'com.leviwilkerson.jwtimebeta',
  production: 'com.leviwilkerson.jwtime',
}[APP_VARIANT]

const APP_LINK_FULL_PATHS = Object.values(appLinks.paths)
const APP_LINK_LEGACY_HOST_DATA = [
  { path: appLinks.legacyPaths.contact },
  { pathPrefix: appLinks.legacyContactPathPrefix },
  { path: appLinks.legacyPaths.buddyInvite },
  { path: appLinks.legacyPaths.handoff },
  ...APP_LINK_FULL_PATHS.map((path) => ({ path })),
]
const DEVELOPER_MODE = IS_DEV ? '?mode=developer' : ''
const APP_LINK_DOMAINS = [
  `applinks:${appLinks.legacyHost}`,
  `applinks:${appLinks.host}`,
  ...(IS_DEV || IS_BETA
    ? [`applinks:${appLinks.betaHost}${DEVELOPER_MODE}`]
    : []),
]
const PASSKEY_DOMAIN =
  IS_DEV || IS_BETA
    ? `webcredentials:beta.app.witnesswork.app${DEVELOPER_MODE}`
    : 'webcredentials:app.witnesswork.app'

const ANDROID_APP_LINK_APEX_HOSTS = IS_DEV
  ? [appLinks.host, appLinks.betaHost]
  : [appLinks.host]
const APP_LINK_INTENT_FILTERS = [
  { host: appLinks.legacyHost, data: APP_LINK_LEGACY_HOST_DATA },
  ...ANDROID_APP_LINK_APEX_HOSTS.map((host) => ({
    host,
    data: APP_LINK_FULL_PATHS.map((path) => ({ path })),
  })),
].map(({ host, data }) => ({
  action: 'VIEW',
  autoVerify: true,
  category: ['BROWSABLE', 'DEFAULT'],
  data: data.map((match) => ({ scheme: 'https', host, ...match })),
}))

const APP_NAME = {
  development: 'WitnessWork Dev',
  beta: 'WitnessWork Beta',
  production: 'WitnessWork',
}[APP_VARIANT]

const CAMERA_PERMISSION = enUS.cameraPermissionPurpose

const MICROPHONE_PERMISSION = enUS.microphonePermissionPurpose

const ANDROID_EXTRA_PROGUARD_RULES = [
  '-keep class * extends androidx.room.RoomDatabase { <init>(); }',
  '-keep class * extends androidx.work.InputMerger { <init>(); }',
].join('\n')

const ALTERNATE_APP_ICONS = readdirSync(
  path.join(__dirname, 'src', 'assets', 'icons')
)
  .filter((file) => file.endsWith('.png'))
  .sort()
  .map((file) => ({
    name: file.slice(0, -'.png'.length),
    ios: `./src/assets/icons/${file}`,
  }))

const APP_LANGUAGES = readdirSync(path.join(__dirname, 'src', 'locales'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => {
    const name = file.slice(0, -'.json'.length) as keyof typeof nativeLanguages
    const language = nativeLanguages[name]
    if (typeof language !== 'object') {
      throw new Error(`Add ${name} to scripts/native-languages.json`)
    }
    return language.apple
  })
  .sort((a, b) => Number(b === 'en') - Number(a === 'en') || a.localeCompare(b))

export default ({ config }: ConfigContext): ExpoConfig => {
  if (
    !IS_DEV &&
    !WEB_BUILD &&
    !process.env.EXPO_PUBLIC_HOT_UPDATER_API_KEY?.trim()
  )
    throw new Error(
      'EXPO_PUBLIC_HOT_UPDATER_API_KEY is required for this build'
    )

  const expoConfig: ExpoConfig = {
    ...config,
    name: APP_NAME,
    developmentClient: {},
    slug: 'jw-time',
    version: '1.52.2',
    owner: 'levi_frosty',
    scheme: 'witnesswork',
    orientation: 'portrait',
    icon: IS_BETA ? './src/assets/icon-beta.png' : './src/assets/icon.png',
    userInterfaceStyle: 'automatic',
    assetBundlePatterns: ['**/*'],

    ...(WEB_BUILD && {
      web: {
        bundler: 'metro',
        output: 'single',
        favicon: './src/assets/icon.png',
        name: APP_NAME,
        shortName: 'WitnessWork',
        themeColor: '#4BD27C',
      },
    }),
    android: {
      blockedPermissions: [
        'android.permission.READ_CONTACTS',
        'android.permission.WRITE_CONTACTS',
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_MEDIA_VIDEO',
        'android.permission.READ_MEDIA_AUDIO',
        'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
      ],
      package: IS_DEV
        ? 'com.leviwilkerson.jwtimedev'
        : 'com.leviwilkerson.jwtime',

      googleServicesFile: './google-services.json',
      adaptiveIcon: {
        foregroundImage: './src/assets/adaptive-icon.png',
        monochromeImage: './src/assets/adaptive-icon-monochrome.png',

        backgroundColor: '#F8F9FA',
      },

      intentFilters: [
        ...APP_LINK_INTENT_FILTERS,
        {
          action: 'VIEW',
          category: ['BROWSABLE', 'DEFAULT'],
          data: [
            { scheme: 'content', mimeType: 'application/witnesswork+json' },
            { scheme: 'file', mimeType: 'application/witnesswork+json' },
          ],
        },
      ],
    },
    ios: {
      supportsTablet: true,
      bundleIdentifier: BUNDLE_ID,
      appleTeamId: 'Y3KE7B7AHJ',
      infoPlist: {
        CADisableMinimumFrameDurationOnPhone: true,
        RCTAsyncStorageExcludeFromBackup: false,
        ITSAppUsesNonExemptEncryption: false,
        NSSupportsLiveActivities: true,
        NSCalendarsUsageDescription: enUS.calendarPermissionUsage,
        NSCalendarsFullAccessUsageDescription: enUS.calendarPermissionUsage,
        NSMicrophoneUsageDescription: MICROPHONE_PERMISSION,

        NSSpeechRecognitionUsageDescription:
          enUS.speechRecognitionPermissionPurpose,
        LSSupportsOpeningDocumentsInPlace: true,

        PHPhotoLibraryPreventAutomaticLimitedAccessAlert: true,

        BGTaskSchedulerPermittedIdentifiers: [
          'com.leviwilkerson.jwtime.widget.refresh',
        ],

        UTExportedTypeDeclarations: [
          {
            UTTypeIdentifier: 'com.leviwilkerson.witnesswork.contact',
            UTTypeDescription: 'WitnessWork Contact',
            UTTypeConformsTo: ['public.json'],
            UTTypeTagSpecification: {
              'public.filename-extension': ['witnesswork'],
              'public.mime-type': ['application/witnesswork+json'],
            },
          },
        ],
        CFBundleDocumentTypes: [
          {
            CFBundleTypeName: 'WitnessWork Contact',
            CFBundleTypeRole: 'Editor',
            LSHandlerRank: 'Owner',
            LSItemContentTypes: ['com.leviwilkerson.witnesswork.contact'],
          },
        ],
      },

      associatedDomains: [...APP_LINK_DOMAINS, PASSKEY_DOMAIN],
      entitlements: {
        'com.apple.security.application-groups': [`group.${BUNDLE_ID}`],

        'com.apple.developer.devicecheck.appattest-environment': IS_DEV
          ? 'development'
          : 'production',

        'keychain-access-groups': [
          `$(AppIdentifierPrefix)${BUNDLE_ID}`,
          `$(AppIdentifierPrefix)${BUNDLE_ID}.buddies-alerts`,
        ],
      },
      appStoreUrl: 'https://apps.apple.com/us/app/jw-time/id6469723047',
    },
    extra: {
      appVariant: APP_VARIANT,
      commitHash: execSync('git rev-parse --short HEAD').toString().trim(),
      posthogProjectToken: process.env.POSTHOG_PROJECT_TOKEN,
      posthogHost: process.env.POSTHOG_HOST,
      hotUpdater: {
        baseURL: otaEnvironments[APP_VARIANT].baseURL,
        apiKey: process.env.EXPO_PUBLIC_HOT_UPDATER_API_KEY,
      },
      eas: {
        projectId: 'a67257dc-2fb8-4942-97f2-e9364b80d318',
      },
    },
    plugins: [
      [
        'expo-build-properties',
        {
          android: {
            extraProguardRules: ANDROID_EXTRA_PROGUARD_RULES,
            ...(PERF_PROBE && { usesCleartextTraffic: true }),
          },
        },
      ],
      './plugins/with-android-build-memory',
      './plugins/with-force-load-local-modules',
      './plugins/with-ios-size-optimizations',
      [
        './plugins/with-icloud-container',
        {
          containerIdentifier: `iCloud.${BUNDLE_ID}`,
          containerDisplayName: 'WitnessWork',
        },
      ],
      '@bacons/apple-targets',

      './plugins/with-wear-os',
      ['./plugins/with-android-locale-config', { locales: APP_LANGUAGES }],
      './plugins/with-android-text-input-direction',
      './plugins/with-android-fcm-on-demand',
      './plugins/with-passkey-domains',
      './plugins/with-posthog-symbols-last',
      [
        'react-native-maps',
        {
          androidGoogleMapsApiKey:
            process.env.GOOGLE_MAPS_ANDROID_API_KEY ||
            'YOUR_GOOGLE_MAPS_ANDROID_API_KEY',
        },
      ],
      ['expo-alternate-app-icons', ALTERNATE_APP_ICONS],
      'expo-asset',
      'expo-background-task',

      [
        'expo-notifications',
        {
          enableBackgroundRemoteNotifications: true,
          icon: './src/assets/notification-icon.png',
          color: '#08cc50',
        },
      ],
      'expo-sqlite',
      'expo-font',
      ['expo-image', { disableLibdav1d: true }],
      [
        'expo-audio',
        {
          enableBackgroundPlayback: false,

          microphonePermission: MICROPHONE_PERMISSION,
        },
      ],

      ['expo-localization', { supportedLocales: { ios: APP_LANGUAGES } }],
      [
        'expo-local-authentication',
        { faceIDPermission: enUS.faceIdPermissionPurpose },
      ],

      [
        'expo-splash-screen',
        {
          image: './src/assets/splash.png',
          resizeMode: 'contain',

          backgroundColor: '#4BD27C',
          android: {
            drawable: { icon: './src/assets/splash-android.xml' },
          },

          ios: {
            enableFullScreenImage_legacy: true,
          },
        },
      ],
      'expo-status-bar',
      'expo-sharing',
      [
        '@hot-updater/expo',
        {
          channel: otaEnvironments[APP_VARIANT].channel,
          publicKeyPath: `./config/ota-keys/${otaEnvironments[APP_VARIANT].channel}.pub`,
        },
      ],
      [
        'expo-location',
        {
          locationWhenInUsePermission: enUS.locationPermissionPurpose,
        },
      ],
      [
        'expo-document-picker',
        {
          iCloudContainerEnvironment: IS_DEV ? 'Development' : 'Production',
        },
      ],
      [
        'expo-image-picker',
        {
          photosPermission: enUS.photoLibraryPurpose,

          cameraPermission: CAMERA_PERMISSION,

          microphonePermission: MICROPHONE_PERMISSION,
        },
      ],
      [
        'expo-camera',
        {
          cameraPermission: CAMERA_PERMISSION,
          microphonePermission: MICROPHONE_PERMISSION,
          recordAudioAndroid: false,
        },
      ],
    ],
    experiments: {
      reactCompiler: true,

      ...(WEB_BUILD && { chunking: { mode: 'granular' as const } }),
    },
  }

  if (!IS_DEV && process.env.POSTHOG_DISABLE_UPLOAD !== 'true') {
    expoConfig.plugins?.unshift([
      'posthog-react-native/expo',
      {
        dotenvFile: '.env.production',
        uploadNativeSymbols: { includeSource: true },
      },
    ])
  }

  return expoConfig
}
