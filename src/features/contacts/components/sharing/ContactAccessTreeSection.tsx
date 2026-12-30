import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { UserRoundMinus as UserRoundMinusIcon } from 'lucide-react-native'
import { renderContactAccessRows } from '@/components/ContactAccessRows'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import Section from '@/components/ui/inputs/Section'
import ScopedBar from '@/components/ui/scoped/ScopedBar'
import type {
  ScopedSettingModel,
  ScopedSubject,
} from '@/components/ui/scoped/ScopedSettingTypes'
import { useSharedContacts } from '@/contexts/sharedContacts'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { resolveScopedSettings } from '@/lib/scopedSettings'
import useSharedContactsStore from '@/stores/sharedContactsStore'
import {
  type Contact,
  type ContactAccessSettings,
  DEFAULT_CONTACT_ACCESS,
  type SharedContactMember,
} from '@/types/contact'
import SharedPersonAvatar from '@/features/contacts/components/sharing/SharedPersonAvatar'
import SharedSectionTitle from '@/features/contacts/components/sharing/SharedSectionTitle'

const ACCESS_KEYS: (keyof ContactAccessSettings)[] = [
  'history',
  'historyNotes',
  'logVisits',
  'followUps',
  'followUpChanges',
  'contactChannels',
]

function memberToSubject(member: SharedContactMember): ScopedSubject {
  return {
    id: member.memberId,
    name: member.name,
    renderAvatar: (size) => (
      <SharedPersonAvatar
        name={member.name}
        avatar={member.avatar}
        color={member.color}
        size={size}
      />
    ),
  }
}

export default function ContactAccessTreeSection({
  contact,
  initialAccess,
  onInitialAccessChange,
  focusedMemberId,
  onFocusMemberChange,
  onStopMember,
}: {
  contact: Contact
  initialAccess: Partial<ContactAccessSettings>
  onInitialAccessChange: (patch: Partial<ContactAccessSettings>) => void
  focusedMemberId?: string | null
  onFocusMemberChange?: (memberId: string | null) => void
  onStopMember?: (memberId: string, memberName: string) => void
}) {
  const theme = useTheme()
  const { updateContactAccess } = useSharedContacts()
  const storeDefaults = useSharedContactsStore((s) => s.contactAccessDefaults)
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(
    focusedMemberId ?? null
  )

  useEffect(() => {
    if (focusedMemberId !== undefined) {
      setSelectedMemberId(focusedMemberId)
    }
  }, [focusedMemberId])

  const shared = contact.shared
  const collaborators = (shared?.members ?? []).filter(
    (m) => m.role !== 'owner' && m.memberId !== shared?.myMemberId
  )
  const activeMember =
    collaborators.find((m) => m.memberId === selectedMemberId) ?? null

  useEffect(() => {
    if (selectedMemberId && !activeMember) {
      setSelectedMemberId(null)
    }
  }, [selectedMemberId, activeMember])

  const selectMember = (nextId: string | null) => {
    setSelectedMemberId(nextId)
    onFocusMemberChange?.(nextId)
  }

  const defaults: ContactAccessSettings = {
    ...DEFAULT_CONTACT_ACCESS,
    ...(shared?.accessDefaults ?? storeDefaults),
    ...(!shared ? initialAccess : {}),
  }
  const overridesMap = shared?.accessOverrides ?? {}

  function buildSetting<K extends keyof ContactAccessSettings>(
    key: K
  ): ScopedSettingModel<ContactAccessSettings[K]> {
    if (!activeMember) {
      const val = defaults[key]
      return {
        value: val,
        source: 'all',
        inherited: val,
        overriddenBy: collaborators.flatMap((other) => {
          const otherVal = overridesMap[other.memberId]?.[key]
          return otherVal !== undefined
            ? [
                {
                  subject: memberToSubject(other),
                  value: otherVal as ContactAccessSettings[K],
                },
              ]
            : []
        }),
        set: (next) => {
          if (next === val) return
          if (!shared) return onInitialAccessChange({ [key]: next })
          void updateContactAccess({
            contactId: contact.id,
            memberId: null,
            patch: { [key]: next },
          })
        },
      }
    }

    const memberOverrides = overridesMap[activeMember.memberId]
    const resolved = resolveScopedSettings(defaults, memberOverrides)
    return {
      value: resolved.settings[key],
      source: resolved.sources[key],
      inherited: defaults[key],
      overriddenBy: [],
      set: (next) => {
        if (
          next === resolved.settings[key] &&
          resolved.sources[key] === 'subject'
        ) {
          return
        }
        void updateContactAccess({
          contactId: contact.id,
          memberId: activeMember.memberId,
          patch: { [key]: next },
        })
      },
      reset:
        resolved.sources[key] === 'subject'
          ? () => {
              void updateContactAccess({
                contactId: contact.id,
                memberId: activeMember.memberId,
                patch: {},
                resetKeys: [key],
              })
            }
          : undefined,
    }
  }

  const history = buildSetting('history')
  const historyNotes = buildSetting('historyNotes')
  const logVisits = buildSetting('logVisits')
  const followUps = buildSetting('followUps')
  const followUpChanges = buildSetting('followUpChanges')
  const contactChannels = buildSetting('contactChannels')

  const subject = activeMember ? memberToSubject(activeMember) : null
  const allLabel = i18n.t('sharedContacts.accessAllPeople')
  const chooseLabel = i18n.t('sharedContacts.accessChoosePerson')

  const scopeItems = collaborators.map((m) => ({
    id: m.memberId,
    name: m.name,
    ownCount: Object.keys(overridesMap[m.memberId] ?? {}).length,
  }))

  return (
    <View style={{ gap: 10 }}>
      <SharedSectionTitle>
        {i18n.t('sharedContacts.permissionsSectionTitle')}
      </SharedSectionTitle>
      {scopeItems.length > 0 ? (
        <ScopedBar
          items={scopeItems}
          selectedId={activeMember?.memberId ?? null}
          onSelect={selectMember}
          allLabel={allLabel}
          chooseLabel={chooseLabel}
          paddingHorizontal={15}
          onResetAll={() => {
            if (!activeMember) return
            void updateContactAccess({
              contactId: contact.id,
              memberId: activeMember.memberId,
              patch: {},
              resetKeys: ACCESS_KEYS,
            })
          }}
        />
      ) : null}
      <Section>
        {renderContactAccessRows({
          settings: {
            history,
            historyNotes,
            logVisits,
            followUps,
            followUpChanges,
            contactChannels,
          },
          subject,
          onSelectSubject: selectMember,
          allLabel,
          testIDPrefix: 'contact-access',
        })}
      </Section>
      {activeMember && onStopMember ? (
        <Section>
          <InputRowButton
            testID={`contact-access-stop-${activeMember.memberId}`}
            leftIcon={UserRoundMinusIcon}
            leftIconColor={theme.colors.error}
            label={i18n.t('sharedContacts.stopSharingPerson', {
              name: activeMember.name,
            })}
            onPress={() =>
              onStopMember(activeMember.memberId, activeMember.name)
            }
            lastInSection
          />
        </Section>
      ) : null}
    </View>
  )
}
