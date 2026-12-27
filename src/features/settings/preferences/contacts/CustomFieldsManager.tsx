import { ReactElement, useState } from 'react'
import useFormValidation from '@/hooks/useFormValidation'
import { useCustomFieldPrivacyNote } from '@/components/CustomFieldPrivacyWarning'
import { analytics } from '@/lib/analytics'
import {
  GroupedList,
  GroupedListReorderSection,
  GroupedListRow,
  GroupedListSection,
  GroupedListTextFieldRow,
} from '@/components/ui/GroupedList'
import i18n from '@/lib/locales'
import confirmDestructive from '@/lib/confirmDestructive'
import type { CustomFieldDefinition } from '@/types/customField'

const FIELD_NAME_MAX_LENGTH = 14

type CustomFieldsManagerProps<T extends { id: string }> = {
  defs: readonly CustomFieldDefinition[]
  activeItems: readonly T[]
  formName: string
  analyticsScope: 'contact' | 'conversation'
  addPlaceholder: string
  archiveDescription: (label: string) => string
  permanentDeleteWarning: (label: string) => string
  archivedFooter: string
  onAdd: (name: string) => void
  onMove: (from: number, to: number) => void
  onRename: (id: string, label: string) => void
  onArchive: (id: string) => void
  onRestore: (id: string) => void
  onPurge: (id: string) => void
  renderActiveItem: (
    item: T,
    renderCustomFieldRow: (def: CustomFieldDefinition) => ReactElement
  ) => ReactElement
}

function CustomFieldsManager<T extends { id: string }>({
  defs,
  activeItems,
  formName,
  analyticsScope,
  addPlaceholder,
  archiveDescription,
  permanentDeleteWarning,
  archivedFooter,
  onAdd,
  onMove,
  onRename,
  onArchive,
  onRestore,
  onPurge,
  renderActiveItem,
}: CustomFieldsManagerProps<T>) {
  const [newFieldName, setNewFieldName] = useState('')
  const validation = useFormValidation({ name: !newFieldName.trim() }, formName)

  const [edits, setEdits] = useState<Record<string, string>>({})

  const archivedDefs = defs
    .filter((d) => d.archived)
    .sort((a, b) => a.order - b.order)

  const newFieldNote = useCustomFieldPrivacyNote([newFieldName])
  const activeNote = useCustomFieldPrivacyNote(Object.values(edits))

  const handleAdd = () => {
    if (!validation.validate()) return
    onAdd(newFieldName)
    analytics.capture('custom_field_created', { scope: analyticsScope })
    setNewFieldName('')
  }

  const rename = (id: string, label: string) => {
    const trimmed = edits[id]?.trim()
    if (trimmed && trimmed !== label) onRename(id, trimmed)
    setEdits((s) => {
      const next = { ...s }
      delete next[id]
      return next
    })
  }

  const confirmArchive = (id: string, label: string) => {
    confirmDestructive({
      title: i18n.t('archiveField'),
      description: archiveDescription(label),
      confirmLabel: i18n.t('archive'),
      onConfirm: () => {
        onArchive(id)
      },
    })
  }

  const confirmPermanentDelete = (id: string, label: string) => {
    confirmDestructive({
      title: i18n.t('permanentlyDelete'),
      description: permanentDeleteWarning(label),
      confirmLabel: i18n.t('delete'),
      onConfirm: () => {
        onPurge(id)
      },
    })
  }

  const renderCustomFieldRow = (def: CustomFieldDefinition) => (
    <GroupedListTextFieldRow
      accessibilityLabel={def.label}
      value={edits[def.id] ?? def.label}
      onChangeText={(value) => setEdits((s) => ({ ...s, [def.id]: value }))}
      onEndEditing={() => rename(def.id, def.label)}
      maxLength={FIELD_NAME_MAX_LENGTH}
      menuLabel={i18n.t('moreActionsFor', { name: def.label })}
      menuActions={[
        {
          id: 'archive-field',
          title: i18n.t('archiveField'),
          systemImage: 'archivebox',
          destructive: true,
          onPress: () => confirmArchive(def.id, def.label),
        },
      ]}
    />
  )

  return (
    <GroupedList title={i18n.t('manageContactFields')} editing>
      <GroupedListSection title={i18n.t('addNewField')} footer={newFieldNote}>
        <GroupedListTextFieldRow
          accessibilityLabel={i18n.t('addNewField')}
          placeholder={addPlaceholder}
          invalid={validation.invalid('name')}
          value={newFieldName}
          onChangeText={setNewFieldName}
          maxLength={FIELD_NAME_MAX_LENGTH}
          action={{ label: i18n.t('add'), onPress: handleAdd }}
        />
      </GroupedListSection>

      {activeItems.length > 0 && (
        <GroupedListReorderSection
          title={i18n.t('active')}
          footer={activeNote}
          data={activeItems}
          keyExtractor={(item) => item.id}
          onMove={onMove}
        >
          {(item) => renderActiveItem(item, renderCustomFieldRow)}
        </GroupedListReorderSection>
      )}

      {archivedDefs.length > 0 && (
        <GroupedListSection title={i18n.t('archived')} footer={archivedFooter}>
          {archivedDefs.map((def) => (
            <GroupedListRow
              key={def.id}
              label={def.label}
              menuLabel={i18n.t('moreActionsFor', { name: def.label })}
              menuActions={[
                {
                  id: 'restore-field',
                  title: i18n.t('restore'),
                  systemImage: 'arrow.uturn.backward',
                  onPress: () => onRestore(def.id),
                },
                {
                  id: 'delete-field',
                  title: i18n.t('delete'),
                  systemImage: 'trash',
                  destructive: true,
                  onPress: () => confirmPermanentDelete(def.id, def.label),
                },
              ]}
            />
          ))}
        </GroupedListSection>
      )}
    </GroupedList>
  )
}

export default CustomFieldsManager
