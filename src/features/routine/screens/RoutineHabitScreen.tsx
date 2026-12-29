import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import Card from '@/components/ui/Card'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Wrapper from '@/components/ui/layout/Wrapper'
import i18n from '@/lib/locales'
import type { NoteUpdate } from '@/lib/richText/notes'
import { entriesById, isChecked } from '@/lib/routine/habits'
import { habitLabel } from '@/lib/routine/labels'
import { occurrenceDay, partitionHabitNotes } from '@/lib/routine/notes'
import useRoutine from '@/stores/routine'
import type { RootStackParamList } from '@/types/rootStack'
import { isRoutineHabit, isWeeklyHabit } from '@/types/routine'
import ReadingPlanBlock from '@/features/routine/components/ReadingPlanBlock'
import RoutineCurrentNote from '@/features/routine/components/RoutineCurrentNote'
import RoutineHabitHistory from '@/features/routine/components/RoutineHabitHistory'
import RoutineHabitRow from '@/features/routine/components/RoutineHabitRow'
import RoutineNotesCard from '@/features/routine/components/RoutineNotesCard'
import RoutineNotesSheet from '@/features/routine/components/RoutineNotesSheet'
import RoutineOutlineButton from '@/features/routine/components/RoutineOutlineButton'
import useOpenRoutineNote from '@/features/routine/hooks/useOpenRoutineNote'
import useRoutineToday from '@/features/routine/hooks/useRoutineToday'
import {
  markPortionRead,
  toggleHabit,
  unmarkPortionRead,
} from '@/features/routine/lib/checkHabit'
import { itemDetail } from '@/features/routine/lib/itemDetail'

type Props = NativeStackScreenProps<RootStackParamList, 'RoutineHabit'>

export default function RoutineHabitScreen({ route, navigation }: Props) {
  const routine = useRoutineToday()
  const { today, settings, entries, notes, plan } = routine
  const [notesSheetOpen, setNotesSheetOpen] = useState(false)
  const openNote = useOpenRoutineNote({ today, settings })
  const habit = route.params?.habit

  if (!isRoutineHabit(habit)) return null

  const label = habitLabel(habit)
  const done = isChecked(entriesById(entries), habit, today)
  const reading = habit === 'bibleReading'
  const { current, upcoming, past } = partitionHabitNotes(habit, notes, today)
  const currentDay = occurrenceDay(habit, today, settings)
  const openHabitNote = (day: string, options?: { hasEntry?: boolean }) =>
    openNote(habit, day, options)
  const updateCurrentNote = (update: NoteUpdate) =>
    useRoutine.getState().setNote(habit, currentDay, update)

  return (
    <Wrapper insets='bottom'>
      <ScrollView testID={`routine-habit-screen-${habit}`}>
        <ContentColumn style={{ padding: 16, paddingBottom: 48, gap: 16 }}>
          <Card
            style={{
              paddingHorizontal: 0,
              paddingVertical: 0,
              gap: 0,
              overflow: 'hidden',
            }}
          >
            {reading && plan ? (
              <ReadingPlanBlock
                plan={plan}
                entries={entries}
                notes={notes}
                currentNote={current}
                today={today}
                onRead={(portion) => markPortionRead(today, portion)}
                onUnread={(portion, day) => unmarkPortionRead(day, portion)}
                onChoosePlan={() => navigation.navigate('RoutineSettings')}
                onOpenNote={openHabitNote}
                onUpdateCurrentNote={updateCurrentNote}
              />
            ) : (
              <View style={{ paddingTop: 8, paddingBottom: 6 }}>
                <RoutineHabitRow
                  testID='routine-habit-today'
                  label={i18n.t(
                    isWeeklyHabit(habit) ? 'routine.screen.thisWeek' : 'today'
                  )}
                  detail={itemDetail({
                    habit,
                    done,
                    settings,
                    entries,
                    today,
                    studies: routine.studiesThisWeek,
                    plan,
                  })}
                  done={done}
                  onToggle={() =>
                    toggleHabit({ habit, day: today, today, done })
                  }
                />
                {reading ? (
                  <View
                    style={{
                      paddingHorizontal: 20,
                      paddingTop: 8,
                      paddingBottom: 12,
                    }}
                  >
                    <RoutineOutlineButton
                      label={i18n.t('routine.screen.startPlan')}
                      onPress={() => navigation.navigate('RoutineSettings')}
                      testID='routine-start-plan'
                    />
                  </View>
                ) : null}
                <RoutineCurrentNote
                  note={current}
                  onEdit={() => openHabitNote(today)}
                  onChange={updateCurrentNote}
                />
              </View>
            )}
          </Card>
          <RoutineHabitHistory
            habit={habit}
            label={label}
            settings={settings}
            entries={entries}
            notes={notes}
            today={today}
            onToggle={(day, isDone) =>
              toggleHabit({ habit, day, today, done: isDone })
            }
            onOpenNote={openHabitNote}
          />
          <RoutineNotesCard
            habit={habit}
            settings={settings}
            entries={entries}
            upcoming={upcoming}
            past={past}
            today={today}
            onOpenNote={openHabitNote}
            onBrowse={() => setNotesSheetOpen(true)}
          />
        </ContentColumn>
      </ScrollView>
      <RoutineNotesSheet
        open={notesSheetOpen}
        onClose={() => setNotesSheetOpen(false)}
        habit={habit}
        settings={settings}
        entries={entries}
        notes={notes}
        today={today}
        onSelectDay={openHabitNote}
      />
    </Wrapper>
  )
}
