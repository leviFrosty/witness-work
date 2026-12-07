import { useState } from 'react'
import { Alert, View } from 'react-native'
import {
  Download as DownloadIcon,
  Trash2 as Trash2Icon,
} from 'lucide-react-native'
import Section from '@/components/ui/inputs/Section'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import SectionTitle from '@/features/settings/components/shared/SectionTitle'
import SectionFooter from '@/features/settings/components/account/SectionFooter'
import { deleteAccountAndAllData } from '@/app/account/deleteAccountAndData'
import { exportPortableUserData } from '@/app/account/portableDataExport'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

export default function AccountDataRightsSection() {
  const theme = useTheme()
  const [exporting, setExporting] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const runExport = async () => {
    setExporting(true)
    try {
      const result = await exportPortableUserData()
      if (!result.ok) {
        Alert.alert(i18n.t('sharingIsNotAvailable'))
      }
    } catch {
      Alert.alert(
        i18n.t('errorExporting'),
        i18n.t('errorExporting_description')
      )
    } finally {
      setExporting(false)
    }
  }

  const confirmExport = () => {
    Alert.alert(
      i18n.t('accountData_exportTitle'),
      i18n.t('accountData_exportConfirm'),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('accountData_exportAction'),
          onPress: () => void runExport(),
        },
      ]
    )
  }

  const runDelete = async () => {
    setDeleting(true)
    try {
      const result = await deleteAccountAndAllData()
      if (!result.ok) {
        if (result.reason === 'cancelled') return
        if (result.reason === 'key_change_unfinished') {
          Alert.alert(
            i18n.t('accountData_deleteErrorTitle'),
            i18n.t('account_keyChangeUnfinished')
          )
          return
        }
        Alert.alert(
          i18n.t('accountData_deleteErrorTitle'),
          i18n.t('accountData_deleteErrorBody')
        )
      }
    } finally {
      setDeleting(false)
    }
  }

  const confirmDelete = () => {
    Alert.alert(
      i18n.t('accountData_deleteTitle'),
      i18n.t('accountData_deleteConfirm'),
      [
        { text: i18n.t('cancel'), style: 'cancel' },
        {
          text: i18n.t('accountData_deleteAction'),
          style: 'destructive',
          onPress: () => void runDelete(),
        },
      ]
    )
  }

  return (
    <View style={{ gap: 5 }}>
      <SectionTitle text={i18n.t('accountData_section')} alignWithIcons />
      <Section>
        <InputRowButton
          leftIcon={DownloadIcon}
          label={i18n.t('accountData_exportButton')}
          onPress={confirmExport}
          disabled={exporting || deleting}
          testID='account-export-data'
        />
        <InputRowButton
          leftIcon={Trash2Icon}
          leftIconColor={theme.colors.error}
          label={i18n.t('accountData_deleteButton')}
          onPress={confirmDelete}
          disabled={exporting || deleting}
          testID='account-delete-all'
          lastInSection
        />
      </Section>
      <SectionFooter text={i18n.t('accountData_footer')} />
    </View>
  )
}
