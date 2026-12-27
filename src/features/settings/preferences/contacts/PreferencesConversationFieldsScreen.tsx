import CustomFieldsManager from '@/features/settings/preferences/contacts/CustomFieldsManager'
import { moveItem } from '@/lib/reorder'
import i18n from '@/lib/locales'
import useConversations from '@/stores/conversationStore'
import { activeCustomFieldDefs } from '@/lib/customFields'

const PreferencesConversationFieldsScreen = () => {
  const {
    conversationFieldDefs,
    addConversationFieldDef,
    renameConversationFieldDef,
    reorderConversationFieldDefs,
    archiveConversationFieldDef,
    restoreConversationFieldDef,
    purgeConversationFieldDef,
  } = useConversations()

  const activeDefs = activeCustomFieldDefs(conversationFieldDefs)

  return (
    <CustomFieldsManager
      defs={conversationFieldDefs}
      activeItems={activeDefs}
      formName='conversation_field'
      analyticsScope='conversation'
      addPlaceholder={i18n.t('conversationField_placeholder')}
      archiveDescription={(label) =>
        i18n.t('archiveConversationField_description', { label })
      }
      permanentDeleteWarning={(label) =>
        i18n.t('permanentlyDeleteConversationField_warning', { label })
      }
      archivedFooter={i18n.t('archivedConversationFields_description')}
      onAdd={addConversationFieldDef}
      onMove={(from, to) =>
        reorderConversationFieldDefs(
          moveItem(
            activeDefs.map((def) => def.id),
            from,
            to
          )
        )
      }
      onRename={renameConversationFieldDef}
      onArchive={archiveConversationFieldDef}
      onRestore={restoreConversationFieldDef}
      onPurge={purgeConversationFieldDef}
      renderActiveItem={(def, renderCustomFieldRow) =>
        renderCustomFieldRow(def)
      }
    />
  )
}

export default PreferencesConversationFieldsScreen
