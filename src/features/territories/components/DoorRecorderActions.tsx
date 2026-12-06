import { View } from 'react-native'
import { Check as CheckIcon, X as XIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import {
  ADD_CONTACT_DOOR_ICON,
  CONTACT_DOOR_ICON,
  contactDoorColor,
  OUTCOME_ICON,
  OUTCOME_LABEL,
  outcomeColor,
} from '@/features/territories/lib/outcomes'
import type { DoorOutcome } from '@/features/territories/types/territory'

export default function DoorRecorderActions({
  doorTitle,
  contactedOpen,
  onOpenContacted,
  onCloseContacted,
  onPick,
  onStartContact,
  hasLinkedContact = false,
}: {
  doorTitle: string
  contactedOpen: boolean
  onOpenContacted: () => void
  onCloseContacted: () => void
  onPick: (outcome: Exclude<DoorOutcome, 'doNotCall'>) => void
  onStartContact?: (() => void) | null
  hasLinkedContact?: boolean
}) {
  const theme = useTheme()
  const notHomeColor = outcomeColor('notHome', theme.colors)
  const spokeColor = outcomeColor('spoke', theme.colors)
  const tryLaterColor = outcomeColor('tryLater', theme.colors)
  const contactColor = contactDoorColor(theme.colors)

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button
          onPress={() => onPick('notHome')}
          accessibilityLabel={i18n.t(OUTCOME_LABEL.notHome)}
          testID='door-outcome-notHome'
          style={{
            flex: 1,
            minHeight: 62,
            paddingHorizontal: 12,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            borderRadius: theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            borderWidth: 2,
            borderStyle: 'dashed',
            borderColor: notHomeColor,
            backgroundColor: `${notHomeColor}1A`,
          }}
        >
          <LucideIcon
            icon={OUTCOME_ICON.notHome}
            size={20}
            color={notHomeColor}
          />
          <Text
            numberOfLines={2}
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('md'),
              color: theme.colors.text,
              flexShrink: 1,
            }}
          >
            {i18n.t(OUTCOME_LABEL.notHome)}
          </Text>
        </Button>

        <Button
          onPress={contactedOpen ? onCloseContacted : onOpenContacted}
          accessibilityLabel={i18n.t('territories.contacted')}
          accessibilityState={{ expanded: contactedOpen }}
          testID='door-outcome-contacted'
          style={{
            flex: 1,
            minHeight: 62,
            paddingHorizontal: 12,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            borderRadius: theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            borderWidth: 2,
            borderColor: contactedOpen ? theme.colors.text : spokeColor,
            backgroundColor: spokeColor,
          }}
        >
          <LucideIcon
            icon={OUTCOME_ICON.spoke}
            size={20}
            color={theme.colors.textInverse}
          />
          <Text
            numberOfLines={2}
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('md'),
              color: theme.colors.textInverse,
              flexShrink: 1,
            }}
          >
            {i18n.t('territories.contacted')}
          </Text>
        </Button>
      </View>

      {contactedOpen && (
        <View
          testID='door-contacted-drawer'
          style={{
            backgroundColor: theme.colors.backgroundLighter,
            borderRadius: theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: theme.colors.border,
            paddingHorizontal: 12,
            paddingTop: 6,
            paddingBottom: 12,
            gap: 8,
          }}
        >
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
              }}
            >
              {i18n.t('territories.contactedPrompt', { door: doorTitle })}
            </Text>
            <IconButton
              frame
              icon={XIcon}
              size={18}
              color={theme.colors.textAlt}
              onPress={onCloseContacted}
              accessibilityLabel={i18n.t('close')}
              testID='door-contacted-close'
              style={{ marginEnd: -8 }}
            />
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button
              onPress={() => onPick('spoke')}
              accessibilityLabel={i18n.t('territories.contactedDone')}
              testID='door-outcome-spoke'
              style={{
                flex: 1,
                minHeight: 58,
                paddingVertical: 8,
                paddingHorizontal: 6,
                gap: 4,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 12,
                borderCurve: 'continuous',
                borderWidth: 1.75,
                borderColor: spokeColor,
                backgroundColor: `${spokeColor}1F`,
              }}
            >
              <LucideIcon icon={CheckIcon} size={18} color={spokeColor} />
              <Text
                numberOfLines={2}
                style={{
                  textAlign: 'center',
                  fontFamily: theme.fonts.bold,
                  fontSize: theme.fontSize('sm'),
                  color: theme.colors.text,
                }}
              >
                {i18n.t('territories.contactedDone')}
              </Text>
            </Button>

            <Button
              onPress={() => onPick('tryLater')}
              accessibilityLabel={i18n.t(OUTCOME_LABEL.tryLater)}
              testID='door-outcome-tryLater'
              style={{
                flex: 1,
                minHeight: 58,
                paddingVertical: 8,
                paddingHorizontal: 6,
                gap: 4,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 12,
                borderCurve: 'continuous',
                borderWidth: 1.75,
                borderColor: tryLaterColor,
                backgroundColor: `${tryLaterColor}1F`,
              }}
            >
              <LucideIcon
                icon={OUTCOME_ICON.tryLater}
                size={18}
                color={tryLaterColor}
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
                {i18n.t(OUTCOME_LABEL.tryLater)}
              </Text>
            </Button>

            {onStartContact && (
              <Button
                onPress={onStartContact}
                accessibilityLabel={i18n.t(
                  hasLinkedContact
                    ? 'territories.openContact'
                    : 'territories.contactAction'
                )}
                testID='door-outcome-contact'
                style={{
                  flex: 1,
                  minHeight: 58,
                  paddingVertical: 8,
                  paddingHorizontal: 6,
                  gap: 4,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 12,
                  borderCurve: 'continuous',
                  borderWidth: 2,
                  borderColor: theme.colors.text,
                  backgroundColor: contactColor,
                }}
              >
                <LucideIcon
                  icon={
                    hasLinkedContact ? CONTACT_DOOR_ICON : ADD_CONTACT_DOOR_ICON
                  }
                  size={18}
                  color={theme.colors.textInverse}
                />
                <Text
                  numberOfLines={2}
                  style={{
                    textAlign: 'center',
                    fontFamily: theme.fonts.bold,
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.textInverse,
                  }}
                >
                  {i18n.t(
                    hasLinkedContact
                      ? 'territories.openContact'
                      : 'territories.contactAction'
                  )}
                </Text>
              </Button>
            )}
          </View>
        </View>
      )}
    </View>
  )
}
