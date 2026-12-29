import { Fragment, useRef, useState } from 'react'
import { View } from 'react-native'
import moment from 'moment'
import {
  CircleCheck as CircleCheckIcon,
  NotebookPen as NotebookPenIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import DateTimePicker from '@/components/ui/DateTimePicker'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import Section from '@/components/ui/inputs/Section'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import SegmentedControl from '@/components/ui/SegmentedControl'
import Sheet from '@/components/ui/Sheet'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { addDays, localDayKey } from '@/lib/dayKeys'
import i18n from '@/lib/locales'
import { getNoteText, hasNote } from '@/lib/richText/notes'
import {
  entriesById,
  routineEntryId,
  type RoutineSettings,
} from '@/lib/routine/habits'
import { habitLabel } from '@/lib/routine/labels'
import {
  noteFor,
  notesById,
  occurrenceDay,
  pastOccurrences,
  upcomingOccurrences,
} from '@/lib/routine/notes'
import {
  isWeeklyHabit,
  type RoutineEntry,
  type RoutineHabit,
  type RoutineNote,
} from '@/types/routine'
import { routineOccurrenceHeading } from '@/features/routine/lib/noteLabels'

type Tab = 'upcoming' | 'past'

const dateOf = (day: string): Date => moment(day, 'YYYY-MM-DD').toDate()

export default function RoutineNotesSheet({
  open,
  onClose,
  habit,
  settings,
  entries,
  notes,
  today,
  onSelectDay,
}: {
  open: boolean
  onClose: () => void
  habit: RoutineHabit
  settings: Pick<
    RoutineSettings,
    'meetingDays' | 'worshipDay' | 'personalStudyGoal'
  >
  entries: readonly RoutineEntry[]
  notes: readonly RoutineNote[]
  today: string
  onSelectDay: (day: string, options?: { hasEntry?: boolean }) => void
}) {
  const theme = useTheme()
  const [tab, setTab] = useState<Tab>('upcoming')
  const [customUpcoming, setCustomUpcoming] = useState(() =>
    addDays(today, isWeeklyHabit(habit) ? 63 : 14)
  )
  const [customPast, setCustomPast] = useState(() =>
    addDays(today, isWeeklyHabit(habit) ? -63 : -14)
  )
  const pendingRef = useRef<{ day: string; hasEntry?: boolean } | null>(null)

  const entryMap = entriesById(entries)
  const noteMap = notesById(notes)
  const upcoming = upcomingOccurrences(habit, settings, today)
  const past = pastOccurrences(habit, settings, entries, notes, today)
  const list = tab === 'upcoming' ? upcoming : past

  const pick = (day: string, hasEntry?: boolean) => {
    pendingRef.current = { day, hasEntry }
    onClose()
  }

  const rawCustom = tab === 'upcoming' ? customUpcoming : customPast
  const customEntry = entryMap.get(routineEntryId(habit, rawCustom))
  const customHasEntry = tab === 'past' && !!customEntry
  const resolvedCustom = customHasEntry
    ? customEntry.on
    : occurrenceDay(habit, rawCustom, settings)
  const customNote = noteFor(noteMap, habit, resolvedCustom)
  const customFilled = !!customNote && hasNote(customNote)
  const customPreview = customFilled ? getNoteText(customNote) : ''

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && onClose()}
      onClosed={() => {
        const pending = pendingRef.current
        pendingRef.current = null
        if (pending) onSelectDay(pending.day, { hasEntry: pending.hasEntry })
      }}
      snapPoints={[{ fraction: 0.85 }]}
    >
      <Sheet.ScrollView
        contentContainerStyle={{ padding: 20, paddingBottom: 36, gap: 16 }}
        testID='routine-notes-sheet'
      >
        <Text
          accessibilityRole='header'
          style={{
            fontSize: theme.fontSize('xl'),
            fontFamily: theme.fonts.semiBold,
          }}
        >
          {habitLabel(habit)}
        </Text>

        <SegmentedControl<Tab>
          variant='pill'
          value={tab}
          onChange={setTab}
          options={[
            {
              key: 'upcoming',
              label: i18n.t('routine.notes.upcoming'),
              testID: 'routine-notes-tab-upcoming',
            },
            {
              key: 'past',
              label: i18n.t('routine.notes.past'),
              testID: 'routine-notes-tab-past',
            },
          ]}
        />

        <Section animateRows={false}>
          {list.map((day, index) => {
            const entry = entryMap.get(routineEntryId(habit, day))
            const hasEntry = tab === 'past' && !!entry
            const existing = noteFor(noteMap, habit, day)
            const filled = !!existing && hasNote(existing)
            const preview = filled ? getNoteText(existing) : ''
            const heading = routineOccurrenceHeading({
              habit,
              day,
              today,
              settings,
              hasEntry,
            })
            return (
              <Fragment key={day}>
                {index > 0 ? (
                  <View
                    style={{
                      height: 1,
                      marginHorizontal: 16,
                      backgroundColor: theme.colors.border,
                    }}
                  />
                ) : null}
                <Button
                  onPress={() => pick(day, hasEntry)}
                  accessibilityRole='button'
                  accessibilityLabel={[heading, preview]
                    .filter(Boolean)
                    .join(', ')}
                  accessibilityHint={i18n.t(
                    filled ? 'routine.notes.edit' : 'routine.notes.add'
                  )}
                  testID={`routine-occurrence-${day}`}
                  style={{
                    minHeight: MIN_TOUCH_TARGET + 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: theme.fontSize('md'),
                          fontFamily: theme.fonts.semiBold,
                          color: theme.colors.text,
                        }}
                      >
                        {heading}
                      </Text>
                      {hasEntry ? (
                        <LucideIcon
                          icon={CircleCheckIcon}
                          size={14}
                          color={theme.colors.accent}
                        />
                      ) : null}
                    </View>
                    {preview ? (
                      <Text
                        numberOfLines={1}
                        style={{
                          fontSize: theme.fontSize('sm'),
                          color: theme.colors.textAlt,
                        }}
                      >
                        {preview}
                      </Text>
                    ) : null}
                  </View>
                  <LucideIcon
                    icon={filled ? NotebookPenIcon : ChevronForwardIcon}
                    size={16}
                    color={filled ? theme.colors.accent : theme.colors.textAlt}
                  />
                </Button>
              </Fragment>
            )
          })}
        </Section>

        <Section animateRows={false}>
          <InputRowContainer label={i18n.t('routine.notes.otherDate')}>
            <View style={{ flex: 1, alignItems: 'flex-end' }}>
              <DateTimePicker
                value={dateOf(rawCustom)}
                minimumDate={
                  tab === 'upcoming' ? dateOf(addDays(today, 1)) : undefined
                }
                maximumDate={
                  tab === 'past' ? dateOf(addDays(today, -1)) : undefined
                }
                onChange={(_event, date) => {
                  if (!date) return
                  const key = localDayKey(date)
                  if (tab === 'upcoming') setCustomUpcoming(key)
                  else setCustomPast(key)
                }}
                iOSMode='date'
                testID='routine-notes-date-picker'
              />
            </View>
          </InputRowContainer>
          <Button
            onPress={() => pick(resolvedCustom, customHasEntry)}
            accessibilityRole='button'
            testID='routine-notes-open-custom'
            style={{
              minHeight: MIN_TOUCH_TARGET + 12,
              paddingHorizontal: 16,
              paddingVertical: 12,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                style={{
                  fontSize: theme.fontSize('md'),
                  fontFamily: theme.fonts.semiBold,
                  color: theme.colors.text,
                }}
              >
                {routineOccurrenceHeading({
                  habit,
                  day: resolvedCustom,
                  today,
                  settings,
                  hasEntry: customHasEntry,
                })}
              </Text>
              {customPreview ? (
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.textAlt,
                  }}
                >
                  {customPreview}
                </Text>
              ) : null}
            </View>
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.accent,
              }}
            >
              {i18n.t(
                customFilled ? 'routine.notes.edit' : 'routine.notes.add'
              )}
            </Text>
            <LucideIcon
              icon={ChevronForwardIcon}
              size={16}
              color={theme.colors.accent}
            />
          </Button>
        </Section>
      </Sheet.ScrollView>
    </Sheet>
  )
}
