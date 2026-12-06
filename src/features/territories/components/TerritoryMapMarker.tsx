import { View } from 'react-native'
import { Marker } from 'react-native-maps'
import useTheme from '@/contexts/theme'
import useMarkerRedraw from '@/hooks/useMarkerRedraw'
import i18n from '@/lib/locales'
import DoorOutcomeBadge from '@/features/territories/components/DoorOutcomeBadge'
import {
  contactDoorColor,
  OUTCOME_LABEL,
  outcomeColor,
} from '@/features/territories/lib/outcomes'
import {
  drawsAsDot,
  MARKER_SIZE,
  type TerritoryMarker,
} from '@/features/territories/lib/territoryMap'

const SELECTED = 40
const DIMMED = 22
const DOT = 13

export default function TerritoryMapMarker({
  marker,
  hasContact = false,
  selected,
  dimmed,
  dot,
  onPress,
}: {
  marker: TerritoryMarker
  hasContact?: boolean
  selected: boolean
  dimmed: boolean
  dot: boolean
  onPress: () => void
}) {
  const theme = useTheme()
  const outcome = marker.kind === 'door' ? marker.outcome : 'doNotCall'
  const linked = marker.kind === 'door' && hasContact
  const color = linked
    ? contactDoorColor(theme.colors)
    : outcomeColor(outcome, theme.colors)
  const plain = drawsAsDot(marker, dot) && !selected
  const size = selected ? SELECTED : plain ? DOT : dimmed ? DIMMED : MARKER_SIZE
  const redraw = useMarkerRedraw(
    [
      size,
      outcome,
      linked ? 'c' : '',
      selected ? 's' : '',
      color,
      theme.colors.card,
      theme.colors.textInverse,
    ].join('|')
  )
  return (
    <Marker
      ref={redraw.ref}
      identifier={`territory-marker-${marker.id}`}
      testID={`territory-marker-${marker.id}`}
      coordinate={marker.coordinate}
      anchor={{ x: 0.5, y: 0.5 }}
      tracksViewChanges={redraw.tracksViewChanges}
      zIndex={
        selected
          ? 30
          : dimmed
            ? 1
            : marker.kind === 'doNotCall'
              ? 20
              : linked
                ? 15
                : 10
      }
      accessibilityLabel={`${marker.address}, ${i18n.t(
        linked ? 'territories.outcome.contact' : OUTCOME_LABEL[outcome]
      )}`}
      onPress={(event) => {
        event?.stopPropagation?.()
        onPress()
      }}
    >
      <View
        style={{
          width: SELECTED,
          height: SELECTED,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: dimmed ? 0.55 : 1,
        }}
      >
        <DoorOutcomeBadge
          outcome={outcome}
          hasContact={linked}
          size={size}
          withIcon={!plain}
          solidSurface
          selected={selected}
        />
      </View>
    </Marker>
  )
}
