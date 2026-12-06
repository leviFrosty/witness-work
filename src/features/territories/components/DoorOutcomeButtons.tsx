import { View } from 'react-native'
import { Check as CheckIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import {
  OUTCOME_ICON,
  OUTCOME_LABEL,
  outcomeColor,
} from '@/features/territories/lib/outcomes'
import type { DoorOutcome } from '@/features/territories/types/territory'

const REGULAR_OUTCOMES: readonly Exclude<DoorOutcome, 'doNotCall'>[] = [
  'notHome',
  'tryLater',
  'spoke',
]

export default function DoorOutcomeButtons({
  onPick,
  testIDPrefix = 'door-outcome',
  current,
  showDoNotCall = true,
}: {
  onPick: (outcome: DoorOutcome) => void
  testIDPrefix?: string
  current?: DoorOutcome
  showDoNotCall?: boolean
}) {
  const theme = useTheme()
  const dncColor = outcomeColor('doNotCall', theme.colors)
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {REGULAR_OUTCOMES.map((outcome) => {
          const color = outcomeColor(outcome, theme.colors)
          const selected = outcome === current
          const dashed = outcome === 'notHome'
          return (
            <View
              key={outcome}
              style={{
                flex: 1,
                opacity: current && !selected ? 0.45 : 1,
              }}
            >
              <Button
                onPress={() => onPick(outcome)}
                accessibilityLabel={i18n.t(OUTCOME_LABEL[outcome])}
                testID={`${testIDPrefix}-${outcome}`}
                accessibilityState={current ? { selected } : undefined}
                style={{
                  minHeight: 78,
                  paddingVertical: 10,
                  paddingHorizontal: 6,
                  gap: 6,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: theme.numbers.borderRadiusMd,
                  borderCurve: 'continuous',
                  borderWidth: selected ? 2.5 : 1.75,
                  borderStyle: dashed && !selected ? 'dashed' : 'solid',
                  borderColor: selected ? theme.colors.text : color,
                  backgroundColor: `${color}1F`,
                }}
              >
                <LucideIcon
                  icon={selected ? CheckIcon : OUTCOME_ICON[outcome]}
                  size={24}
                  color={color}
                />
                <Text
                  numberOfLines={2}
                  style={{
                    textAlign: 'center',
                    fontFamily: theme.fonts.bold,
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.text,
                  }}
                >
                  {i18n.t(OUTCOME_LABEL[outcome])}
                </Text>
              </Button>
            </View>
          )
        })}
      </View>
      {showDoNotCall && (
        <Button
          onPress={() => onPick('doNotCall')}
          accessibilityLabel={i18n.t(OUTCOME_LABEL.doNotCall)}
          testID={`${testIDPrefix}-doNotCall`}
          accessibilityState={
            current ? { selected: current === 'doNotCall' } : undefined
          }
          style={{
            minHeight: 44,
            paddingHorizontal: 14,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            borderRadius: 22,
            borderWidth: current === 'doNotCall' ? 2 : 1,
            borderColor:
              current === 'doNotCall' ? theme.colors.text : `${dncColor}66`,
            backgroundColor: `${dncColor}18`,
          }}
        >
          <LucideIcon
            icon={current === 'doNotCall' ? CheckIcon : OUTCOME_ICON.doNotCall}
            size={18}
            color={dncColor}
          />
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              color: dncColor,
            }}
          >
            {i18n.t(OUTCOME_LABEL.doNotCall)}
          </Text>
        </Button>
      )}
    </View>
  )
}
