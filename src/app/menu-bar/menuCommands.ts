import * as Crypto from 'expo-crypto'
import { CommonActions } from '@react-navigation/native'
import i18n, { type TranslationKey } from '@/lib/locales'
import { navigationRef } from '@/features/contacts/lib/linking'
import {
  appUpdateMenuPresentation,
  type AppUpdateStatus,
  runAppUpdateAction,
} from '@/stores/appUpdate'

import { openURL } from '@/lib/links'
import { email } from '@/constants/contactInformation'
import type { SystemMenuGroup } from '../../../modules/system-menu'

export type MenuCommand =
  | 'preferences'
  | 'speak_update'
  | 'log_visit'
  | 'add_time'
  | 'new_contact'
  | 'new_plan'
  | 'backup_restore'
  | 'find_contact'
  | 'help_center'
  | 'whats_new'
  | 'contact_support'
  | 'check_update'

type MenuGroup = Omit<SystemMenuGroup, 'actions'> & {
  actions: { id: MenuCommand; title: string; enabled: boolean }[]
}

export function menuGroups({
  showsTimeEntry,
  showsScribe,
  updateStatus,
  language,
}: {
  showsTimeEntry: boolean

  showsScribe: boolean
  updateStatus: AppUpdateStatus
  language: string
}): MenuGroup[] {
  const t = (key: TranslationKey) => i18n.t(key, { locale: language })
  const updateItem = appUpdateMenuPresentation(updateStatus)
  const action = (id: MenuCommand, title: string, enabled = true) => ({
    id,
    title,
    enabled,
  })
  return [
    {
      id: 'application',
      title: '',
      actions: [action('preferences', t('menuBarPreferences'))],
    },
    {
      id: 'file',
      title: t('menuBarFile'),
      actions: [
        ...(showsScribe
          ? [action('speak_update', t('scribe_speakAnUpdate'))]
          : []),
        action('log_visit', t('logVisitEllipsis')),
        ...(showsTimeEntry ? [action('add_time', t('addTime'))] : []),
        action('new_contact', t('addContact')),
        action('new_plan', t('newPlan')),
        action('backup_restore', t('backupAndRestore')),
      ],
    },
    {
      id: 'edit',
      title: t('menuBarEdit'),
      actions: [action('find_contact', t('menuBarFindContact'))],
    },
    {
      id: 'help',
      title: t('menuBarHelp'),
      actions: [
        action('help_center', t('helpCenter')),
        action('whats_new', t('whatsNew')),
        action('contact_support', t('menuBarContactSupport')),
        action('check_update', t(updateItem.titleKey), !updateItem.disabled),
      ],
    },
  ]
}

export async function runMenuCommand(
  command: MenuCommand,
  hasSidebar: boolean,

  openScribe: () => void
) {
  switch (command) {
    case 'speak_update':
      openScribe()
      break
    case 'preferences':
      if (hasSidebar) {
        navigationRef.dispatch(
          CommonActions.navigate({
            name: 'Root',
            params: { screen: 'Settings' },
            pop: true,
          })
        )
      } else {
        navigationRef.navigate('SettingsMenu')
      }
      break
    case 'log_visit':
      navigationRef.navigate('Log Visit')
      break
    case 'add_time':
      navigationRef.navigate('Add Time')
      break
    case 'new_contact':
      navigationRef.navigate('Contact Form', { id: Crypto.randomUUID() })
      break
    case 'new_plan':
      navigationRef.navigate('PlanDay', {})
      break
    case 'backup_restore':
      navigationRef.navigate('Import and Export')
      break
    case 'find_contact':
      navigationRef.dispatch(
        CommonActions.navigate({
          name: 'Root',
          pop: true,
          params: {
            screen: 'Contacts',
            params: { view: 'list', focusSearch: true },
          },
        })
      )
      break
    case 'help_center':
      navigationRef.navigate('FAQ')
      break
    case 'whats_new':
      navigationRef.navigate('Whats New')
      break
    case 'contact_support':
      await openURL(`mailto:${email}`)
      break
    case 'check_update':
      return runAppUpdateAction()
  }
}
