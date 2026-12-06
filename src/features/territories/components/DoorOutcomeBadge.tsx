import { View } from 'react-native'
import Svg, { Polygon } from 'react-native-svg'
import LucideIcon from '@/components/ui/LucideIcon'
import useTheme from '@/contexts/theme'
import {
  CONTACT_DOOR_ICON,
  contactDoorColor,
  OUTCOME_ICON,
  outcomeColor,
} from '@/features/territories/lib/outcomes'
import type { DoorOutcome } from '@/features/territories/types/territory'

const OCTAGON = '30,2 70,2 98,30 98,70 70,98 30,98 2,70 2,30'

export default function DoorOutcomeBadge({
  outcome,
  hasContact = false,
  size = 36,
  withIcon = true,
  solidSurface = false,
  ringGapColor,
  selected = false,
}: {
  outcome: DoorOutcome
  hasContact?: boolean
  size?: number
  withIcon?: boolean
  solidSurface?: boolean
  ringGapColor?: string
  selected?: boolean
}) {
  const theme = useTheme()
  const linked = hasContact && outcome !== 'doNotCall'
  const color = linked
    ? contactDoorColor(theme.colors)
    : outcomeColor(outcome, theme.colors)
  const icon = linked ? CONTACT_DOOR_ICON : OUTCOME_ICON[outcome]
  const iconSize = Math.round(size * 0.5)
  const borderWidth = selected ? 2.5 : size < 16 ? 1.5 : 1.75

  if (outcome === 'doNotCall') {
    return (
      <View
        style={{
          width: size,
          height: size,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Svg
          width={size}
          height={size}
          viewBox='0 0 100 100'
          style={{ position: 'absolute' }}
        >
          <Polygon
            points={OCTAGON}
            fill={color}
            stroke={selected ? theme.colors.text : theme.colors.card}
            strokeWidth={selected ? 9 : 6}
            strokeLinejoin='round'
          />
        </Svg>
        {withIcon && (
          <LucideIcon
            icon={icon}
            size={iconSize}
            color={theme.colors.textInverse}
          />
        )}
      </View>
    )
  }

  if (linked) {
    const inner = Math.max(size - 6, 8)
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: selected ? 2.5 : 1.5,
          borderColor: selected ? theme.colors.text : color,
          backgroundColor: ringGapColor ?? theme.colors.card,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: inner,
            height: inner,
            borderRadius: inner / 2,
            backgroundColor: color,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {withIcon && (
            <LucideIcon
              icon={icon}
              size={Math.round(inner * 0.54)}
              color={theme.colors.textInverse}
            />
          )}
        </View>
      </View>
    )
  }

  const square = outcome === 'notHome' || outcome === 'tryLater'
  const radius = square ? Math.round(size * 0.28) : size / 2
  const dashed = outcome === 'notHome'
  const surface = solidSurface
    ? theme.colors.card
    : outcome === 'notHome'
      ? `${color}1A`
      : `${color}22`

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        borderCurve: 'continuous',
        borderWidth,
        borderStyle: dashed ? 'dashed' : 'solid',
        borderColor: selected ? theme.colors.text : color,
        backgroundColor: surface,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {withIcon && <LucideIcon icon={icon} size={iconSize} color={color} />}
    </View>
  )
}
