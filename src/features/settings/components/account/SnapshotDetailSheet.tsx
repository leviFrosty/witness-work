import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, View } from 'react-native'
import {
  ArchiveRestore as ArchiveRestoreIcon,
  Calendar as CalendarIcon,
  Car as CarIcon,
  Clock as ClockIcon,
  Download as DownloadIcon,
  MessageSquare as MessageSquareIcon,
  RefreshCw as RefreshIcon,
  Smartphone as SmartphoneIcon,
  Trash2 as Trash2Icon,
  Users as UsersIcon,
} from 'lucide-react-native'
import Badge from '@/components/ui/Badge'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import Sheet from '@/components/ui/Sheet'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import Section from '@/components/ui/inputs/Section'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import SectionTitle from '@/features/settings/components/shared/SectionTitle'
import { deleteBackupSlot } from '@/app/account/backup'
import { payloadCounts } from '@/app/account/backupData'
import {
  inspectSingleBackup,
  restoreSingleBackup,
  type DownloadedSlot,
} from '@/app/account/backupRestore'
import { downloadSnapshotFile } from '@/app/account/snapshotDownload'
import { formatDateTime } from '@/lib/dates'
import { formatBytes } from '@/lib/formatBytes'
import i18n from '@/lib/locales'
import { logger } from '@/lib/logger'
import { formatNumber } from '@/lib/numbers'
import type { BackupSlot } from '@/lib/serverAccount/backupClient'
import { useBackupState } from '@/lib/serverAccount/backupStore'

export default function SnapshotDetailSheet({
  slot,
  mine,
  onClose,
  onChanged,
  onResolvedName,
}: {
  slot: BackupSlot | null
  mine: boolean
  onClose: () => void
  onChanged: () => void
  onResolvedName?: (slotId: string, deviceName: string) => void
}) {
  const theme = useTheme()
  const restoring = useBackupState((state) => state.restoring)
  const [downloaded, setDownloaded] = useState<DownloadedSlot | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const slotId = slot?.slotId ?? null
  const uploadedAt = slot?.uploadedAt ?? 0
  const size = slot?.size ?? 0
  const onResolvedNameRef = useRef(onResolvedName)
  onResolvedNameRef.current = onResolvedName

  useEffect(() => {
    if (!slotId) {
      setDownloaded(null)
      setLoading(false)
      setFailed(false)
      return
    }
    let active = true
    setLoading(true)
    setFailed(false)
    setDownloaded(null)
    void inspectSingleBackup({ slotId, uploadedAt, size })
      .then((result) => {
        if (!active) return
        if (!result) {
          setFailed(true)
          return
        }
        setDownloaded(result)
        if (result.ok && result.deviceName)
          onResolvedNameRef.current?.(slotId, result.deviceName)
      })
      .catch((error: unknown) => {
        if (!active) return
        logger.warn('[snapshot] inspecting snapshot failed', error)
        setFailed(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [slotId, uploadedAt, size, attempt])

  const busy = loading || restoring || downloading || deleting

  const handleRestore = async () => {
    if (!downloaded?.ok || busy) return
    try {
      const outcome = await restoreSingleBackup(downloaded, 'settings')
      if (outcome.outcome === 'restored') {
        onChanged()
        onClose()
      }
    } catch (error) {
      logger.warn('[snapshot] restoring snapshot failed', error)
      Alert.alert(
        i18n.t('backup_restoreFailedTitle'),
        i18n.t('backup_restoreFailedServer')
      )
    }
  }

  const handleDownload = async () => {
    if (!downloaded?.ok || busy) return
    setDownloading(true)
    try {
      const result = await downloadSnapshotFile(downloaded)
      if (result === 'unavailable') Alert.alert(i18n.t('sharingIsNotAvailable'))
    } catch (error) {
      logger.warn('[snapshot] downloading snapshot failed', error)
      Alert.alert(i18n.t('error'), i18n.t('snapshot_downloadFailed'))
    } finally {
      setDownloading(false)
    }
  }

  const handleDelete = () => {
    if (!slot || busy) return
    Alert.alert(
      i18n.t('backup_deleteSlotTitle'),
      i18n.t(mine ? 'backup_deleteSlotMineBody' : 'backup_deleteSlotOtherBody'),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('delete'),
          style: 'destructive',
          onPress: () => {
            setDeleting(true)
            void deleteBackupSlot(slot.slotId, 'settings')
              .then(() => {
                onChanged()
                onClose()
              })
              .catch((error: unknown) => {
                logger.warn('[snapshot] deleting snapshot failed', error)
                Alert.alert(
                  i18n.t('backup_deleteFailedTitle'),
                  i18n.t('backup_deleteFailedBody')
                )
              })
              .finally(() => setDeleting(false))
          },
        },
      ]
    )
  }

  const title =
    downloaded?.ok && downloaded.deviceName
      ? downloaded.deviceName
      : i18n.t(mine ? 'backup_slotThisPhone' : 'backup_slotOther')

  const counts = downloaded?.ok ? payloadCounts(downloaded.payload) : null
  const plansCount = counts ? counts.dayPlans + counts.recurringPlans : 0

  return (
    <Sheet
      open={slot !== null}
      onOpenChange={(open) => {
        if (!open && !deleting && !downloading && !restoring) onClose()
      }}
      dismissible={!deleting && !downloading && !restoring}
      backgroundColor={theme.colors.background}
      testID='snapshot-detail-sheet'
    >
      <Sheet.ScrollView
        contentContainerStyle={{ padding: 20, paddingBottom: 32, gap: 20 }}
      >
        {slot && (
          <>
            <XView style={{ alignItems: 'center', gap: 12 }}>
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  borderCurve: 'continuous',
                  backgroundColor: theme.colors.card,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <LucideIcon
                  icon={SmartphoneIcon}
                  size={20}
                  color={theme.colors.accent}
                />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <Text
                    testID='snapshot-detail-title'
                    accessibilityRole='header'
                    style={{
                      fontSize: theme.fontSize('lg'),
                      fontFamily: theme.fonts.bold,
                    }}
                  >
                    {title}
                  </Text>
                  {mine && (
                    <Badge color={theme.colors.accentTranslucent} size='sm'>
                      <Text
                        style={{
                          fontSize: theme.fontSize('xs'),
                          fontFamily: theme.fonts.semiBold,
                          color: theme.colors.accent,
                        }}
                      >
                        {i18n.t('backup_slotThisPhone')}
                      </Text>
                    </Badge>
                  )}
                </View>
                <Text
                  style={{
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.textAlt,
                  }}
                >
                  {i18n.t('backup_slotDetail', {
                    when: formatDateTime(slot.uploadedAt, { style: 'medium' }),
                    size: formatBytes(slot.size),
                  })}
                </Text>
              </View>
            </XView>

            {loading && (
              <View
                style={{
                  paddingVertical: 24,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                }}
              >
                <ActivityIndicator color={theme.colors.textAlt} />
                <Text style={{ color: theme.colors.textAlt }}>
                  {i18n.t('snapshot_loading')}
                </Text>
              </View>
            )}

            {!loading && failed && (
              <Section>
                <InputRowButton
                  leftIcon={RefreshIcon}
                  label={i18n.t('snapshot_loadFailed')}
                  onPress={() => setAttempt((n) => n + 1)}
                  lastInSection
                >
                  <Text style={{ color: theme.colors.accent }}>
                    {i18n.t('accountActivity_retry')}
                  </Text>
                </InputRowButton>
              </Section>
            )}

            {!loading && downloaded && !downloaded.ok && (
              <Section>
                <InputRowContainer lastInSection controlWidth='full'>
                  <Text style={{ color: theme.colors.textAlt }}>
                    {i18n.t(
                      downloaded.problem === 'newer'
                        ? 'snapshot_newerVersion'
                        : 'snapshot_unreadable'
                    )}
                  </Text>
                </InputRowContainer>
              </Section>
            )}

            {!loading && counts && (
              <View style={{ gap: 5 }}>
                <SectionTitle
                  text={i18n.t('snapshot_contents')}
                  alignWithIcons
                />
                <Section>
                  <CountRow
                    icon={UsersIcon}
                    label={i18n.t('snapshot_contacts')}
                    count={counts.contacts}
                  />
                  <CountRow
                    icon={MessageSquareIcon}
                    label={i18n.t('snapshot_visits')}
                    count={counts.visits}
                  />
                  <CountRow
                    icon={ClockIcon}
                    label={i18n.t('snapshot_reports')}
                    count={counts.timeEntries}
                  />
                  <CountRow
                    icon={CalendarIcon}
                    label={i18n.t('snapshot_plans')}
                    count={plansCount}
                    last={counts.trips === 0}
                  />
                  {counts.trips > 0 && (
                    <CountRow
                      icon={CarIcon}
                      label={i18n.t('snapshot_trips')}
                      count={counts.trips}
                      last
                    />
                  )}
                </Section>
              </View>
            )}

            <Section>
              {downloaded?.ok && (
                <InputRowButton
                  leftIcon={ArchiveRestoreIcon}
                  label={i18n.t('snapshot_restore')}
                  disabled={busy}
                  testID='snapshot-detail-restore'
                  onPress={() => void handleRestore()}
                />
              )}
              {downloaded?.ok && (
                <InputRowButton
                  leftIcon={DownloadIcon}
                  label={i18n.t('snapshot_download')}
                  disabled={busy}
                  testID='snapshot-detail-download'
                  onPress={() => void handleDownload()}
                >
                  {downloading ? (
                    <ActivityIndicator
                      size='small'
                      color={theme.colors.textAlt}
                    />
                  ) : null}
                </InputRowButton>
              )}
              <InputRowButton
                leftIcon={Trash2Icon}
                leftIconColor={theme.colors.error}
                label={i18n.t('snapshot_delete')}
                disabled={busy}
                testID='snapshot-detail-delete'
                onPress={handleDelete}
                lastInSection
              >
                {deleting ? (
                  <ActivityIndicator size='small' color={theme.colors.error} />
                ) : null}
              </InputRowButton>
            </Section>
          </>
        )}
      </Sheet.ScrollView>
    </Sheet>
  )
}

function CountRow({
  icon,
  label,
  count,
  last = false,
}: {
  icon: typeof UsersIcon
  label: string
  count: number
  last?: boolean
}) {
  const theme = useTheme()
  return (
    <InputRowContainer
      leftIcon={icon}
      label={label}
      controlWidth='auto'
      lastInSection={last}
      style={{ justifyContent: 'space-between' }}
    >
      <Text style={{ color: theme.colors.textAlt }}>{formatNumber(count)}</Text>
    </InputRowContainer>
  )
}
