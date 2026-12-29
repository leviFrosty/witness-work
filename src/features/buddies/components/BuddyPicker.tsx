import { useState } from 'react'
import SearchField from '@/components/ui/SearchField'
import { activeBuddiesForList } from '@/features/buddies/lib/buddyList'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { Pressable, View } from 'react-native'
import { Check as CheckIcon } from 'lucide-react-native'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import PointerHover from '@/components/ui/PointerHover'
import { AvatarBadge } from '@/components/ui/Avatar'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import BuddyAvatar from '@/features/buddies/components/BuddyAvatar'
import ShareReplyBadge from '@/components/ShareReplyBadge'
import useBuddiesEnabled from '@/features/buddies/hooks/useBuddiesEnabled'
import { attendanceLabel } from '@/lib/buddyAttendanceText'
import type { Attendance } from '@/lib/buddyAttendance'
import { useBuddies } from '@/features/buddies/stores/buddiesStore'
import { buddyDisplayName } from '@/features/buddies/lib/buddyProfile'

type Props = {
  value: string[]
  onChange: (inboxIds: string[]) => void

  description?: string

  attendance?: Record<string, Attendance>
  lastInSection?: boolean

  chipsOnly?: boolean
  hints?: Record<string, string>
  availableIds?: string[]
}

export default function BuddyPicker({
  value,
  onChange,
  description,
  attendance,
  lastInSection,
  chipsOnly,
  hints,
  availableIds,
}: Props) {
  const theme = useTheme()
  const enabled = useBuddiesEnabled()
  const [query, setQuery] = useState('')
  const roster = useBuddies((state) => state.buddies)
  const active = activeBuddiesForList(
    availableIds
      ? roster.filter((b) => availableIds.includes(b.inboxId))
      : roster
  )
  if (!enabled || active.length === 0) return null
  const searchable = active.length > 5
  const buddies =
    searchable && query.trim() ? activeBuddiesForList(active, query) : active

  if (hints)
    buddies.sort(
      (a, b) => Number(!!hints[b.inboxId]) - Number(!!hints[a.inboxId])
    )
  const selected = new Set(value)
  const toggle = (inboxId: string) =>
    onChange(
      selected.has(inboxId)
        ? value.filter((id) => id !== inboxId)
        : [...value, inboxId]
    )

  const chips = (
    <View style={{ gap: 10 }}>
      {searchable && (
        <SearchField
          query={query}
          onChangeQuery={setQuery}
          placeholder={i18n.t('buddies_search')}
          testID='buddy-picker-search'
        />
      )}
      {searchable && !!query.trim() && selected.size > 0 && (
        <Text
          style={{
            color: theme.colors.textAlt,
            fontSize: theme.fontSize('sm'),
          }}
        >
          {i18n.t('selectedCount', { count: selected.size })}
        </Text>
      )}
      {!buddies.length && (
        <Text
          accessibilityLiveRegion='polite'
          style={{ color: theme.colors.textAlt }}
        >
          {i18n.t('buddies_noResults')}
        </Text>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {buddies.map((buddy) => {
          const isSelected = selected.has(buddy.inboxId)
          const reply = isSelected ? attendance?.[buddy.inboxId] : undefined
          const status = reply ? attendanceLabel(reply) : hints?.[buddy.inboxId]
          return (
            <PointerHover key={buddy.inboxId} effect='highlight'>
              <Pressable
                onPress={() => toggle(buddy.inboxId)}
                accessibilityRole='checkbox'
                accessibilityState={{ checked: isSelected }}
                aria-checked={isSelected}
                accessibilityLabel={
                  status
                    ? `${buddyDisplayName(buddy)}, ${status}`
                    : buddyDisplayName(buddy)
                }
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  minHeight: MIN_TOUCH_TARGET,
                  maxWidth: '100%',
                  paddingLeft: 6,
                  paddingRight: 12,
                  paddingVertical: 5,
                  borderRadius: 999,
                  borderCurve: 'continuous',
                  borderWidth: 1,
                  borderColor: isSelected
                    ? theme.colors.accent
                    : theme.colors.border,
                  backgroundColor: isSelected
                    ? theme.colors.accentTranslucent
                    : undefined,
                }}
              >
                <BuddyAvatar
                  avatar={buddy.avatar}
                  name={buddyDisplayName(buddy)}
                  color={buddy}
                  size={24}
                >
                  {reply ? (
                    <ShareReplyBadge status={reply} />
                  ) : isSelected ? (
                    <AvatarBadge color={theme.colors.accent} icon={CheckIcon} />
                  ) : null}
                </BuddyAvatar>
                <Text
                  style={{ flexShrink: 1, fontFamily: theme.fonts.semiBold }}
                >
                  {buddyDisplayName(buddy)}
                </Text>
                {status && !reply && (
                  <Text
                    style={{
                      flexShrink: 1,
                      color: theme.colors.textAlt,
                      fontSize: theme.fontSize('sm'),
                    }}
                  >
                    {status}
                  </Text>
                )}
              </Pressable>
            </PointerHover>
          )
        })}
      </View>
    </View>
  )

  if (chipsOnly) return chips

  return (
    <InputRowContainer
      label={i18n.t('buddies_inviteBuddies')}
      info={description}
      controlWidth='full'
      lastInSection={lastInSection}
      style={{ gap: 10 }}
    >
      {chips}
    </InputRowContainer>
  )
}
