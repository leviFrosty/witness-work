import { View } from 'react-native'
import {
  ChevronDown as ChevronDownIcon,
  ChevronUp as ChevronUpIcon,
  MapPin as MapPinIcon,
  MapPinPlus as MapPinPlusIcon,
  Share as ShareIcon,
  Trash2 as Trash2Icon,
  UserCheck as UserCheckIcon,
  UserPlus as UserPlusIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import { inputLayout, RowSeparator } from '@/components/ui/inputs/InputLayout'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import DoorOutcomeBadge from '@/features/territories/components/DoorOutcomeBadge'
import {
  contactDoorColor,
  OUTCOME_LABEL,
  outcomeColor,
} from '@/features/territories/lib/outcomes'
import {
  doorRecordedText,
  recordedByText,
} from '@/features/territories/lib/shareText'
import type { TerritoryDoor } from '@/features/territories/types/territory'

function RowAction({
  icon,
  label,
  color,
  onPress,
  testID,
}: {
  icon: AppIcon
  label: string
  color: string
  onPress: () => void
  testID: string
}) {
  const theme = useTheme()
  return (
    <Button
      onPress={onPress}
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minHeight: 44,
        paddingHorizontal: 16,
        borderRadius: 22,
        backgroundColor: theme.colors.card,
      }}
    >
      <LucideIcon icon={icon} size={18} color={color} />
      <Text style={{ fontFamily: theme.fonts.semiBold, color }}>{label}</Text>
    </Button>
  )
}

export default function DoorRow({
  door,
  title,
  contactName,
  open,
  current,
  last,
  onToggle,
  onOpenContact,
  onPassContact,
  onAddContact,
  onRemove,
  onPlacePin,
  recordedBy,
  mine,
  fresh,
  plain = false,
}: {
  door: TerritoryDoor
  title: string
  contactName?: string
  recordedBy?: string
  mine?: boolean
  fresh?: boolean
  plain?: boolean
  open: boolean
  current: boolean
  last: boolean
  onToggle: () => void
  onOpenContact?: () => void
  onPassContact?: () => void
  onAddContact?: () => void
  onRemove?: () => void
  onPlacePin?: () => void
}) {
  const theme = useTheme()
  const linked = Boolean(contactName) && door.outcome !== 'doNotCall'
  const color = linked
    ? contactDoorColor(theme.colors)
    : outcomeColor(door.outcome, theme.colors)
  const outcome = linked
    ? i18n.t('territories.contactRowLabel', { name: contactName })
    : i18n.t(OUTCOME_LABEL[door.outcome])
  const rest = [
    door.tries > 1 && i18n.t('territories.tries', { count: door.tries }),
    recordedBy && recordedByText(recordedBy, door.at),
    !recordedBy && mine && recordedByText(null, door.at),
    !recordedBy && !mine && doorRecordedText(door.at),
  ]
    .filter(Boolean)
    .join(' · ')
  const detail = `${outcome} · ${rest}`
  const hasActions =
    (linked && (!!onOpenContact || !!onPassContact)) ||
    (!linked && door.outcome === 'spoke' && !!onAddContact) ||
    !!onPlacePin ||
    !!onRemove
  const expanded = open && hasActions
  const rowBackground = fresh
    ? theme.colors.accentTranslucent
    : expanded || current
      ? theme.colors.backgroundLighter
      : undefined

  return (
    <View style={{ backgroundColor: rowBackground }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Button
          noTransform
          onPress={onToggle}
          disabled={!plain && !hasActions}
          accessibilityLabel={`${title}, ${detail}`}
          accessibilityHint={
            plain || hasActions ? i18n.t('territories.doorRow_hint') : undefined
          }
          accessibilityState={{
            selected: current,
            expanded: plain || !hasActions ? undefined : open,
          }}
          testID={`door-row-${door.label}`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: inputLayout.labelGap,
            minHeight: inputLayout.rowMinHeight,
            paddingVertical: 10,
            flex: 1,
            paddingLeft: inputLayout.horizontalPadding,
            paddingRight:
              linked && onOpenContact ? 8 : inputLayout.horizontalPadding,
          }}
        >
          <DoorOutcomeBadge
            outcome={door.outcome}
            hasContact={linked}
            size={36}
            ringGapColor={rowBackground ?? theme.colors.card}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {title}
            </Text>
            <Text
              numberOfLines={2}
              style={{
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
              }}
            >
              <Text
                style={{
                  fontSize: theme.fontSize('sm'),
                  fontFamily: theme.fonts.semiBold,
                  color,
                }}
              >
                {outcome}
              </Text>
              {` · ${rest}`}
            </Text>
          </View>
          {(!linked || !onOpenContact) && (plain || hasActions) && (
            <LucideIcon
              icon={
                plain
                  ? ChevronForwardIcon
                  : open
                    ? ChevronUpIcon
                    : ChevronDownIcon
              }
              size={18}
              color={theme.colors.textAlt}
            />
          )}
        </Button>

        {linked && onOpenContact && (
          <Button
            onPress={onOpenContact}
            accessibilityLabel={i18n.t('territories.openContact_a11y', {
              name: contactName,
            })}
            testID={`door-open-contact-${door.label}`}
            style={{
              minHeight: 44,
              justifyContent: 'center',
              paddingHorizontal: 10,
              marginEnd: 8,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 999,
                borderWidth: 1.5,
                borderColor: color,
                backgroundColor: `${color}1A`,
              }}
            >
              <Text
                style={{
                  fontFamily: theme.fonts.semiBold,
                  fontSize: theme.fontSize('xs'),
                  color: theme.colors.text,
                }}
              >
                {i18n.t('territories.contactAction')}
              </Text>
              <LucideIcon icon={ChevronForwardIcon} size={13} color={color} />
            </View>
          </Button>
        )}
      </View>

      {expanded && (
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: 10,
            paddingHorizontal: inputLayout.horizontalPadding,
            paddingBottom: 14,
          }}
        >
          {linked && onOpenContact && (
            <RowAction
              icon={UserCheckIcon}
              label={i18n.t('territories.openContact')}
              color={color}
              onPress={onOpenContact}
              testID={`door-contact-open-${door.label}`}
            />
          )}
          {linked && onPassContact && (
            <RowAction
              icon={ShareIcon}
              label={i18n.t('territories.quickContact.pass')}
              color={theme.colors.text}
              onPress={onPassContact}
              testID={`door-contact-pass-${door.label}`}
            />
          )}
          {!linked && door.outcome === 'spoke' && onAddContact && (
            <RowAction
              icon={UserPlusIcon}
              label={i18n.t('territories.addContact')}
              color={theme.colors.text}
              onPress={onAddContact}
              testID={`door-contact-${door.label}`}
            />
          )}
          {onPlacePin && (
            <RowAction
              icon={door.coordinate ? MapPinIcon : MapPinPlusIcon}
              label={i18n.t(
                door.coordinate
                  ? 'territories.pins.movePin'
                  : 'territories.pins.addPin'
              )}
              color={theme.colors.text}
              onPress={onPlacePin}
              testID={`door-pin-${door.label}`}
            />
          )}
          {onRemove && (
            <RowAction
              icon={Trash2Icon}
              label={i18n.t('territories.removeDoor_action')}
              color={theme.colors.error}
              onPress={onRemove}
              testID={`door-remove-${door.label}`}
            />
          )}
        </View>
      )}
      {!last && <RowSeparator hasIcon />}
    </View>
  )
}
