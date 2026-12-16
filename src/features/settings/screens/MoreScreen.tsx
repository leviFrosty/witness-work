import {
  Clock as ClockIcon,
  FileInput as FileInputIcon,
  Sprout as SproutIcon,
} from 'lucide-react-native'
import { UndoIcon } from '@/components/ui/DirectionalIcon'
import { Alert } from 'react-native'
import {
  GroupedList,
  GroupedListRow,
  GroupedListSection,
} from '@/components/ui/GroupedList'
import i18n from '@/lib/locales'
import { StackActions, useNavigation } from '@react-navigation/native'
import { RootStackNavigation, RootStackParamList } from '@/types/rootStack'
import { usePreferences } from '@/stores/preferences'
import {
  importContactFromFile,
  processCompleteImport,
  ImportHandlerCallbacks,
} from '@/features/contacts/lib/contactImport'
import useOpenContact from '@/hooks/useOpenContact'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import { toast } from '@/stores/toasts'
import { logger } from '@/lib/logger'
import AppPreferencesSection from '@/features/settings/preferences/general/AppPreferencesSection'
import { useShallow } from 'zustand/react/shallow'

const MoreScreen = () => {
  const navigation = useNavigation<RootStackNavigation>()
  const openContact = useOpenContact()
  const set = usePreferences((s) => s.set)
  const {
    contacts,
    deletedContacts,
    addContact,
    updateContact,
    recoverContact,
    mergeIncomingCustomFieldDefs,
  } = useContacts(
    useShallow((s) => ({
      contacts: s.contacts,
      deletedContacts: s.deletedContacts,
      addContact: s.addContact,
      updateContact: s.updateContact,
      recoverContact: s.recoverContact,
      mergeIncomingCustomFieldDefs: s.mergeIncomingCustomFieldDefs,
    }))
  )
  const { addConversation, updateConversation } = useConversations(
    useShallow((s) => ({
      addConversation: s.addConversation,
      updateConversation: s.updateConversation,
    }))
  )

  const pushScreen = (screen: keyof RootStackParamList) => {
    navigation.dispatch(StackActions.push(screen))
  }

  const callbacks: ImportHandlerCallbacks = {
    addContact,
    updateContact,
    addConversation,
    updateConversation,
    recoverContact,
    mergeIncomingCustomFieldDefs,
    getConversations: () => useConversations.getState().conversations,
    showToast: (title: string, message: string) => {
      toast.success(title, { message })
    },
    navigate: (contactId: string) => openContact({ id: contactId }),
  }

  const handleImportContact = async () => {
    try {
      const result = await importContactFromFile()

      if (!result.success || !result.data) {
        if (result.error !== 'Cancelled') {
          Alert.alert(
            i18n.t('invalidFile'),
            result.error || i18n.t('invalidFile_description')
          )
        }
        return
      }

      await processCompleteImport(
        result.data,
        contacts,
        deletedContacts,
        callbacks
      )
    } catch (error) {
      logger.error('Error importing contact:', error)
      Alert.alert(i18n.t('error'), i18n.t('importError_description'))
    }
  }

  return (
    <GroupedList>
      <AppPreferencesSection />
      <GroupedListSection>
        <GroupedListRow
          icon={UndoIcon}
          label={i18n.t('recoverContacts')}
          onPress={() => pushScreen('Recover Contacts')}
        />
        <GroupedListRow
          icon={ClockIcon}
          label={i18n.t('dismissedContacts')}
          onPress={() => pushScreen('Dismissed Contacts')}
        />
        <GroupedListRow
          icon={FileInputIcon}
          label={i18n.t('importContact')}
          onPress={handleImportContact}
        />
        <GroupedListRow
          icon={SproutIcon}
          label={i18n.t('restartOnboarding')}
          onPress={() =>
            set({
              onboardingComplete: false,
              onboardingStepId: null,
              onboardingPasskeysOffered: null,
            })
          }
        />
      </GroupedListSection>
    </GroupedList>
  )
}

export default MoreScreen
