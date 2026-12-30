import { ActivityIndicator, View } from 'react-native'
import { useIsFocused, useNavigation } from '@react-navigation/native'
import {
  Cloud as CloudIcon,
  HardDrive as HardDriveIcon,
  Image as ImageIcon,
} from 'lucide-react-native'
import Section from '@/components/ui/inputs/Section'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import { inputLayout, RowSeparator } from '@/components/ui/inputs/InputLayout'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import Switch from '@/components/ui/Switch'
import useTheme from '@/contexts/theme'
import PhotoStorageBar from '@/features/settings/components/sync/PhotoStorageBar'
import usePhotoStorageBreakdown from '@/features/settings/hooks/usePhotoStorageBreakdown'
import usePlatformSyncStorage from '@/features/settings/hooks/usePlatformSyncStorage'
import { formatPlatformStorageDescription } from '@/features/settings/lib/platformStorageDescription'
import { analytics } from '@/lib/analytics'
import { alignText } from '@/lib/direction'
import { formatBytes } from '@/lib/formatBytes'
import i18n from '@/lib/locales'
import { platformSyncKey, syncKey } from '@/lib/syncCopy'
import { usesGoogleDriveSync } from '@/lib/syncTransport'
import { usesCloudSync } from '@/lib/syncTransport/provider'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'

export default function PlatformSyncStorageSection({
  available,
  storageFull,
  migratingImages,
  pendingImagesEnable,
  onToggleImages,
}: {
  available: boolean
  storageFull: boolean
  migratingImages: boolean
  pendingImagesEnable: boolean | null
  onToggleImages: (next: boolean) => void
}) {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const focused = useIsFocused()
  const iCloudSyncEnabled = usePreferences((state) => state.iCloudSyncEnabled)
  const iCloudSyncIncludeImages = usePreferences(
    (state) => state.iCloudSyncIncludeImages
  )
  const optimize = usePreferences((state) => state.optimizePhotoStorage)
  const lastActivity = usePreferences(
    (state) =>
      `${state.lastiCloudUploadedAt ?? 0}:${state.lastiCloudPushedAt ?? 0}:${state.lastiCloudPulledAt ?? 0}:${state.iCloudSyncIncludeImages ? 1 : 0}`
  )
  const onCloud = usePreferences(() => usesCloudSync())
  const shown = iCloudSyncEnabled && !onCloud && available
  const googleDrive = usesGoogleDriveSync()

  const { usage, loading, failed } = usePlatformSyncStorage({
    shown,
    focused,
    available,
    refreshKey: lastActivity,
  })
  const { breakdown } = usePhotoStorageBreakdown(
    shown && focused && available,
    lastActivity
  )

  if (!shown) return null

  const photoBytes = Math.max(usage?.photoBytes ?? 0, breakdown?.used ?? 0)
  const totalBytes = (usage?.dataBytes ?? 0) + photoBytes
  const hasStoredPhotos = photoBytes > 0 || (breakdown?.files.length ?? 0) > 0
  const showBar = photoBytes > 0
  const showOptimize = iCloudSyncIncludeImages || optimize
  const showManage = iCloudSyncIncludeImages || hasStoredPhotos
  const storageDescription = formatPlatformStorageDescription(
    usage,
    photoBytes,
    failed
  )

  return (
    <Section>
      <InputRowContainer
        leftIcon={googleDrive ? HardDriveIcon : CloudIcon}
        label={i18n.t(platformSyncKey('platformSyncStorage'))}
        info={i18n.t(platformSyncKey('platformSyncStorage_info'))}
        description={storageDescription}
        controlWidth='auto'
        style={{ justifyContent: 'space-between' }}
      >
        <View style={{ alignItems: 'flex-end', flexShrink: 1 }}>
          {storageFull && (
            <Text
              testID='platform-sync-storage-full'
              style={{
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.warnText,
                textAlign: alignText('end'),
              }}
            >
              {i18n.t('cloudSyncPhotoStorage_full')}
            </Text>
          )}
          {usage !== null ? (
            <Text
              testID='platform-sync-storage-usage'
              style={{
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
                textAlign: alignText('end'),
              }}
            >
              {formatBytes(totalBytes)}
            </Text>
          ) : loading ? (
            <ActivityIndicator size='small' color={theme.colors.textAlt} />
          ) : null}
        </View>
      </InputRowContainer>

      <InputRowContainer
        leftIcon={ImageIcon}
        label={i18n.t(syncKey('iCloudImagesToggleLabel'))}
        info={i18n.t(syncKey('iCloudImagesInfoFooter'))}
        controlWidth='auto'
        inlineAtLargeText
        style={{ justifyContent: 'space-between' }}
        lastInSection={showBar || (!showOptimize && !showManage)}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {migratingImages && (
            <ActivityIndicator size='small' color={theme.colors.textAlt} />
          )}
          <Switch
            testID='platform-sync-images-toggle'
            accessibilityLabel={i18n.t(syncKey('iCloudImagesToggleLabel'))}
            value={pendingImagesEnable ?? iCloudSyncIncludeImages}
            onValueChange={onToggleImages}
            disabled={migratingImages || pendingImagesEnable !== null}
          />
        </View>
      </InputRowContainer>

      {showBar && (
        <View
          style={{
            paddingHorizontal: inputLayout.horizontalPadding,
            paddingBottom: inputLayout.rowPadding + 4,
          }}
        >
          <PhotoStorageBar
            categories={breakdown?.categories ?? null}
            used={photoBytes}
            limit={0}
          />
          {(showOptimize || showManage) && <RowSeparator hasIcon />}
        </View>
      )}

      {showOptimize && (
        <InputRowContainer
          indented
          label={i18n.t('optimizePhotoStorage')}
          info={i18n.t('optimizePhotoStorage_info')}
          controlWidth='auto'
          lastInSection={!showManage}
        >
          <Switch
            testID='optimize-photo-storage'
            accessibilityLabel={i18n.t('optimizePhotoStorage')}
            value={optimize}
            onValueChange={(enabled) => {
              usePreferences.getState().set({ optimizePhotoStorage: enabled })
              analytics.capture('optimize_photo_storage_changed', {
                enabled,
                full: storageFull,
              })
            }}
          />
        </InputRowContainer>
      )}

      {showManage && (
        <InputRowButton
          indented
          label={i18n.t('photoStorage_manage')}
          onPress={() => navigation.navigate('Photo Storage')}
          testID='photo-storage-manage'
          lastInSection
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {photoBytes > 0 && (
              <Text
                testID='platform-sync-photo-bytes'
                style={{ color: theme.colors.textAlt }}
              >
                {formatBytes(photoBytes)}
              </Text>
            )}
            <LucideIcon
              icon={ChevronForwardIcon}
              size={18}
              color={theme.colors.textAlt}
            />
          </View>
        </InputRowButton>
      )}
    </Section>
  )
}
