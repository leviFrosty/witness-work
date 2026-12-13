import { useState } from 'react'
import { Pressable, View } from 'react-native'
import RichNote from '@/components/RichNote'
import AvatarGroup from '@/components/ui/AvatarGroup'
import ContextMenu from '@/components/ui/ContextMenu'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerHover from '@/components/ui/PointerHover'
import SwipeableDelete from '@/components/ui/swipeableActions/Delete'
import SwipeableRow from '@/components/ui/SwipeableRow'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useVisitMenuActions from '@/hooks/useVisitMenuActions'
import { activeCustomFieldDefs } from '@/lib/customFields'
import { formatTime } from '@/lib/dates'
import Haptics from '@/lib/haptics'
import i18n from '@/lib/locales'
import { richTextImages } from '@/lib/richText/inspect'
import { getNoteDoc, getNoteText, hasNote } from '@/lib/richText/notes'
import { visitDayLabel } from '@/lib/visitDates'
import useConversations from '@/stores/conversationStore'
import { Visit } from '@/types/visit'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import {
  formatSharedNames,
  getVisitAttribution,
} from '@/features/contacts/lib/sharedContactLabels'
import { visitCardAccessibilityLabel } from '@/features/contacts/lib/visitCardLabel'
import { visitOutcome } from '@/features/contacts/lib/visitTimeline'

const NOTE_LINES = 3

const VisitTimelineCard = ({
  visit,
  highlighted,
  showAuthor = false,
  myMemberId,
}: {
  visit: Visit
  highlighted: boolean
  showAuthor?: boolean
  myMemberId?: string
}) => {
  const theme = useTheme()

  const showMorePadding = (MIN_TOUCH_TARGET - theme.fontSize('sm')) / 2
  const { open, requestDelete, canModifyVisit, menu } =
    useVisitMenuActions(visit)
  const [expanded, setExpanded] = useState(false)
  const [truncates, setTruncates] = useState(false)
  const updateConversation = useConversations((s) => s.updateConversation)
  const showsNote = hasNote(visit)
  const noteEntries = visit.noteEntries ?? []

  const hasPhotos = richTextImages(getNoteDoc(visit)).length > 0
  const canExpand = showsNote && (truncates || hasPhotos || expanded)
  const dayLabel = visitDayLabel(visit.date)

  const fields = activeCustomFieldDefs(
    useConversations((state) => state.conversationFieldDefs)
  ).flatMap((def) => {
    const value = visit.customFields?.[def.id]?.trim()
    return value ? [{ id: def.id, label: def.label, value }] : []
  })

  const noteStyle = { fontSize: theme.fontSize('sm') + 1, lineHeight: 19 }
  const outcome = visitOutcome(visit)
  const time = formatTime(visit.date)
  const outcomeLabel = {
    study: i18n.t('contactDetails.outcomeStudy'),
    conversation: i18n.t('contactDetails.outcomeConversation'),
    notAtHome: i18n.t('notAtHome'),
  }[outcome]

  const attribution = showAuthor ? getVisitAttribution(visit, myMemberId) : null
  const inlineAttribution =
    attribution && !attribution.onlyMe ? attribution : null
  const inlineNames = inlineAttribution
    ? formatSharedNames(
        inlineAttribution.people
          .filter((p) => !p.isMe || inlineAttribution.people.length > 1)
          .map((p) => p.displayName)
      )
    : null
  const meta = inlineNames ? `${inlineNames} · ${outcomeLabel}` : outcomeLabel

  const radius = theme.numbers.borderRadiusMd

  const body = (
    <ContextMenu
      onPress={open}
      hoverRadius={radius}
      accessibilityLabel={visitCardAccessibilityLabel({
        day: dayLabel,
        time,
        outcome,
        note: getNoteText(visit),
        fields,
      })}
      accessible={!canExpand}
      actions={menu}
    >
      <View
        testID={`visit-card-${visit.id}`}
        style={{
          backgroundColor: theme.colors.card,
          borderRadius: radius,
          minHeight: 56,
          justifyContent: 'center',
          paddingVertical: 14,
          paddingHorizontal: 15,
          gap: 8,
          borderWidth: highlighted ? 1.5 : 0,
          borderColor: theme.colors.accent,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            columnGap: 9,
            rowGap: 2,
          }}
        >
          <Text
            style={{
              flexShrink: 1,
              fontSize: theme.fontSize('lg') - 1,
              fontFamily: theme.fonts.semiBold,
            }}
          >
            {dayLabel}
          </Text>
          <View
            testID={inlineAttribution ? `visit-author-${visit.id}` : undefined}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
          >
            {inlineAttribution ? (
              <AvatarGroup size={18} ringColor={theme.colors.card}>
                {inlineAttribution.people
                  .filter((p) => !p.isMe)
                  .slice(0, 2)
                  .map((person) => (
                    <SharedPersonAvatar
                      key={person.key}
                      name={person.name}
                      color={person.color}
                      size={18}
                    />
                  ))}
              </AvatarGroup>
            ) : null}
            <Text
              style={{
                fontSize: theme.fontSize('sm') + 0.5,
                color: theme.colors.textAlt,
              }}
            >
              {meta}
            </Text>
            <LucideIcon
              icon={ChevronForwardIcon}
              size={14}
              color={theme.colors.textAlt}
            />
          </View>
        </View>
        {showsNote ? (
          <View style={{ gap: 4 }}>
            {expanded ? (
              <RichNote
                note={visit}
                nested
                style={noteStyle}
                onChange={(fieldsPatch) =>
                  updateConversation({ ...visit, ...fieldsPatch })
                }
              />
            ) : (
              <>
                <View
                  aria-hidden
                  pointerEvents='none'
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    opacity: 0,
                  }}
                >
                  <RichNote
                    note={visit}
                    preview
                    interactive={false}
                    style={noteStyle}
                    onTextLayout={(e) =>
                      setTruncates(e.nativeEvent.lines.length > NOTE_LINES)
                    }
                  />
                </View>
                <RichNote
                  note={visit}
                  numberOfLines={NOTE_LINES}
                  interactive={false}
                  style={noteStyle}
                />
              </>
            )}
            {canExpand && (
              <PointerHover effect='highlight'>
                <Pressable
                  onPress={() => setExpanded((value) => !value)}
                  accessibilityRole='button'
                  style={{
                    alignSelf: 'flex-start',
                    paddingVertical: showMorePadding,
                    marginVertical: -showMorePadding,
                  }}
                >
                  <Text
                    style={{
                      fontSize: theme.fontSize('sm'),
                      fontFamily: theme.fonts.semiBold,
                      color: theme.colors.accent,
                    }}
                  >
                    {expanded
                      ? i18n.t('contactDetails.showLess')
                      : i18n.t('contactDetails.showMore')}
                  </Text>
                </Pressable>
              </PointerHover>
            )}
          </View>
        ) : noteEntries.length > 0 ? (
          <View style={{ gap: 6 }}>
            {noteEntries.slice(0, 2).map((entry) => (
              <View
                key={entry.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  gap: 6,
                }}
              >
                <SharedPersonAvatar
                  name={entry.authorName}
                  color={entry.authorColor}
                  size={18}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <RichNote
                    note={entry}
                    numberOfLines={2}
                    interactive={false}
                    style={noteStyle}
                  />
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {fields.length > 0 && (
          <View style={{ gap: 2 }}>
            {fields.map((field) => (
              <Text
                key={field.id}
                style={{ fontSize: theme.fontSize('sm') + 0.5 }}
              >
                <Text
                  style={{
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.textAlt,
                  }}
                >
                  {`${i18n.t('customFieldLabel', { label: field.label })} `}
                </Text>
                {field.value}
              </Text>
            ))}
          </View>
        )}
      </View>
    </ContextMenu>
  )

  if (!canModifyVisit) return body

  return (
    <SwipeableRow
      onSwipeableWillOpen={() => Haptics.light()}
      renderTrailingActions={() => <SwipeableDelete />}
      onSwipeableOpen={(side, swipeable) => {
        if (side !== 'trailing') return
        swipeable.reset()
        requestDelete()
      }}
      containerStyle={{ borderRadius: radius }}
    >
      {body}
    </SwipeableRow>
  )
}

export default VisitTimelineCard
