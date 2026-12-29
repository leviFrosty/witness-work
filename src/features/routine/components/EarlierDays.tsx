import moment from 'moment'
import { View } from 'react-native'
import ContextMenu from '@/components/ui/ContextMenu'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { formatDate } from '@/lib/dates'
import { addDays } from '@/lib/dayKeys'
import i18n from '@/lib/locales'
import { hasNote } from '@/lib/richText/notes'
import {
  earliestBackfillDay,
  entriesById,
  routineEntryId,
  type RoutineSettings,
} from '@/lib/routine/habits'
import { noteFor, notesById, occurrenceDay } from '@/lib/routine/notes'
import {
  isWeeklyHabit,
  type RoutineEntry,
  type RoutineHabit,
  type RoutineNote,
} from '@/types/routine'

export const earlierDays = (today: string): string[] => {
  const days: string[] = []
  for (
    let day = earliestBackfillDay(today);
    day <= today;
    day = addDays(day, 1)
  )
    days.push(day)
  return days
}

export default function EarlierDays({
  habit,
  label,
  settings,
  entries,
  notes,
  today,
  onToggle,
  onOpenNote,
}: {
  habit: RoutineHabit
  label: string
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
  entries: readonly RoutineEntry[]
  notes: readonly RoutineNote[]
  today: string
  onToggle: (day: string, done: boolean) => void
  onOpenNote: (day: string, options?: { hasEntry?: boolean }) => void
}) {
  const theme = useTheme()
  const byId = entriesById(entries)
  const noteMap = notesById(notes)
  return (
    <View style={{ gap: 8 }}>
      <Text
        style={{
          fontSize: theme.fontSize('sm'),
          fontFamily: theme.fonts.semiBold,
          color: theme.colors.textAlt,
        }}
      >
        {i18n.t('routine.screen.earlierDays')}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {earlierDays(today).map((day) => {
          const entry = byId.get(routineEntryId(habit, day))
          const done = entry?.on === day
          const note = noteFor(noteMap, habit, day)
          const periodHasNote = !!note && hasNote(note)
          const showDot =
            periodHasNote &&
            (!isWeeklyHabit(habit) ||
              day === (entry?.on ?? occurrenceDay(habit, day, settings)))
          const date = moment(day, 'YYYY-MM-DD')
          const baseLabel = i18n.t('routine.screen.earlierDayA11y', {
            habit: label,
            date: formatDate(date),
          })
          return (
            <ContextMenu
              key={day}
              deferHost
              onPress={() => onToggle(day, done)}
              accessibilityRole='checkbox'
              accessibilityState={{ checked: done }}
              accessibilityLabel={
                showDot
                  ? `${baseLabel}, ${i18n.t('routine.notes.hasNoteA11y')}`
                  : baseLabel
              }
              pointerEffect='highlight'
              hoverRadius={theme.numbers.borderRadiusMd}
              testID={`routine-earlier-${habit}-${day}`}
              actions={[
                [
                  {
                    id: 'toggle',
                    title: i18n.t(
                      done ? 'routine.notes.uncheck' : 'routine.notes.checkOff'
                    ),
                    systemImage: done ? 'circle' : 'checkmark.circle',
                    onPress: () => onToggle(day, done),
                  },
                  {
                    id: 'note',
                    title: i18n.t(
                      periodHasNote ? 'routine.notes.edit' : 'routine.notes.add'
                    ),
                    systemImage: 'note.text',
                    onPress: () =>
                      onOpenNote(entry?.on ?? day, {
                        hasEntry: !!entry,
                      }),
                  },
                ],
              ]}
            >
              <View
                style={{
                  minWidth: MIN_TOUCH_TARGET,
                  minHeight: MIN_TOUCH_TARGET + 6,
                  paddingHorizontal: 6,
                  borderRadius: theme.numbers.borderRadiusMd,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderWidth: 1,
                  borderColor: done ? theme.colors.accent : theme.colors.border,
                  backgroundColor: done
                    ? theme.colors.accentTranslucent
                    : 'transparent',
                }}
              >
                <Text
                  style={{
                    fontSize: theme.fontSize('xs'),
                    color: theme.colors.textAlt,
                  }}
                >
                  {date.format('dd')}
                </Text>
                <Text
                  style={{
                    fontSize: theme.fontSize('sm'),
                    fontFamily: theme.fonts.semiBold,
                    color: done ? theme.colors.accent : theme.colors.text,
                  }}
                >
                  {date.format('D')}
                </Text>
                {showDot ? (
                  <View
                    style={{
                      position: 'absolute',
                      bottom: 4,
                      width: 4,
                      height: 4,
                      borderRadius: 2,
                      backgroundColor: done
                        ? theme.colors.accent
                        : theme.colors.textAlt,
                    }}
                  />
                ) : null}
              </View>
            </ContextMenu>
          )
        })}
      </View>
    </View>
  )
}
