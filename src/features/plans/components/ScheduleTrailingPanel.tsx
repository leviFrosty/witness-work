import { useRef, useState } from 'react'
import { Check as CheckIcon, Plus as PlusIcon } from 'lucide-react-native'
import { ScrollView, View } from 'react-native'
import HeaderPillButton from '@/components/ui/HeaderPillButton'
import Text from '@/components/ui/MyText'
import useReorderScroller from '@/components/ui/reorderable/useReorderScroller'
import useTheme from '@/contexts/theme'
import { formatDisplay } from '@/lib/dates'
import i18n from '@/lib/locales'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import type { TimeEntry } from '@/types/timeEntry'
import ScheduleDayInspector from '@/features/plans/components/ScheduleDayInspector'
import ScheduleOverviewGrid from '@/features/plans/components/cards/ScheduleOverviewGrid'
import {
  type ScheduleFocusStore,
  useScheduleFocus,
} from '@/features/plans/hooks/useScheduleCalendar'
import useScheduleCardEditing from '@/features/plans/hooks/useScheduleCardEditing'

export default function ScheduleTrailingPanel({
  selectedDate,
  selectedMonthReports,
  focusStore,
  editableGoal,
  onEditGoal,
  onSelectDate,
  bottomInset,
}: {
  selectedDate: Date
  selectedMonthReports: TimeEntry[]
  focusStore: ScheduleFocusStore
  editableGoal: (month: CalendarMonth) => boolean
  onEditGoal: (month: CalendarMonth) => void
  onSelectDate: (date: Date) => void
  bottomInset: number
}) {
  const theme = useTheme()
  const focused = useScheduleFocus(focusStore, (f) => f.month)
  const editing = useScheduleCardEditing()
  const [dragging, setDragging] = useState(false)
  const scrollRef = useRef<ScrollView>(null)
  const scroll = useReorderScroller(scrollRef)

  return (
    <View ref={scroll.frameRef} collapsable={false} style={{ flex: 1 }}>
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        scrollEnabled={!dragging}
        scrollsToTop={false}
        scrollEventThrottle={16}
        contentContainerStyle={{ gap: 16, paddingBottom: bottomInset }}
        {...scroll.props}
      >
        <ScheduleDayInspector
          date={selectedDate}
          reports={selectedMonthReports}
        />
        <View style={{ gap: 12 }}>
          {editing.editing ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <Text
                accessibilityRole='header'
                numberOfLines={1}
                style={{
                  flexShrink: 1,
                  fontSize: theme.fontSize('lg'),
                  fontFamily: theme.fonts.bold,
                }}
              >
                {formatDisplay(
                  { year: focused.year, month: focused.month, day: 1 },
                  'MMMM YYYY'
                )}
              </Text>
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              >
                <HeaderPillButton
                  icon={PlusIcon}
                  label={i18n.t('progressCards.addCards')}
                  onPress={() => editing.setAdding(true)}
                  compact
                />
                <HeaderPillButton
                  icon={CheckIcon}
                  label={i18n.t('done')}
                  onPress={editing.finish}
                />
              </View>
            </View>
          ) : null}
          <ScheduleOverviewGrid
            month={focused.month}
            year={focused.year}
            editing={editing.editing}
            onStartEditing={editing.start}
            onFinishEditing={editing.finish}
            adding={editing.adding}
            onAddingChange={editing.setAdding}
            scroller={scroll.scroller}
            onDragChange={setDragging}
            onEditGoal={
              editableGoal(focused) ? () => onEditGoal(focused) : undefined
            }
            onSelectDate={onSelectDate}
          />
        </View>
      </ScrollView>
    </View>
  )
}
