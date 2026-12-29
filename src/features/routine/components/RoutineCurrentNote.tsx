import { View } from 'react-native'
import {
  NotebookPen as NotebookPenIcon,
  Pencil as PencilIcon,
} from 'lucide-react-native'
import RichNote from '@/components/RichNote'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerTooltip from '@/components/ui/PointerTooltip'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { hasNote, type NoteUpdate } from '@/lib/richText/notes'
import type { RoutineNote } from '@/types/routine'

export default function RoutineCurrentNote({
  note,
  onEdit,
  onChange,
  testID = 'routine-current-note',
}: {
  note: RoutineNote | null | undefined
  onEdit: () => void
  onChange: (update: NoteUpdate) => void
  testID?: string
}) {
  const theme = useTheme()
  const filled = !!note && hasNote(note)

  return (
    <View>
      <View
        style={{
          height: 1,
          marginHorizontal: 20,
          backgroundColor: theme.colors.border,
        }}
      />
      {filled ? (
        <View
          testID={testID}
          style={{
            paddingStart: 20,
            paddingEnd: 8,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'flex-start',
            gap: 4,
          }}
        >
          <View
            style={{ flex: 1, minWidth: 0, paddingTop: 10, paddingBottom: 4 }}
          >
            <RichNote
              note={note}
              onChange={onChange}
              style={{
                fontSize: theme.fontSize('md'),
                color: theme.colors.text,
              }}
            />
          </View>
          <PointerTooltip label={i18n.t('routine.notes.edit')}>
            <IconButton
              icon={PencilIcon}
              size={16}
              color={theme.colors.textAlt}
              onPress={onEdit}
              accessibilityLabel={i18n.t('routine.notes.edit')}
              testID={`${testID}-edit`}
              style={{
                width: MIN_TOUCH_TARGET,
                height: MIN_TOUCH_TARGET,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            />
          </PointerTooltip>
        </View>
      ) : (
        <Button
          onPress={onEdit}
          accessibilityRole='button'
          accessibilityLabel={i18n.t('routine.notes.add')}
          testID={`${testID}-add`}
          style={{
            minHeight: MIN_TOUCH_TARGET,
            paddingHorizontal: 20,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <LucideIcon
            icon={NotebookPenIcon}
            size={16}
            color={theme.colors.textAlt}
          />
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('routine.notes.add')}
          </Text>
        </Button>
      )}
    </View>
  )
}
