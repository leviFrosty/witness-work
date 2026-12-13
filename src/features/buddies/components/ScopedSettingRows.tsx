import type { AppIcon } from '@/components/ui/LucideIcon'
import {
  SharedScopedSelectRow,
  SharedScopedSwitchRow,
} from '@/components/ui/scoped/ScopedSettingRows'
import type {
  ScopedSettingModel,
  ScopedSubject,
} from '@/components/ui/scoped/ScopedSettingTypes'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import {
  type ScopedSetting,
  useBuddySettingsScope,
} from '@/features/buddies/hooks/useBuddySettingsScope'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'
import type { Buddy } from '@/features/buddies/lib/state'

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

function toModel<T>(setting: ScopedSetting<T>): ScopedSettingModel<T> {
  return {
    value: setting.value,
    source: setting.source === 'buddy' ? 'subject' : 'all',
    inherited: setting.inherited,
    overriddenBy: setting.overriddenBy.map(({ buddy, value }) => ({
      subject: toSubject(buddy),
      value,
    })),
    set: setting.set,
    reset: setting.reset,
  }
}

export function ScopedSwitchRow({
  setting,
  label,
  info,
  description,
  leftIcon,
  indented,
  lastInSection,
}: {
  setting: ScopedSetting<boolean>
  label: string
  info?: string
  description?: string
  leftIcon?: AppIcon
  indented?: boolean
  lastInSection?: boolean
}) {
  const { buddy, select } = useBuddySettingsScope()
  return (
    <SharedScopedSwitchRow
      setting={toModel(setting)}
      subject={buddy ? toSubject(buddy) : null}
      onSelectSubject={select}
      label={label}
      info={info}
      description={description}
      leftIcon={leftIcon}
      indented={indented}
      lastInSection={lastInSection}
    />
  )
}

export function ScopedSelectRow<T extends string>({
  setting,
  label,
  info,
  choices,
  indented,
  lastInSection,
}: {
  setting: ScopedSetting<T>
  label: string
  info?: string
  choices: { value: T; label: string }[]
  indented?: boolean
  lastInSection?: boolean
}) {
  const { buddy, select } = useBuddySettingsScope()
  return (
    <SharedScopedSelectRow
      setting={toModel(setting)}
      subject={buddy ? toSubject(buddy) : null}
      onSelectSubject={select}
      label={label}
      info={info}
      choices={choices}
      indented={indented}
      lastInSection={lastInSection}
    />
  )
}
