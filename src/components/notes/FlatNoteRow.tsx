import { useState } from 'react'
import moment from 'moment'
import { View } from 'react-native'
import NoteVisibilityBadge from '@/components/notes/NoteVisibilityBadge'
import RichNote from '@/components/RichNote'
import Avatar from '@/components/ui/Avatar'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import { formatMonthDayCompact, formatTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { richTextImages } from '@/lib/richText/inspect'
import type { RichText } from '@/types/richText'
import type { ContactNoteItem } from '@/types/visit'

const DEFAULT_COLLAPSED_LINES = 5
const LONG_NOTE_CHAR_THRESHOLD = 220

export function formatNoteTimestamp(createdAt: number): string {
  const m = moment(createdAt)
  if (m.isSame(moment(), 'day')) {
    return formatTime(m)
  }
  return `${formatMonthDayCompact(m)} · ${formatTime(m)}`
}

export default function FlatNoteRow({
  entry,
  canAddShared,
  collapsedLines = DEFAULT_COLLAPSED_LINES,
  horizontalPadding = 16,
  onEdit,
  onToggleVisibility,
  onDelete,
  onInlineChange,
}: {
  entry: ContactNoteItem
  canAddShared: boolean
  collapsedLines?: number
  horizontalPadding?: number
  onEdit: (entry: ContactNoteItem) => void
  onToggleVisibility: (entry: ContactNoteItem) => void
  onDelete: (entry: ContactNoteItem) => void
  onInlineChange?: (
    entry: ContactNoteItem,
    note: string,
    noteDoc: RichText
  ) => void
}) {
  const theme = useTheme()
  const { myName } = useSharedContacts()
  const [expanded, setExpanded] = useState(false)
  const [measuredOverflow, setMeasuredOverflow] = useState(false)

  const paragraphCount = entry.noteDoc.doc.content?.length ?? 1
  const isLikelyLong =
    entry.note.length > LONG_NOTE_CHAR_THRESHOLD ||
    paragraphCount > 3 ||
    entry.note.split('\n').length > collapsedLines
  const hasPhotos = richTextImages(entry.noteDoc.doc).length > 0
  const canExpand = isLikelyLong || measuredOverflow || hasPhotos

  const authorLabel = entry.isMine
    ? i18n.t('sharedContacts.visitedByYou')
    : entry.authorName

  const editedByMe = Boolean(
    entry.editedByName && myName && entry.editedByName.trim() === myName.trim()
  )
  const editedLabel = entry.editedByName
    ? editedByMe
      ? i18n.t('sharedContacts.editedByYou')
      : i18n.t('sharedContacts.editedBy', {
          name: entry.editedByName.trim().split(/\s+/)[0],
        })
    : null

  const timeText = formatNoteTimestamp(entry.createdAt)
  const canSwitchToShared =
    entry.isMine &&
    entry.visibility === 'private' &&
    canAddShared &&
    entry.canShare &&
    !hasPhotos
  const canSwitchToPrivate = entry.isMine && entry.visibility === 'shared'

  return (
    <View
      testID={`note-entry-${entry.id}`}
      style={{
        paddingHorizontal: horizontalPadding,
        paddingVertical: 11,
        gap: 5,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        }}
      >
        {!entry.isMine ? (
          <Avatar
            avatar={{ type: 'none', value: '' }}
            name={entry.authorName}
            size={20}
            background={entry.authorColor}
          />
        ) : null}
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontSize: theme.fontSize('xs') + 1,
            fontFamily: theme.fonts.semiBold,
            color: theme.colors.text,
          }}
        >
          {authorLabel}
          <Text
            style={{
              fontSize: theme.fontSize('xs') + 1,
              fontFamily: theme.fonts.regular,
              color: theme.colors.textAlt,
            }}
          >
            {` · ${timeText}`}
            {editedLabel ? ` · ${editedLabel}` : ''}
          </Text>
        </Text>

        <NoteVisibilityBadge
          testID={`note-visibility-${entry.id}`}
          visibility={entry.visibility}
          accessNames={entry.accessNames}
        />

        {entry.canModerate ? (
          <PullDownMenu
            testID={`note-menu-${entry.id}`}
            accessibilityLabel={i18n.t('moreActions')}
            triggerSize={17}
            triggerColor={theme.colors.textAlt}
            style={{
              width: MIN_TOUCH_TARGET,
              height: MIN_TOUCH_TARGET,
              marginVertical: -12,
              marginStart: -10,
              marginEnd: -12,
              alignItems: 'center',
              justifyContent: 'center',
            }}
            actions={[
              [
                {
                  id: 'edit_note',
                  title: i18n.t('sharedContacts.editNoteAction'),
                  systemImage: 'pencil',
                  onPress: () => onEdit(entry),
                },
                canSwitchToShared
                  ? {
                      id: 'share_note',
                      title: i18n.t(
                        'sharedContacts.shareNoteWithBuddiesAction'
                      ),
                      systemImage: 'person.2',
                      onPress: () => onToggleVisibility(entry),
                    }
                  : null,
                canSwitchToPrivate
                  ? {
                      id: 'make_private',
                      title: i18n.t('sharedContacts.makeNotePrivateAction'),
                      systemImage: 'lock',
                      onPress: () => onToggleVisibility(entry),
                    }
                  : null,
              ],
              [
                {
                  id: 'delete_note',
                  title: i18n.t('sharedContacts.deleteNoteAction'),
                  systemImage: 'trash',
                  destructive: true,
                  onPress: () => onDelete(entry),
                },
              ],
            ]}
          />
        ) : null}
      </View>

      <RichNote
        note={entry}
        numberOfLines={expanded ? undefined : collapsedLines}
        preview={!expanded}
        thumbnails
        linkCards={expanded}
        onTextLayout={
          !expanded
            ? (e) => {
                if (e.nativeEvent.lines.length > collapsedLines) {
                  setMeasuredOverflow(true)
                }
              }
            : undefined
        }
        style={{ fontSize: theme.fontSize('sm') + 1, lineHeight: 20 }}
        onChange={
          entry.canModerate && onInlineChange
            ? (fields) => {
                if (!fields.noteDoc) return
                onInlineChange(entry, fields.note ?? entry.note, fields.noteDoc)
              }
            : undefined
        }
      />

      {canExpand ? (
        <Button
          testID={`note-toggle-expand-${entry.id}`}
          accessibilityRole='button'
          accessibilityLabel={
            expanded
              ? i18n.t('sharedContacts.showLessNote')
              : i18n.t('sharedContacts.showMoreNote')
          }
          onPress={() => setExpanded((prev) => !prev)}
          hitSlop={4}
          style={{
            alignSelf: 'flex-start',
            minHeight: MIN_TOUCH_TARGET,
            marginVertical: -8,
            justifyContent: 'center',
          }}
        >
          <Text
            style={{
              fontSize: theme.fontSize('xs') + 1,
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.textAlt,
            }}
          >
            {expanded
              ? i18n.t('sharedContacts.showLessNote')
              : i18n.t('sharedContacts.showMoreNote')}
          </Text>
        </Button>
      ) : null}
    </View>
  )
}
