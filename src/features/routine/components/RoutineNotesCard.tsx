import { Fragment, useState } from 'react'
import { View } from 'react-native'
import {
  CircleCheck as CircleCheckIcon,
  NotebookPen as NotebookPenIcon,
  Plus as PlusIcon,
} from 'lucide-react-native'
import RichNote from '@/components/RichNote'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerTooltip from '@/components/ui/PointerTooltip'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { getNoteText } from '@/lib/richText/notes'
import {
  entriesById,
  routineEntryId,
  type RoutineSettings,
} from '@/lib/routine/habits'
import type { RoutineEntry, RoutineHabit, RoutineNote } from '@/types/routine'
import RoutineOutlineButton from '@/features/routine/components/RoutineOutlineButton'
import { routineOccurrenceHeading } from '@/features/routine/lib/noteLabels'

const PAST_PAGE = 5

function NoteRow({
  habit,
  note,
  today,
  settings,
  entryDay,
  onPress,
}: {
  habit: RoutineHabit
  note: RoutineNote
  today: string
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
  entryDay: string | null
  onPress: () => void
}) {
  const theme = useTheme()
  const heading = routineOccurrenceHeading({
    habit,
    day: entryDay ?? note.on,
    today,
    settings,
    hasEntry: entryDay !== null,
  })
  const preview = getNoteText(note)
  return (
    <Button
      onPress={onPress}
      accessibilityRole='button'
      accessibilityLabel={[heading, preview].filter(Boolean).join(', ')}
      accessibilityHint={i18n.t('routine.notes.edit')}
      testID={`routine-note-${note.on}`}
      style={{
        minHeight: MIN_TOUCH_TARGET + 8,
        paddingHorizontal: 20,
        paddingVertical: 10,
        gap: 4,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text
          style={{
            fontSize: theme.fontSize('sm'),
            fontFamily: theme.fonts.semiBold,
            color: theme.colors.text,
          }}
        >
          {heading}
        </Text>
        {entryDay !== null ? (
          <LucideIcon
            icon={CircleCheckIcon}
            size={14}
            color={theme.colors.accent}
          />
        ) : null}
      </View>
      <RichNote
        note={note}
        numberOfLines={2}
        interactive={false}
        linkCards={false}
        thumbnails
        style={{
          fontSize: theme.fontSize('sm'),
          color: theme.colors.textAlt,
        }}
      />
    </Button>
  )
}

function GroupLabel({ title, spaced }: { title: string; spaced?: boolean }) {
  const theme = useTheme()
  return (
    <Text
      style={{
        fontSize: theme.fontSize('xs'),
        fontFamily: theme.fonts.semiBold,
        color: theme.colors.textAlt,
        paddingHorizontal: 20,
        paddingTop: spaced ? 10 : 4,
        paddingBottom: 2,
      }}
    >
      {title}
    </Text>
  )
}

export default function RoutineNotesCard({
  habit,
  settings,
  entries,
  upcoming,
  past,
  today,
  onOpenNote,
  onBrowse,
}: {
  habit: RoutineHabit
  settings: Pick<RoutineSettings, 'meetingDays' | 'worshipDay'>
  entries: readonly RoutineEntry[]
  upcoming: readonly RoutineNote[]
  past: readonly RoutineNote[]
  today: string
  onOpenNote: (day: string, options?: { hasEntry?: boolean }) => void
  onBrowse: () => void
}) {
  const theme = useTheme()
  const [pastShown, setPastShown] = useState(PAST_PAGE)
  const entryMap = entriesById(entries)

  if (upcoming.length === 0 && past.length === 0) {
    return (
      <Card
        style={{
          paddingHorizontal: 0,
          paddingVertical: 6,
          gap: 0,
          overflow: 'hidden',
        }}
      >
        <Button
          onPress={onBrowse}
          accessibilityRole='button'
          accessibilityLabel={`${i18n.t('routine.notes.title')}, ${i18n.t('routine.notes.browse')}`}
          testID='routine-notes-browse'
          style={{
            minHeight: MIN_TOUCH_TARGET + 8,
            paddingHorizontal: 20,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <LucideIcon
            icon={NotebookPenIcon}
            size={18}
            color={theme.colors.textAlt}
          />
          <Text
            style={{
              flex: 1,
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
            }}
          >
            {i18n.t('routine.notes.title')}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('routine.notes.browse')}
          </Text>
          <LucideIcon
            icon={ChevronForwardIcon}
            size={16}
            color={theme.colors.textAlt}
          />
        </Button>
      </Card>
    )
  }

  const visiblePast = past.slice(0, pastShown)

  return (
    <Card
      style={{
        paddingHorizontal: 0,
        paddingTop: 10,
        paddingBottom: 12,
        gap: 0,
        overflow: 'hidden',
      }}
      testID='routine-notes-card'
    >
      <View
        style={{
          paddingStart: 20,
          paddingEnd: 8,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Text
          accessibilityRole='header'
          style={{
            fontSize: theme.fontSize('lg'),
            fontFamily: theme.fonts.semiBold,
          }}
        >
          {i18n.t('routine.notes.title')}
        </Text>
        <PointerTooltip label={i18n.t('routine.notes.addForDate')}>
          <IconButton
            icon={PlusIcon}
            size={20}
            color={theme.colors.textAlt}
            onPress={onBrowse}
            accessibilityLabel={i18n.t('routine.notes.addForDate')}
            testID='routine-notes-browse'
            style={{
              width: MIN_TOUCH_TARGET,
              height: MIN_TOUCH_TARGET,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          />
        </PointerTooltip>
      </View>

      {upcoming.length > 0 ? (
        <View>
          <GroupLabel title={i18n.t('routine.notes.upcoming')} />
          {upcoming.map((note, index) => (
            <Fragment key={note.id}>
              {index > 0 ? (
                <View
                  style={{
                    height: 1,
                    marginHorizontal: 20,
                    backgroundColor: theme.colors.border,
                  }}
                />
              ) : null}
              <NoteRow
                habit={habit}
                note={note}
                today={today}
                settings={settings}
                entryDay={null}
                onPress={() => onOpenNote(note.on)}
              />
            </Fragment>
          ))}
        </View>
      ) : null}

      {visiblePast.length > 0 ? (
        <View>
          <GroupLabel
            title={i18n.t('routine.notes.past')}
            spaced={upcoming.length > 0}
          />
          {visiblePast.map((note, index) => {
            const entry = entryMap.get(routineEntryId(habit, note.on))
            const entryDay = entry ? entry.on : null
            return (
              <Fragment key={note.id}>
                {index > 0 ? (
                  <View
                    style={{
                      height: 1,
                      marginHorizontal: 20,
                      backgroundColor: theme.colors.border,
                    }}
                  />
                ) : null}
                <NoteRow
                  habit={habit}
                  note={note}
                  today={today}
                  settings={settings}
                  entryDay={entryDay}
                  onPress={() =>
                    onOpenNote(entryDay ?? note.on, {
                      hasEntry: entryDay !== null,
                    })
                  }
                />
              </Fragment>
            )
          })}
          {past.length > pastShown ? (
            <View style={{ paddingHorizontal: 20, paddingTop: 8 }}>
              <RoutineOutlineButton
                label={i18n.t('routine.notes.showEarlier')}
                onPress={() => setPastShown(pastShown + PAST_PAGE)}
                testID='routine-notes-more'
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  )
}
