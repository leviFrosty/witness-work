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
import { useLab } from '@/lib/labs'
import i18n from '@/lib/locales'
import { resolveScopedSettings } from '@/lib/scopedSettings'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import {
  type ContactAccessSettings,
  type ContactFollowUpChangesAccess,
  DEFAULT_CONTACT_ACCESS,
} from '@/types/contact'
import BuddiesSection from '@/features/buddies/components/BuddiesSection'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import { useBuddySettingsScope } from '@/features/buddies/hooks/useBuddySettingsScope'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import type { Buddy } from '@/features/buddies/lib/state'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'

function toSubject(buddy: Buddy): ScopedSubject {
  const name = buddyDisplayName(buddy)
  return {
    id: buddy.inboxId,
    name,
    renderAvatar: (size) => (
      <BuddyAvatar
        avatar={buddy.avatar}
        name={name}
        color={buddy}
        size={size}
      />
    ),
  }
}

function useBuddyContactSetting<K extends keyof ContactAccessSettings>(
  key: K
): ScopedSettingModel<ContactAccessSettings[K]> {
  const { buddy, record } = useBuddySettingsScope()
  const defaults = useSharedContactsStore((s) => s.contactAccessDefaults)
  const overridesMap = useSharedContactsStore(
    (s) => s.buddyContactAccessOverrides
  )
  const setDefaults = useSharedContactsStore((s) => s.setContactAccessDefaults)
  const setBuddySetting = useSharedContactsStore(
    (s) => s.setBuddyContactAccessSetting
  )
  const setBuddyOverrides = useSharedContactsStore(
    (s) => s.setBuddyContactAccessOverrides
  )
  const buddies = useBuddies((s) => s.buddies)
  const mergedDefaults = { ...DEFAULT_CONTACT_ACCESS, ...defaults }

  if (!buddy) {
    const previous = mergedDefaults[key]
    return {
      value: previous,
      source: 'all',
      inherited: previous,
      overriddenBy: buddies.flatMap((other) => {
        const val = overridesMap[other.inboxId]?.[key]
        return other.status === 'active' && val !== undefined
          ? [
              {
                subject: toSubject(other),
                value: val as ContactAccessSettings[K],
              },
            ]
          : []
      }),
      set: (value) => {
        if (value === previous) return
        record({
          inboxId: null,
          revert: () => setDefaults({ [key]: previous }),
        })
        setDefaults({ [key]: value })
      },
    }
  }

  const { inboxId } = buddy
  const previousOverrides = overridesMap[inboxId]
  const resolved = resolveScopedSettings(mergedDefaults, previousOverrides)

  const change = (value: ContactAccessSettings[K] | undefined) => {
    record({
      inboxId,
      revert: () => setBuddyOverrides(inboxId, previousOverrides),
    })
    setBuddySetting(inboxId, key, value)
  }

  return {
    value: resolved.settings[key],
    source: resolved.sources[key],
    inherited: mergedDefaults[key],
    overriddenBy: [],
    set: (value) => {
      if (
        value === resolved.settings[key] &&
        resolved.sources[key] === 'subject'
      )
        return
      change(value)
    },
    reset:
      resolved.sources[key] === 'subject' ? () => change(undefined) : undefined,
  }
}

export default function BuddiesContactsSharingSection() {
  const labOn = useLab('sharedContacts')
  const { buddy, select } = useBuddySettingsScope()
  const history = useBuddyContactSetting('history')
  const historyNotes = useBuddyContactSetting('historyNotes')
  const logVisits = useBuddyContactSetting('logVisits')
  const followUps = useBuddyContactSetting('followUps')
  const followUpChanges = useBuddyContactSetting('followUpChanges')
  const contactChannels = useBuddyContactSetting('contactChannels')

  if (!labOn) return null

  const subject = buddy ? toSubject(buddy) : null
  const changeChoices: {
    value: ContactFollowUpChangesAccess
    label: string
  }[] = [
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

  return (
    <BuddiesSection title={i18n.t('sharedContacts.accessSectionTitle')}>
      <SharedScopedSwitchRow
        setting={history}
        subject={subject}
        onSelectSubject={select}
        leftIcon={HistoryIcon}
        label={i18n.t('sharedContacts.accessPastVisits')}
        info={i18n.t('sharedContacts.accessPastVisitsInfo')}
      />
      {history.value ? (
        <SharedScopedSwitchRow
          setting={historyNotes}
          subject={subject}
          onSelectSubject={select}
          indented
          label={i18n.t('sharedContacts.accessPastNotes')}
        />
      ) : null}
      <SharedScopedSwitchRow
        setting={logVisits}
        subject={subject}
        onSelectSubject={select}
        leftIcon={NotebookPenIcon}
        label={i18n.t('sharedContacts.accessLogVisits')}
      />
      <SharedScopedSwitchRow
        setting={followUps}
        subject={subject}
        onSelectSubject={select}
        leftIcon={CalendarClockIcon}
        label={i18n.t('sharedContacts.accessFollowUps')}
      />
      {followUps.value ? (
        <SharedScopedSelectRow
          setting={followUpChanges}
          subject={subject}
          onSelectSubject={select}
          indented
          label={i18n.t('sharedContacts.accessFollowUpChanges')}
          choices={changeChoices}
        />
      ) : null}
      <SharedScopedSwitchRow
        setting={contactChannels}
        subject={subject}
        onSelectSubject={select}
        leftIcon={PhoneIcon}
        label={i18n.t('sharedContacts.accessPhoneEmail')}
        lastInSection
      />
    </BuddiesSection>
  )
}
