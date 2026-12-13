import { type ReactNode, type RefObject, useRef, useState } from 'react'
import { Check as CheckIcon, Plus as PlusIcon } from 'lucide-react-native'
import { ScrollView, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import AnchoredPopover, {
  type ResolveAnchorPosition,
} from '@/components/ui/AnchoredPopover'
import HeaderPillButton from '@/components/ui/HeaderPillButton'
import Text from '@/components/ui/MyText'
import useReorderScroller from '@/components/ui/reorderable/useReorderScroller'
import useTheme from '@/contexts/theme'
import { formatDisplay } from '@/lib/dates'
import i18n from '@/lib/locales'
import type { CalendarMonth } from '@/lib/monthlyGoals'
import ScheduleOverviewGrid from '@/features/plans/components/cards/ScheduleOverviewGrid'
import useScheduleCardEditing from '@/features/plans/hooks/useScheduleCardEditing'

const MARGIN = 12

export default function MonthOverviewPopover({
  month,
  onEditGoal,
  onSelectDate,
  renderTrigger,
}: {
  month: CalendarMonth
  onEditGoal?: () => void
  onSelectDate?: (date: Date) => void
  renderTrigger: (props: {
    onPress: () => void
    expanded: boolean
    anchorRef: RefObject<View | null>
  }) => ReactNode
}) {
  const theme = useTheme()
  const { width } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const editing = useScheduleCardEditing()
  const [dragging, setDragging] = useState(false)
  const scrollRef = useRef<ScrollView>(null)
  const scroll = useReorderScroller(scrollRef)

  const resolvePosition: ResolveAnchorPosition = ({
    anchor,
    windowWidth,
    windowHeight,
    contentWidth,
  }) => {
    const top = anchor.y + anchor.height + 8
    return {
      top,
      left: Math.min(
        Math.max(MARGIN, anchor.x),
        windowWidth - contentWidth - MARGIN
      ),
      maxHeight: windowHeight - top - Math.max(insets.bottom, MARGIN),
    }
  }

  return (
    <AnchoredPopover
      presentation='portal'
      scrollable={false}
      contentWidth={Math.min(width - MARGIN * 2, 440)}
      resolvePosition={resolvePosition}
      contentStyle={{
        backgroundColor: theme.colors.backgroundLighter,
      }}
      onBackdropPress={editing.editing ? editing.finish : undefined}
      onOpenChange={(open) => {
        if (!open) {
          setDragging(false)
          editing.finish()
        }
      }}
      renderTrigger={renderTrigger}
    >
      {({ closeThen }) => (
        <View style={{ flexShrink: 1 }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingHorizontal: 16,
              paddingTop: 16,
              paddingBottom: 12,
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
                { year: month.year, month: month.month, day: 1 },
                'MMMM YYYY'
              )}
            </Text>
            {editing.editing ? (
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
            ) : null}
          </View>
          <View
            ref={scroll.frameRef}
            collapsable={false}
            style={{ flexShrink: 1 }}
          >
            <ScrollView
              ref={scrollRef}
              scrollEnabled={!dragging}
              showsVerticalScrollIndicator
              scrollEventThrottle={16}
              contentContainerStyle={{
                paddingHorizontal: 16,
                paddingBottom: 16,
              }}
              {...scroll.props}
            >
              <ScheduleOverviewGrid
                month={month.month}
                year={month.year}
                editing={editing.editing}
                onStartEditing={editing.start}
                onFinishEditing={editing.finish}
                adding={editing.adding}
                onAddingChange={editing.setAdding}
                scroller={scroll.scroller}
                onDragChange={setDragging}
                onEditGoal={
                  onEditGoal ? () => closeThen(onEditGoal) : undefined
                }
                onSelectDate={
                  onSelectDate
                    ? (date) => closeThen(() => onSelectDate(date))
                    : undefined
                }
              />
            </ScrollView>
          </View>
        </View>
      )}
    </AnchoredPopover>
  )
}
