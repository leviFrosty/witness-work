import { Image, Platform, View } from 'react-native'
import { nativeApplicationVersion } from 'expo-application'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import useTheme from '@/contexts/theme'
import { analytics } from '@/lib/analytics'
import { useUpdateRequired } from '@/lib/appUpdate'
import i18n from '@/lib/locales'
import { openStoreListing } from '@/lib/storeListing'
import { useAppLockSession, useAppLockSettings } from '@/stores/appLock'
import { runAppUpdateAction } from '@/stores/appUpdate'
import { dismissRelease } from '@/lib/appUpdate/storeRelease'
import { applyPendingUpdate } from '../lib/updates'
import { useStoreUpdate, type UpdateResult } from '@/stores/storeUpdate'

const android = Platform.OS === 'android'
const icon = require('@/assets/icon.png')

function close() {
  useStoreUpdate.setState({ result: null })
}

function dismiss(version: string, source: 'home' | 'manual') {
  dismissRelease(version)
  analytics.capture(
    android ? 'android_update_dismissed' : 'ios_update_dismissed',
    { source }
  )
  useStoreUpdate.setState({ reminder: null, result: null })
}

async function openStore(source: 'home' | 'manual') {
  if (await openStoreListing()) {
    analytics.capture(android ? 'android_update_opened' : 'ios_update_opened', {
      source,
    })
    close()
  }
}

function LinkButton({
  label,
  onPress,
}: {
  label: string
  onPress: () => void
}) {
  const theme = useTheme()
  return (
    <Button
      accessibilityRole='button'
      onPress={onPress}
      style={{
        minHeight: android ? 48 : 44,
        justifyContent: 'center',
        flexShrink: 1,
      }}
    >
      <Text
        style={{
          color: theme.colors.accent,
          fontFamily: theme.fonts.semiBold,
          fontSize: theme.fontSize('md'),
          textAlign: 'center',
        }}
      >
        {label}
      </Text>
    </Button>
  )
}

export function StoreUpdateCard() {
  const theme = useTheme()
  const release = useStoreUpdate((state) => state.reminder)
  const required = useUpdateRequired((state) => state.required)
  if (!release || required) return null
  return (
    <View
      testID='store-update-card'
      style={{
        flexDirection: 'row',
        gap: 12,
        paddingHorizontal: 16,
        paddingTop: 16,
        paddingBottom: 4,
        borderRadius: 20,
        borderCurve: 'continuous',
        marginBottom: 16,
        backgroundColor: theme.colors.card,
      }}
    >
      <Image
        source={icon}
        style={{ width: 44, height: 44, borderRadius: 11 }}
      />
      <View style={{ flex: 1, gap: 3 }}>
        <Text
          accessibilityRole='header'
          style={{
            fontFamily: theme.fonts.bold,
            fontSize: theme.fontSize('lg'),
            color: theme.colors.text,
          }}
        >
          {i18n.t('iosUpdate_title')}
        </Text>
        <Text
          style={{
            color: theme.colors.textAlt,
            fontSize: theme.fontSize('md'),
          }}
        >
          {i18n.t(android ? 'androidUpdate_reminder' : 'iosUpdate_reminder', {
            version: release.version,
          })}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 24 }}>
          <LinkButton
            label={i18n.t(android ? 'androidUpdate_open' : 'shareApp_appStore')}
            onPress={() => void openStore('home')}
          />
          <LinkButton
            label={i18n.t('notNow')}
            onPress={() => dismiss(release.version, 'home')}
          />
        </View>
      </View>
    </View>
  )
}

function presentation({ store, ready }: UpdateResult) {
  if (store.kind === 'available')
    return {
      title: i18n.t('iosUpdate_title'),
      body: i18n.t(android ? 'androidUpdate_body' : 'iosUpdate_body', {
        version: store.version,
        installed: store.installed,
      }),
      primary: i18n.t(android ? 'androidUpdate_open' : 'iosUpdate_open'),
      action: () => void openStore('manual'),
    }
  if (ready)
    return {
      title: i18n.t('pendingUpdateCard_title'),
      body: i18n.t(
        store.kind === 'failed'
          ? android
            ? 'androidUpdate_partial'
            : 'iosUpdate_partial'
          : 'pendingUpdateCard_body'
      ),
      primary: i18n.t('pendingUpdateCard_cta'),
      action: restart,
    }
  if (store.kind === 'failed')
    return {
      title: i18n.t(android ? 'androidUpdate_failed' : 'iosUpdate_failed'),
      body: i18n.t(
        android ? 'androidUpdate_failedBody' : 'iosUpdate_failedBody'
      ),
      primary: i18n.t('common_tryAgain'),
      action: () => {
        close()
        void runAppUpdateAction()
      },
    }
  return {
    title: i18n.t('iosUpdate_current'),
    body: i18n.t('iosUpdate_currentBody', {
      version: nativeApplicationVersion,
    }),
    primary: i18n.t('done'),
    action: close,
  }
}

function restart() {
  close()
  void applyPendingUpdate()
}

export function StoreUpdateSheet() {
  const theme = useTheme()
  const result = useStoreUpdate((state) => state.result)
  const required = useUpdateRequired((state) => state.required)
  const locked = useAppLockSession((state) => state.locked)
  const lockEnabled = useAppLockSettings((state) => state.enabled)
  const view = result && presentation(result)
  const release = result?.store.kind === 'available' ? result.store : null
  const defer = () => (release ? dismiss(release.version, 'manual') : close())
  return (
    <Sheet
      open={!!result && !required && !(locked && lockEnabled)}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      accessibilityLabel={view?.title}
      testID='store-update-sheet'
    >
      {view && result && (
        <Sheet.ScrollView
          contentContainerStyle={{ padding: 24, gap: 12, alignItems: 'center' }}
        >
          <Image
            source={icon}
            style={{ width: 64, height: 64, borderRadius: 16 }}
          />
          <Text
            accessibilityRole='header'
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('2xl'),
              color: theme.colors.text,
              textAlign: 'center',
            }}
          >
            {view.title}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('lg'),
              color: theme.colors.textAlt,
              textAlign: 'center',
            }}
          >
            {view.body}
            {release && result.ready ? ` ${i18n.t('iosUpdate_both')}` : ''}
          </Text>
          <ActionButton
            style={{ alignSelf: 'stretch', marginTop: 8 }}
            onPress={view.action}
          >
            {view.primary}
          </ActionButton>
          {release && result.ready && (
            <LinkButton label={i18n.t('iosUpdate_patch')} onPress={restart} />
          )}
          {(release || result.ready || result.store.kind === 'failed') && (
            <LinkButton
              label={i18n.t(release || result.ready ? 'notNow' : 'close')}
              onPress={defer}
            />
          )}
        </Sheet.ScrollView>
      )}
    </Sheet>
  )
}
