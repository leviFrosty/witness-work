import { useState } from 'react'
import { Plus as PlusIcon } from 'lucide-react-native'
import { useWindowDimensions, View } from 'react-native'
import HomeEmptySectionPlaceholder from '@/components/HomeEmptySectionPlaceholder'
import Button from '@/components/ui/Button'
import EditLayoutButton from '@/components/ui/EditLayoutButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import AddItemsSheet from '@/components/ui/reorderable/AddItemsSheet'
import ReorderableGrid from '@/components/ui/reorderable/ReorderableGrid'
import type { ReorderScroller } from '@/components/ui/reorderable/useReorderScroller'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import confirmDestructive from '@/lib/confirmDestructive'
import i18n from '@/lib/locales'
import {
  SCHEDULE_CARD_IDS,
  SCHEDULE_CARD_SIZES,
  scheduleSpansBothColumns,
  type ScheduleCardId,
  type ScheduleCardLayoutItem,
  type ScheduleCardSize,
} from '@/lib/scheduleCards'
import type { ScheduleCardEditSource } from '@/features/plans/hooks/useScheduleCardEditing'
import useScheduleCardLayout from '@/features/plans/hooks/useScheduleCardLayout'
import {
  SCHEDULE_CARD_GROUPS,
  SCHEDULE_CARDS,
  scheduleCardTitle,
} from '@/features/plans/components/cards/scheduleCardRegistry'

const SIZE_ORDER: ScheduleCardSize[] = ['small', 'wide']
const CARD_GAP = 10
const TWO_COLUMN_MIN_WIDTH = 260

const sizeLabel = (size: ScheduleCardSize) =>
  i18n.t(`progressCards.size.${size}`)

type Props = {
  month: number
  year: number
  editing: boolean
  onStartEditing: (source: ScheduleCardEditSource) => void
  onFinishEditing: () => void
  adding: boolean
  onAddingChange: (adding: boolean) => void
  scroller?: ReorderScroller
  onDragChange?: (dragging: boolean) => void
  onEditGoal?: () => void
  onSelectDate?: (date: Date) => void
  exclude?: ScheduleCardId[]
}

export default function ScheduleOverviewGrid({
  month,
  year,
  editing,
  onStartEditing,
  onFinishEditing,
  adding,
  onAddingChange,
  scroller,
  onDragChange,
  onEditGoal,
  onSelectDate,
  exclude = [],
}: Props) {
  const theme = useTheme()
  const { fontScale } = useWindowDimensions()
  const largeText = useAccessibilityTextSize()
  const cards = useScheduleCardLayout({
    month,
    year,
    title: scheduleCardTitle,
  })

  const [layoutGeneration, setLayoutGeneration] = useState(0)
  const [wasEditing, setWasEditing] = useState(editing)
  if (wasEditing !== editing) {
    setWasEditing(editing)
    if (!editing) setLayoutGeneration(layoutGeneration + 1)
  }

  const items = cards.shown.filter((item) => !exclude.includes(item.id))
  const shownIds = items.map((item) => item.id)

  const renderCard = (item: ScheduleCardLayoutItem) => {
    const def = SCHEDULE_CARDS[item.id]
    const Component = def.Component
    return (
      <Component
        month={month}
        year={year}
        size={item.size}
        editing={editing}
        onEditGoal={onEditGoal}
        onDismissCard={() => cards.remove(item.id)}
        onSelectDate={onSelectDate}
      />
    )
  }

  return (
    <View style={{ gap: 12 }}>
      {editing ? (
        <Text
          style={{
            textAlign: 'center',
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
          }}
        >
          {i18n.t('progressCards.editHint')}
        </Text>
      ) : null}

      {!items.length ? (
        <Button
          onPress={() => {
            if (!editing) onStartEditing('add')
            onAddingChange(true)
          }}
          accessibilityLabel={i18n.t('progressCards.addCards')}
          testID='schedule-empty-add-cards'
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            paddingVertical: 16,
            borderRadius: theme.numbers.borderRadiusLg,
            borderWidth: 1.5,
            borderStyle: 'dashed',
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.accentTranslucent,
          }}
          noTransform
        >
          <LucideIcon icon={PlusIcon} size={16} color={theme.colors.accent} />
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.accent,
            }}
          >
            {i18n.t('progressCards.addCards')}
          </Text>
        </Button>
      ) : null}

      {items.length ? (
        <ReorderableGrid
          layoutKey={`${layoutGeneration}`}
          items={items}
          editing={editing}
          span={(size) => (scheduleSpansBothColumns(size) ? 2 : 1)}
          minWidth={TWO_COLUMN_MIN_WIDTH * (largeText ? fontScale : 1)}
          gap={CARD_GAP}
          renderItem={renderCard}
          itemProps={(item) => {
            const def = SCHEDULE_CARDS[item.id]
            const title = def.title()
            const at = shownIds.indexOf(item.id)
            const sizes = SCHEDULE_CARD_SIZES[item.id]
            return {
              radius:
                item.id === 'calendarKey'
                  ? theme.numbers.borderRadiusMd
                  : undefined,
              emptyPlaceholder: def.conditionalEmpty ? (
                <HomeEmptySectionPlaceholder title={title} />
              ) : undefined,
              removeLabel: i18n.t('progressCards.removeA11y', { card: title }),
              onRemove: () => cards.remove(item.id),
              resize:
                sizes.length > 1
                  ? {
                      label: i18n.t('progressCards.resizeA11y', {
                        card: title,
                      }),
                      options: [...sizes]
                        .sort(
                          (a, b) =>
                            SIZE_ORDER.indexOf(a) - SIZE_ORDER.indexOf(b)
                        )
                        .map((size) => ({ size })),
                      onResize: (size) => cards.resize(item.id, size),
                    }
                  : undefined,
              accessibilityLabel: `${title}, ${sizeLabel(item.size)}`,
              accessibilityActions: [
                ...(at > 0
                  ? [{ name: 'earlier', label: i18n.t('moveUp') }]
                  : []),
                ...(at < shownIds.length - 1
                  ? [{ name: 'later', label: i18n.t('moveDown') }]
                  : []),
                ...sizes
                  .filter((size) => size !== item.size)
                  .map((size) => ({
                    name: `size:${size}`,
                    label: sizeLabel(size),
                  })),
                { name: 'remove', label: i18n.t('progressCards.removeCard') },
              ],
              onAccessibilityAction: (name) => {
                if (name === 'earlier') cards.step(item.id, -1, shownIds)
                else if (name === 'later') cards.step(item.id, 1, shownIds)
                else if (name === 'remove') cards.remove(item.id)
                else if (name.startsWith('size:'))
                  cards.resize(item.id, name.slice(5) as ScheduleCardSize)
              },
            }
          }}
          onMove={cards.move}
          onLiftToEdit={() => onStartEditing('card')}
          onBackgroundPress={onFinishEditing}
          onDragChange={onDragChange}
          scroller={scroller}
        />
      ) : null}

      {!editing && items.length ? (
        <View style={{ paddingTop: 4 }}>
          <EditLayoutButton
            label={i18n.t('progressCards.editCards')}
            onPress={() => onStartEditing('footer')}
            testID='schedule-edit-cards'
          />
        </View>
      ) : null}

      {editing && cards.isCustomized ? (
        <Button
          onPress={() =>
            confirmDestructive({
              title: i18n.t('scheduleCards.resetTitle'),
              description: i18n.t('scheduleCards.resetDescription'),
              confirmLabel: i18n.t('progressCards.reset'),
              onConfirm: cards.reset,
            })
          }
          testID='schedule-reset-cards'
          style={{
            alignSelf: 'center',
            paddingVertical: 8,
            paddingHorizontal: 12,
          }}
        >
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('progressCards.reset')}
          </Text>
        </Button>
      ) : null}

      <AddItemsSheet
        open={adding}
        onClose={() => onAddingChange(false)}
        title={i18n.t('progressCards.addCards')}
        addedHint={i18n.t('scheduleCards.added')}
        testID='add-schedule-card-sheet'
        onAdd={cards.add}
        groups={SCHEDULE_CARD_GROUPS.map(({ group, title }) => ({
          key: group,
          title: title(),
          items: SCHEDULE_CARD_IDS.filter(
            (id) =>
              SCHEDULE_CARDS[id].group === group &&
              !exclude.includes(id) &&
              cards.isAvailable(id)
          ).map((id) => ({
            id,
            icon: SCHEDULE_CARDS[id].icon,
            title: SCHEDULE_CARDS[id].title(),
            description: SCHEDULE_CARDS[id].description(),
            added: cards.layout.some((item) => item.id === id),
          })),
        }))}
      />
    </View>
  )
}
