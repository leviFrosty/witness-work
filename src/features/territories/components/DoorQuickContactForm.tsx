import { View } from 'react-native'
import {
  ArrowUpRight as ArrowUpRightIcon,
  Check as CheckIcon,
  MapPin as MapPinIcon,
  Share as ShareIcon,
  X as XIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import TextInput from '@/components/ui/TextInput'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { contactDoorColor } from '@/features/territories/lib/outcomes'

export type DoorQuickContact = {
  address: string
  pinned: boolean
  name: string
  note: string
  sharedTerritory: boolean
  canPass: boolean
  onChangeName: (value: string) => void
  onChangeNote: (value: string) => void
  onSave: () => void
  onPass: () => void
  onOpenFullForm: () => void
  onBack: () => void
}

export default function DoorQuickContactForm({
  draft,
}: {
  draft: DoorQuickContact
}) {
  const theme = useTheme()
  const accent = contactDoorColor(theme.colors)

  return (
    <View testID='door-quick-contact' style={{ gap: 10, paddingTop: 8 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text
              style={{
                fontFamily: theme.fonts.bold,
                fontSize: theme.fontSize('xs'),
                color: accent,
                textTransform: 'uppercase',
              }}
            >
              {i18n.t('territories.quickContact.kicker')}
            </Text>
            {draft.pinned && (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 3,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 999,
                  backgroundColor: `${theme.colors.accent}22`,
                }}
              >
                <LucideIcon
                  icon={MapPinIcon}
                  size={11}
                  color={theme.colors.accent}
                />
                <Text
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    fontSize: theme.fontSize('xs'),
                    color: theme.colors.accent,
                  }}
                >
                  {i18n.t('territories.quickContact.pinned')}
                </Text>
              </View>
            )}
          </View>
          <Text
            numberOfLines={1}
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('lg'),
            }}
          >
            {draft.address}
          </Text>
        </View>
        <IconButton
          frame
          icon={XIcon}
          size={18}
          color={theme.colors.textAlt}
          onPress={draft.onBack}
          accessibilityLabel={i18n.t('close')}
          testID='door-quick-contact-close'
          style={{ marginEnd: -10 }}
        />
      </View>

      <TextInput
        value={draft.name}
        onChangeText={draft.onChangeName}
        placeholder={i18n.t('territories.quickContact.namePlaceholder')}
        accessibilityLabel={i18n.t('name')}
        autoCapitalize='words'
        returnKeyType='next'
        textAlign='start'
        autoFocus
        maxLength={80}
        style={{ borderWidth: 1, borderColor: theme.colors.border }}
        testID='door-quick-contact-name'
      />

      <TextInput
        value={draft.note}
        onChangeText={draft.onChangeNote}
        placeholder={i18n.t('territories.quickContact.notePlaceholder')}
        accessibilityLabel={i18n.t('note')}
        returnKeyType='done'
        onSubmitEditing={draft.onSave}
        textAlign='start'
        maxLength={300}
        style={{ borderWidth: 1, borderColor: theme.colors.border }}
        testID='door-quick-contact-note'
      />

      <Button
        onPress={draft.onOpenFullForm}
        testID='door-quick-contact-full'
        style={{
          minHeight: 44,
          paddingHorizontal: 14,
          borderRadius: 12,
          borderCurve: 'continuous',
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.backgroundLighter,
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
            color: accent,
          }}
        >
          {i18n.t('territories.quickContact.fullForm')}
        </Text>
        <LucideIcon icon={ArrowUpRightIcon} size={16} color={accent} />
      </Button>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button
          submitShortcut
          onPress={draft.onSave}
          testID='door-quick-contact-save'
          style={{
            flex: 1,
            minHeight: 48,
            paddingHorizontal: 14,
            borderRadius: theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            backgroundColor: theme.colors.accent,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
          }}
        >
          <LucideIcon
            icon={CheckIcon}
            size={18}
            color={theme.colors.textInverse}
          />
          <Text
            style={{
              fontFamily: theme.fonts.bold,
              color: theme.colors.textInverse,
            }}
          >
            {i18n.t('territories.quickContact.save')}
          </Text>
        </Button>

        {draft.canPass && (
          <Button
            onPress={draft.onPass}
            testID='door-quick-contact-pass'
            style={{
              flex: 1,
              minHeight: 48,
              paddingHorizontal: 14,
              borderRadius: theme.numbers.borderRadiusMd,
              borderCurve: 'continuous',
              borderWidth: 1.5,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.backgroundLighter,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
            }}
          >
            <LucideIcon icon={ShareIcon} size={17} color={theme.colors.text} />
            <Text
              numberOfLines={1}
              style={{
                fontFamily: theme.fonts.bold,
                color: theme.colors.text,
              }}
            >
              {i18n.t('territories.quickContact.pass')}
            </Text>
          </Button>
        )}
      </View>

      {draft.sharedTerritory && (
        <Text
          style={{
            fontSize: theme.fontSize('xs'),
            color: theme.colors.textAlt,
            textAlign: 'center',
          }}
        >
          {i18n.t('territories.quickContact.privacyNote')}
        </Text>
      )}
    </View>
  )
}
