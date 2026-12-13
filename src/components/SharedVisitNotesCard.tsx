import { StyleSheet, View } from 'react-native'
import AddNoteChip from '@/components/notes/AddNoteChip'
import FlatNoteRow from '@/components/notes/FlatNoteRow'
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

const EDGE = 18
const MAX_INLINE_VISIT_NOTES = 8

export default function SharedVisitNotesCard({
  contact,
  visits,
  visitId,
  title,
  onOpenAll,
}: {
  contact: Contact
  visits: Visit[]
  visitId: string
  title?: string
  onOpenAll?: () => void
}) {
  const theme = useTheme()
  const { notes, totalCount, hasSharedSpace, canAddShared, sharedAccessNames } =
    useContactNotes({
      contact,
      visits,
      visitId,
    })

  const {
    openAddShared,
    openAddPrivate,
    openEdit,
    toggleVisibility,
    confirmDelete,
    updateInlineNoteDoc,
  } = useContactNoteActions({
    contactId: contact.id,
    targetVisitId: visitId,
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
        testID={`shared-visit-notes-${visitId}`}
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
            {title ?? i18n.t('sharedContacts.visitNotesTitle')}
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
          testID='shared-visit-add-note'
          canAddShared={canAddShared}
          hasSharedSpace={hasSharedSpace}
          sharedAccessNames={sharedAccessNames}
          onAddShared={openAddShared}
          onAddPrivate={openAddPrivate}
        />
      </View>
    )
  }

  const visibleNotes = notes.slice(0, MAX_INLINE_VISIT_NOTES)
  const hasMore = totalCount > visibleNotes.length && Boolean(onOpenAll)

  return (
    <View testID={`shared-visit-notes-${visitId}`} style={surfaceStyle}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          paddingHorizontal: EDGE,
          paddingTop: 13,
          paddingBottom: 2,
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
            {title ?? i18n.t('sharedContacts.visitNotesTitle')}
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
          testID='shared-visit-add-note'
          canAddShared={canAddShared}
          hasSharedSpace={hasSharedSpace}
          sharedAccessNames={sharedAccessNames}
          onAddShared={openAddShared}
          onAddPrivate={openAddPrivate}
        />
      </View>

      {visibleNotes.map((entry, index) => (
        <View key={`${entry.visibility}:${entry.id}`}>
          <FlatNoteRow
            entry={entry}
            canAddShared={canAddShared}
            collapsedLines={5}
            horizontalPadding={EDGE}
            onEdit={openEdit}
            onToggleVisibility={toggleVisibility}
            onDelete={confirmDelete}
            onInlineChange={updateInlineNoteDoc}
          />
          {index < visibleNotes.length - 1 || hasMore ? (
            <View
              style={{
                height: StyleSheet.hairlineWidth,
                backgroundColor: theme.colors.border,
                marginHorizontal: EDGE,
              }}
            />
          ) : null}
        </View>
      ))}

      {hasMore && onOpenAll ? (
        <Button
          testID='visit-notes-open-all'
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
            {i18n.t('sharedContacts.viewAllNotes', { count: totalCount })}
          </Text>
          <LucideIcon
            icon={ChevronForwardIcon}
            size={15}
            color={theme.colors.textAlt}
          />
        </Button>
      ) : null}
    </View>
  )
}
