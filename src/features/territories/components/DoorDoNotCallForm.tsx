import { View } from 'react-native'
import {
  Ban as BanIcon,
  Maximize2 as Maximize2Icon,
  X as XIcon,
} from 'lucide-react-native'
import RichNote from '@/components/RichNote'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import TextInput from '@/components/ui/TextInput'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { getNoteText, hasNote, type NoteUpdate } from '@/lib/richText/notes'
import { TERRITORY_LIMITS } from '@/features/territories/lib/shared/territoryRecords'
import type { NoteFields } from '@/types/richText'

export type DoorDoNotCallDraft = {
  title: string
  needsDescription: boolean
  description: string
  onChangeDescription: (value: string) => void
  note: NoteFields
  onChangeNote: (note: NoteUpdate) => void
  onEditNote?: () => void
  canSave: boolean
  pinned: boolean
  onSave: () => void
  onBack: () => void
}

export default function DoorDoNotCallForm({
  draft,
}: {
  draft: DoorDoNotCallDraft
}) {
  const theme = useTheme()
  const filled = hasNote(draft.note)
  const wide = {
    minHeight: 50,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: theme.numbers.borderRadiusMd,
    borderCurve: 'continuous' as const,
  }

  return (
    <View testID='door-dnc-form' style={{ gap: 10, paddingTop: 8 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <LucideIcon icon={BanIcon} size={13} color={theme.colors.error} />
            <Text
              style={{
                fontFamily: theme.fonts.bold,
                fontSize: theme.fontSize('xs'),
                color: theme.colors.error,
                textTransform: 'uppercase',
              }}
            >
              {i18n.t('territories.outcome.doNotCall')}
            </Text>
          </View>
          <Text
            numberOfLines={2}
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('lg'),
            }}
          >
            {draft.title}
          </Text>
        </View>
        <IconButton
          frame
          icon={XIcon}
          size={18}
          color={theme.colors.textAlt}
          onPress={draft.onBack}
          accessibilityLabel={i18n.t('close')}
          testID='door-dnc-close'
          style={{ marginEnd: -10 }}
        />
      </View>

      {draft.needsDescription && (
        <TextInput
          value={draft.description}
          onChangeText={draft.onChangeDescription}
          placeholder={i18n.t('territories.describeDoor_placeholder')}
          accessibilityLabel={i18n.t('territories.describeDoor')}
          returnKeyType='next'
          textAlign='start'
          autoFocus
          maxLength={80}
          style={{ borderWidth: 1, borderColor: theme.colors.border }}
          testID='door-description'
        />
      )}

      {draft.onEditNote ? (
        <Button
          noTransform
          onPress={draft.onEditNote}
          accessibilityRole='button'
          accessibilityLabel={i18n.t('territories.doNotCallNote')}
          accessibilityValue={{
            text:
              (filled && getNoteText(draft.note)) ||
              i18n.t('territories.doNotCallNotePlaceholder'),
          }}
          accessibilityHint={i18n.t('richText_editHint')}
          testID='door-dnc-note'
          style={{
            minHeight: 54,
            flexDirection: 'row',
            alignItems: filled ? 'flex-start' : 'center',
            gap: 8,
            borderRadius: theme.numbers.borderRadiusMd,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.background,
            paddingHorizontal: 14,
            paddingVertical: 12,
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            {filled ? (
              <RichNote
                note={draft.note}
                numberOfLines={3}
                interactive={false}
                linkCards={false}
                thumbnails
                style={{ color: theme.colors.text }}
              />
            ) : (
              <Text style={{ color: theme.colors.textAlt }}>
                {i18n.t('territories.doNotCallNotePlaceholder')}
              </Text>
            )}
          </View>
          <LucideIcon
            icon={Maximize2Icon}
            size={14}
            color={theme.colors.textAlt}
            style={filled ? { marginTop: 3 } : undefined}
          />
        </Button>
      ) : (
        <TextInput
          value={draft.note.note ?? ''}
          onChangeText={(value) =>
            draft.onChangeNote({
              note: value || undefined,
              noteDoc: undefined,
            })
          }
          onSubmitEditing={() => draft.canSave && draft.onSave()}
          placeholder={i18n.t('territories.doNotCallNotePlaceholder')}
          accessibilityLabel={i18n.t('territories.doNotCallNote')}
          returnKeyType='done'
          textAlign='start'
          maxLength={TERRITORY_LIMITS.note}
          style={{ borderWidth: 1, borderColor: theme.colors.border }}
          testID='door-dnc-note'
        />
      )}

      <Text
        style={{
          color: theme.colors.textAlt,
          fontSize: theme.fontSize('sm'),
        }}
      >
        {i18n.t(
          draft.needsDescription
            ? draft.pinned
              ? 'territories.describeDoor_hintPinned'
              : 'territories.describeDoor_hint'
            : 'territories.doNotCallConfirm_description'
        )}
      </Text>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button
          onPress={draft.onBack}
          testID='door-description-back'
          style={{
            ...wide,
            paddingHorizontal: 22,
            backgroundColor: theme.colors.backgroundLighter,
          }}
        >
          <Text style={{ fontFamily: theme.fonts.semiBold }}>
            {i18n.t('cancel')}
          </Text>
        </Button>
        <Button
          submitShortcut
          onPress={draft.onSave}
          disabled={!draft.canSave}
          testID='door-description-save'
          style={{
            ...wide,
            flex: 1,
            opacity: draft.canSave ? 1 : 0.5,
            borderWidth: 1.5,
            borderColor: theme.colors.error,
            backgroundColor: `${theme.colors.error}22`,
          }}
        >
          <Text style={{ fontFamily: theme.fonts.bold }}>
            {i18n.t('territories.describeDoor_save')}
          </Text>
        </Button>
      </View>
    </View>
  )
}
