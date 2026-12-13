import { View } from 'react-native'
import { UserCheck as UserCheckIcon, X as XIcon } from 'lucide-react-native'
import RichNote from '@/components/RichNote'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { formatDate } from '@/lib/dates'
import i18n from '@/lib/locales'
import { hasNote } from '@/lib/richText/notes'
import DoorOutcomeBadge from '@/features/territories/components/DoorOutcomeBadge'
import {
  contactDoorColor,
  OUTCOME_LABEL,
  outcomeColor,
} from '@/features/territories/lib/outcomes'
import type { TerritoryMarker } from '@/features/territories/lib/territoryMap'

export default function TerritoryMarkerCard({
  marker,
  streetName,
  contactName,
  onOpenContact,
  onOpenStreet,
  onClose,
}: {
  marker: TerritoryMarker
  streetName: string | undefined
  contactName?: string
  onOpenContact?: (() => void) | null
  onOpenStreet: (() => void) | null
  onClose: () => void
}) {
  const theme = useTheme()
  const outcome = marker.kind === 'door' ? marker.outcome : 'doNotCall'
  const linked = marker.kind === 'door' && Boolean(contactName)
  const color = linked
    ? contactDoorColor(theme.colors)
    : outcomeColor(outcome, theme.colors)
  const date = formatDate(marker.at, { style: 'medium' })
  const statusLabel = linked
    ? i18n.t('territories.contactRowLabel', { name: contactName })
    : i18n.t(OUTCOME_LABEL[outcome])
  const details =
    marker.kind === 'door'
      ? [
          `${statusLabel} · ${date}`,
          marker.tries > 1 &&
            i18n.t('territories.tries', { count: marker.tries }),
          marker.by &&
            i18n.t('territories.map.recordedBy', { name: marker.by.name }),
        ]
      : [
          i18n.t(OUTCOME_LABEL[outcome]),
          i18n.t('territories.doNotCallEntrySince', { date }),
        ]
  const hasFooter = Boolean((onOpenStreet && streetName) || onOpenContact)

  return (
    <View
      testID='territory-marker-card'
      style={{
        borderRadius: inputLayout.sectionRadius,
        borderCurve: 'continuous',
        backgroundColor: theme.colors.card,
        paddingTop: 18,
        paddingBottom: hasFooter ? 16 : 20,
        paddingHorizontal: 20,
        gap: 14,
        shadowColor: '#000',
        shadowOpacity: 0.18,
        shadowRadius: 16,
        shadowOffset: { width: 0, height: 4 },
        elevation: 6,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <View style={{ marginTop: 2 }}>
          <DoorOutcomeBadge outcome={outcome} hasContact={linked} size={36} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            testID='territory-marker-card-title'
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('lg'),
            }}
          >
            {marker.address}
          </Text>
          {details.filter(Boolean).map((line, index) => (
            <Text
              key={index}
              style={{
                color: index === 0 ? color : theme.colors.textAlt,
                fontFamily: index === 0 ? theme.fonts.semiBold : undefined,
              }}
            >
              {line}
            </Text>
          ))}
          {marker.kind === 'doNotCall' && hasNote(marker) && (
            <View testID='territory-marker-card-note' style={{ marginTop: 2 }}>
              <RichNote
                note={marker}
                numberOfLines={4}
                linkCards={false}
                thumbnails
                style={{ color: theme.colors.text }}
              />
            </View>
          )}
        </View>
        <IconButton
          frame
          icon={XIcon}
          size={18}
          color={theme.colors.textAlt}
          onPress={onClose}
          accessibilityLabel={i18n.t('territories.map.closeCard')}
          testID='territory-marker-card-close'
        />
      </View>
      {hasFooter && (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {onOpenContact && (
            <Button
              onPress={onOpenContact}
              testID='territory-marker-card-open-contact'
              style={{
                flex: 1,
                minHeight: 44,
                paddingVertical: 10,
                paddingHorizontal: 14,
                borderRadius: 22,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                backgroundColor: color,
              }}
            >
              <LucideIcon
                icon={UserCheckIcon}
                size={16}
                color={theme.colors.textInverse}
              />
              <Text
                style={{
                  fontFamily: theme.fonts.bold,
                  color: theme.colors.textInverse,
                }}
              >
                {i18n.t('territories.openContact')}
              </Text>
            </Button>
          )}
          {onOpenStreet && streetName && (
            <Button
              variant='outline'
              onPress={onOpenStreet}
              testID='territory-marker-card-open-street'
              style={{
                flex: 1,
                minHeight: 44,
                paddingVertical: 10,
                paddingHorizontal: 14,
                borderRadius: 22,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <Text
                numberOfLines={1}
                style={{ fontFamily: theme.fonts.semiBold }}
              >
                {i18n.t('territories.map.openStreet', { street: streetName })}
              </Text>
            </Button>
          )}
        </View>
      )}
    </View>
  )
}
