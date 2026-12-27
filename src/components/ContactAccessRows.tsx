import type { ReactNode } from 'react'
import {
  CalendarClock as CalendarClockIcon,
  History as HistoryIcon,
  NotebookPen as NotebookPenIcon,
  Phone as PhoneIcon,
} from 'lucide-react-native'
import {
  SharedScopedSelectRow,
  SharedScopedSwitchRow,
} from '@/components/ui/scoped/ScopedSettingRows'
import type {
  ScopedSettingModel,
  ScopedSubject,
} from '@/components/ui/scoped/ScopedSettingTypes'
import i18n from '@/lib/locales'
import type {
  ContactAccessSettings,
  ContactFollowUpChangesAccess,
} from '@/types/contact'

export type ContactAccessSettingModels = {
  [K in keyof ContactAccessSettings]: ScopedSettingModel<
    ContactAccessSettings[K]
  >
}

export const contactFollowUpChangeChoices = (): {
  value: ContactFollowUpChangesAccess
  label: string
}[] => [
  {
    value: 'edit',
    label: i18n.t('sharedContacts.accessChangesEdit'),
  },
  {
    value: 'suggest',
    label: i18n.t('sharedContacts.accessChangesSuggest'),
  },
  {
    value: 'view',
    label: i18n.t('sharedContacts.accessChangesView'),
  },
]

export function renderContactAccessRows({
  settings,
  subject,
  onSelectSubject,
  allLabel,
  testIDPrefix,
}: {
  settings: ContactAccessSettingModels
  subject: ScopedSubject | null
  onSelectSubject?: (id: string | null) => void
  allLabel?: string
  testIDPrefix?: string
}): ReactNode[] {
  const changeChoices = contactFollowUpChangeChoices()
  const testID = (suffix: string) =>
    testIDPrefix ? `${testIDPrefix}-${suffix}` : undefined

  return [
    <SharedScopedSwitchRow
      key='history'
      testID={testID('history')}
      setting={settings.history}
      subject={subject}
      onSelectSubject={onSelectSubject}
      allLabel={allLabel}
      leftIcon={HistoryIcon}
      label={i18n.t('sharedContacts.accessPastVisits')}
      info={i18n.t('sharedContacts.accessPastVisitsInfo')}
    />,
    settings.history.value ? (
      <SharedScopedSwitchRow
        key='historyNotes'
        testID={testID('history-notes')}
        setting={settings.historyNotes}
        subject={subject}
        onSelectSubject={onSelectSubject}
        allLabel={allLabel}
        indented
        label={i18n.t('sharedContacts.accessPastNotes')}
      />
    ) : null,
    <SharedScopedSwitchRow
      key='logVisits'
      testID={testID('log-visits')}
      setting={settings.logVisits}
      subject={subject}
      onSelectSubject={onSelectSubject}
      allLabel={allLabel}
      leftIcon={NotebookPenIcon}
      label={i18n.t('sharedContacts.accessLogVisits')}
    />,
    <SharedScopedSwitchRow
      key='followUps'
      testID={testID('follow-ups')}
      setting={settings.followUps}
      subject={subject}
      onSelectSubject={onSelectSubject}
      allLabel={allLabel}
      leftIcon={CalendarClockIcon}
      label={i18n.t('sharedContacts.accessFollowUps')}
    />,
    settings.followUps.value ? (
      <SharedScopedSelectRow
        key='followUpChanges'
        setting={settings.followUpChanges}
        subject={subject}
        onSelectSubject={onSelectSubject}
        allLabel={allLabel}
        indented
        label={i18n.t('sharedContacts.accessFollowUpChanges')}
        choices={changeChoices}
      />
    ) : null,
    <SharedScopedSwitchRow
      key='contactChannels'
      testID={testID('channels')}
      setting={settings.contactChannels}
      subject={subject}
      onSelectSubject={onSelectSubject}
      allLabel={allLabel}
      leftIcon={PhoneIcon}
      label={i18n.t('sharedContacts.accessPhoneEmail')}
      lastInSection
    />,
  ]
}
