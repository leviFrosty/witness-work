import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import AddNoteChip from '@/components/notes/AddNoteChip'
import { formatNoteTimestamp } from '@/components/notes/FlatNoteRow'
import NoteVisibilityBadge from '@/components/notes/NoteVisibilityBadge'
import RichNote from '@/components/RichNote'
import Avatar from '@/components/ui/Avatar'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { useContactNoteActions } from '@/hooks/useContactNoteActions'
import { useContactNotes } from '@/hooks/useContactNotes'
import i18n from '@/lib/locales'
import type { Contact } from '@/types/contact'
import type { Visit } from '@/types/visit'

const EDGE = 16
const PREVIEW_MAX_LINES = 3

export default function ContactNotesPreviewCard({
  contact,
  visits,
  onOpenAll,
}: {
  contact: Contact
  visits: Visit[]
  onOpenAll: () => void
}) {
  const theme = useTheme()
  const [measuredOverflow, setMeasuredOverflow] = useState(false)
  const {
    notes,
    totalCount,
    hasSharedSpace,
    canAddShared,
    sharedAccessNames,
    targetVisitId,
  } = useContactNotes({ contact, visits })

  const { openAddShared, openAddPrivate } = useContactNoteActions({
    contactId: contact.id,
    targetVisitId,
    sharedAccessNames,
    canAddShared,
  })

  const surfaceStyle = {
    backgroundColor: theme.colors.card,
    borderRadius: theme.numbers.borderRadiusLg,
    borderCurve: 'continuous' as const,
    overflow: 'hidden' as const,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  }

  if (totalCount === 0) {
    return (
      <View
        testID='contact-notes-preview-empty'
        style={{
          ...surfaceStyle,
          paddingHorizontal: EDGE,
          paddingVertical: 12,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <View style={{ flex: 1, gap: 1 }}>
          <Text
            accessibilityRole='header'
            style={{
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
            }}
          >
            {i18n.t('sharedContacts.notesTitle')}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              fontSize: theme.fontSize('xs') + 1,
              color: theme.colors.textAlt,
            }}
          >
            {hasSharedSpace
              ? i18n.t('sharedContacts.notesEmptyCompact')
              : i18n.t('sharedContacts.notesEmptyPrivateOnly')}
          </Text>
        </View>
        <AddNoteChip
          testID='contact-notes-add'
          canAddShared={canAddShared}
          hasSharedSpace={hasSharedSpace}
          sharedAccessNames={sharedAccessNames}
          onAddShared={openAddShared}
          onAddPrivate={openAddPrivate}
        />
      </View>
    )
  }

  const latest = notes[0]
  const authorLabel = latest.isMine
    ? i18n.t('sharedContacts.visitedByYou')
    : latest.authorName
  const timeText = formatNoteTimestamp(latest.createdAt)

  const paragraphCount = latest.noteDoc.doc.content?.length ?? 1
  const isSingleNoteLong =
    latest.note.length > 140 ||
    paragraphCount > 2 ||
    latest.note.split('\n').length > PREVIEW_MAX_LINES ||
    measuredOverflow
  const showFooterRow = totalCount > 1 || isSingleNoteLong

  return (
    <View testID='contact-notes-preview-card' style={surfaceStyle}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          paddingHorizontal: EDGE,
          paddingTop: 13,
          paddingBottom: 6,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'baseline',
            gap: 6,
            flexShrink: 1,
          }}
        >
          <Text
            accessibilityRole='header'
            style={{
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
            }}
          >
            {i18n.t('sharedContacts.notesTitle')}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              fontFamily: theme.fonts.medium,
              color: theme.colors.textAlt,
            }}
          >
            {totalCount}
          </Text>
        </View>

        <AddNoteChip
          testID='contact-notes-add'
          canAddShared={canAddShared}
          hasSharedSpace={hasSharedSpace}
          sharedAccessNames={sharedAccessNames}
          onAddShared={openAddShared}
          onAddPrivate={openAddPrivate}
        />
      </View>

      <Button
        testID='contact-notes-preview-latest'
        onPress={onOpenAll}
        style={{
          paddingHorizontal: EDGE,
          paddingTop: 2,
          paddingBottom: showFooterRow ? 11 : 14,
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
          {!latest.isMine ? (
            <Avatar
              avatar={{ type: 'none', value: '' }}
              name={latest.authorName}
              size={20}
              background={latest.authorColor}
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
            </Text>
          </Text>
          <NoteVisibilityBadge
            visibility={latest.visibility}
            accessNames={latest.accessNames}
          />
          {!showFooterRow ? (
            <LucideIcon
              icon={ChevronForwardIcon}
              size={15}
              color={theme.colors.textAlt}
            />
          ) : null}
        </View>

        <RichNote
          note={latest}
          numberOfLines={PREVIEW_MAX_LINES}
          preview
          thumbnails
          linkCards={false}
          interactive={false}
          onTextLayout={(e) => {
            if (e.nativeEvent.lines.length > PREVIEW_MAX_LINES) {
              setMeasuredOverflow(true)
            }
          }}
          style={{
            fontSize: theme.fontSize('sm') + 1,
            lineHeight: 19,
          }}
        />
      </Button>

      {showFooterRow ? (
        <>
          <View
            style={{
              height: StyleSheet.hairlineWidth,
              backgroundColor: theme.colors.border,
              marginHorizontal: EDGE,
            }}
          />
          <Button
            testID='contact-notes-open-all'
            onPress={onOpenAll}
            style={{
              minHeight: MIN_TOUCH_TARGET,
              paddingHorizontal: EDGE,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.text,
              }}
            >
              {totalCount > 1
                ? i18n.t('sharedContacts.viewAllNotes', { count: totalCount })
                : i18n.t('sharedContacts.openFullNote')}
            </Text>
            <LucideIcon
              icon={ChevronForwardIcon}
              size={15}
              color={theme.colors.textAlt}
            />
          </Button>
        </>
      ) : null}
    </View>
  )
}
