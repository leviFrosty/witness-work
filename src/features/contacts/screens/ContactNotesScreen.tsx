import { useEffect, useMemo, useState } from 'react'
import {
  Lock as LockIcon,
  Plus as PlusIcon,
  Users as UsersIcon,
} from 'lucide-react-native'
import { FlatList, StyleSheet, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import AddNoteChip from '@/components/notes/AddNoteChip'
import FlatNoteRow from '@/components/notes/FlatNoteRow'
import { ActionChip, CHIP_HEIGHT } from '@/components/ui/ActionChip'
import Button from '@/components/ui/Button'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import { useFoldColumn } from '@/components/ui/layout/FoldPane'
import Header from '@/components/ui/layout/Header'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { useContactNoteActions } from '@/hooks/useContactNoteActions'
import { useContactNotes } from '@/hooks/useContactNotes'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import type { RootStackParamList } from '@/types/rootStack'
import type { ContactNoteItem } from '@/types/visit'

type Props = NativeStackScreenProps<RootStackParamList, 'ContactNotes'>
type FilterMode = 'all' | 'shared' | 'private'

const CONTENT_MAX_WIDTH = 760
const TARGET_OUTSET = (CHIP_HEIGHT - MIN_TOUCH_TARGET) / 2
const EDGE = 16

export default function ContactNotesScreen({ route }: Props) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const foldColumn = useFoldColumn(CONTENT_MAX_WIDTH)
  const { contactId, visitId, initialFilter = 'all' } = route.params
  const [filter, setFilter] = useState<FilterMode>(initialFilter)

  useEffect(() => {
    setFilter(initialFilter)
  }, [initialFilter])

  const contact = useContacts((s) => s.contacts.find((c) => c.id === contactId))
  const conversations = useConversations((s) => s.conversations)
  const contactVisits = useMemo(
    () => conversations.filter((v) => v.contact.id === contactId),
    [conversations, contactId]
  )

  if (!contact) return null

  return (
    <ContactNotesBody
      contact={contact}
      visits={contactVisits}
      visitId={visitId}
      filter={filter}
      onChangeFilter={setFilter}
      bottomInset={insets.bottom}
      foldColumn={foldColumn}
      theme={theme}
    />
  )
}

function ContactNotesBody({
  contact,
  visits,
  visitId,
  filter,
  onChangeFilter,
  bottomInset,
  foldColumn,
  theme,
}: {
  contact: NonNullable<
    ReturnType<typeof useContacts.getState>['contacts'][number]
  >
  visits: ReturnType<typeof useConversations.getState>['conversations']
  visitId?: string
  filter: FilterMode
  onChangeFilter: (next: FilterMode) => void
  bottomInset: number
  foldColumn: ReturnType<typeof useFoldColumn>
  theme: ReturnType<typeof useTheme>
}) {
  const {
    notes,
    totalCount,
    sharedCount,
    privateCount,
    hasSharedSpace,
    canAddShared,
    sharedAccessNames,
    targetVisitId,
  } = useContactNotes({ contact, visits, visitId })

  const {
    openAddShared,
    openAddPrivate,
    openEdit,
    toggleVisibility,
    confirmDelete,
    updateInlineNoteDoc,
  } = useContactNoteActions({
    contactId: contact.id,
    targetVisitId,
    sharedAccessNames,
    canAddShared,
  })

  const showFilterChips = hasSharedSpace || sharedCount > 0

  const filteredNotes = notes.filter((item) => {
    if (filter === 'shared') return item.visibility === 'shared'
    if (filter === 'private') return item.visibility === 'private'
    return true
  })

  const filters: { id: FilterMode; label: string; count: number }[] = [
    {
      id: 'all',
      label: i18n.t('sharedContacts.notesFilterAll'),
      count: totalCount,
    },
    {
      id: 'shared',
      label: i18n.t('sharedContacts.notesFilterShared'),
      count: sharedCount,
    },
    {
      id: 'private',
      label: i18n.t('sharedContacts.notesFilterPrivate'),
      count: privateCount,
    },
  ]

  const radius = theme.numbers.borderRadiusLg

  const renderItem = ({
    item,
    index,
  }: {
    item: ContactNoteItem
    index: number
  }) => {
    const isFirst = index === 0
    const isLast = index === filteredNotes.length - 1

    return (
      <View
        style={[
          {
            width: '100%',
            maxWidth: CONTENT_MAX_WIDTH,
            alignSelf: 'center',
            backgroundColor: theme.colors.card,
            borderCurve: 'continuous',
            ...(isFirst
              ? {
                  borderTopStartRadius: radius,
                  borderTopEndRadius: radius,
                  paddingTop: 2,
                }
              : null),
            ...(isLast
              ? {
                  borderBottomStartRadius: radius,
                  borderBottomEndRadius: radius,
                  paddingBottom: 2,
                }
              : null),
          },
          foldColumn,
        ]}
      >
        <FlatNoteRow
          entry={item}
          canAddShared={canAddShared}
          collapsedLines={6}
          horizontalPadding={EDGE}
          onEdit={openEdit}
          onToggleVisibility={toggleVisibility}
          onDelete={confirmDelete}
          onInlineChange={updateInlineNoteDoc}
        />
        {!isLast ? (
          <View
            style={{
              height: StyleSheet.hairlineWidth,
              backgroundColor: theme.colors.border,
              marginHorizontal: EDGE,
            }}
          />
        ) : null}
      </View>
    )
  }

  const emptyMessage =
    filter === 'private'
      ? i18n.t('sharedContacts.notesEmptyPrivateTab')
      : filter === 'shared'
        ? i18n.t('sharedContacts.notesEmptySharedTab')
        : hasSharedSpace
          ? i18n.t('sharedContacts.visitNotesEmpty')
          : i18n.t('sharedContacts.notesEmptyPrivateOnly')

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.background }}>
      <Header
        buttonType='back'
        title={i18n.t('sharedContacts.notesScreenTitle')}
        rightElement={
          <View style={{ position: 'absolute', right: 0 }}>
            <AddNoteChip
              testID='contact-notes-screen-add'
              canAddShared={canAddShared}
              hasSharedSpace={hasSharedSpace}
              sharedAccessNames={sharedAccessNames}
              onAddShared={openAddShared}
              onAddPrivate={openAddPrivate}
            />
          </View>
        }
      />

      <FlatList
        testID='contact-notes-flat-list'
        data={filteredNotes}
        keyExtractor={(item) => `${item.visibility}:${item.id}`}
        renderItem={renderItem}
        initialNumToRender={12}
        windowSize={7}
        contentContainerStyle={{
          paddingHorizontal: inputLayout.horizontalPadding,
          paddingTop: 12,
          paddingBottom: bottomInset + 32,
        }}
        ListHeaderComponent={
          showFilterChips ? (
            <ContentColumn
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingBottom: 12,
              }}
            >
              {filters.map((chip) => {
                const selected = filter === chip.id
                return (
                  <Button
                    key={chip.id}
                    testID={`contact-notes-filter-${chip.id}`}
                    accessibilityRole='button'
                    accessibilityLabel={`${chip.label}, ${chip.count}`}
                    accessibilityState={{ selected }}
                    onPress={() => onChangeFilter(chip.id)}
                    hitSlop={0}
                    style={{
                      minHeight: MIN_TOUCH_TARGET,
                      marginVertical: TARGET_OUTSET,
                      justifyContent: 'center',
                    }}
                  >
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        minHeight: CHIP_HEIGHT,
                        paddingHorizontal: 13,
                        borderRadius: CHIP_HEIGHT / 2,
                        backgroundColor: selected
                          ? theme.colors.text
                          : theme.colors.card,
                        borderWidth: selected ? 0 : StyleSheet.hairlineWidth,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: theme.fontSize('sm'),
                          fontFamily: theme.fonts.semiBold,
                          color: selected
                            ? theme.colors.background
                            : theme.colors.text,
                        }}
                      >
                        {chip.label}
                      </Text>
                      <Text
                        style={{
                          fontSize: theme.fontSize('xs') + 1,
                          fontFamily: theme.fonts.medium,
                          color: selected
                            ? theme.colors.background
                            : theme.colors.textAlt,
                        }}
                      >
                        {chip.count}
                      </Text>
                    </View>
                  </Button>
                )
              })}
            </ContentColumn>
          ) : null
        }
        ListEmptyComponent={
          <ContentColumn>
            <View
              testID='contact-notes-screen-empty'
              style={{
                backgroundColor: theme.colors.card,
                borderRadius: radius,
                borderCurve: 'continuous',
                paddingHorizontal: EDGE,
                paddingVertical: 18,
                alignItems: 'center',
                gap: 12,
              }}
            >
              <Text
                style={{
                  fontSize: theme.fontSize('sm') + 1,
                  lineHeight: 20,
                  color: theme.colors.textAlt,
                  textAlign: 'center',
                }}
              >
                {emptyMessage}
              </Text>
              {filter === 'shared' && canAddShared ? (
                <ActionChip
                  testID='contact-notes-empty-add-shared'
                  icon={UsersIcon}
                  label={i18n.t('sharedContacts.addSharedNoteCta')}
                  onPress={openAddShared}
                />
              ) : filter === 'private' || !canAddShared ? (
                <ActionChip
                  testID='contact-notes-empty-add-private'
                  icon={LockIcon}
                  label={i18n.t('sharedContacts.addPrivateNoteCta')}
                  onPress={openAddPrivate}
                />
              ) : (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <ActionChip
                    testID='contact-notes-empty-add-shared'
                    icon={PlusIcon}
                    label={i18n.t('sharedContacts.addSharedNoteCta')}
                    onPress={openAddShared}
                  />
                  <ActionChip
                    testID='contact-notes-empty-add-private'
                    icon={LockIcon}
                    label={i18n.t('sharedContacts.addPrivateNoteCta')}
                    onPress={openAddPrivate}
                  />
                </View>
              )}
            </View>
          </ContentColumn>
        }
      />
    </View>
  )
}
