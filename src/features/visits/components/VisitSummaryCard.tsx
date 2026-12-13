import {
  BookOpen as BookOpenIcon,
  DoorClosed as DoorClosedIcon,
  MessageCircle as MessageCircleIcon,
} from 'lucide-react-native'
import { View } from 'react-native'
import RichNote from '@/components/RichNote'
import Avatar from '@/components/ui/Avatar'
import AvatarGroup from '@/components/ui/AvatarGroup'
import Text from '@/components/ui/MyText'
import StatusCaption from '@/components/ui/StatusCaption'
import useTheme from '@/contexts/theme'
import { activeCustomFieldDefs } from '@/lib/customFields'
import { formatRelative } from '@/lib/dates'
import i18n from '@/lib/locales'
import { hasNote } from '@/lib/richText/notes'
import useConversations from '@/stores/conversationStore'
import type { Visit } from '@/types/visit'
import DetailsCard, {
  DETAILS_CARD_EDGE,
} from '@/features/visits/components/DetailsCard'
import {
  detailsDateTime,
  outcomeLabel,
} from '@/features/visits/lib/visitDetails'

function formatNameList(names: string[]): string {
  const clean = names.map((n) => n.trim()).filter(Boolean)
  if (clean.length <= 1) return clean[0] ?? ''
  if (clean.length === 2) return `${clean[0]} & ${clean[1]}`
  return `${clean.slice(0, -1).join(', ')} & ${clean[clean.length - 1]}`
}

export default function VisitSummaryCard({
  visit,
  showAuthor = false,
  myMemberId,
}: {
  visit: Visit
  showAuthor?: boolean
  myMemberId?: string
}) {
  const theme = useTheme()
  const fieldDefs = useConversations((state) => state.conversationFieldDefs)
  const updateConversation = useConversations(
    (state) => state.updateConversation
  )
  const date = new Date(visit.date)
  const fields = activeCustomFieldDefs(fieldDefs).flatMap((def) => {
    const value = visit.customFields?.[def.id]?.trim()
    return value ? [{ id: def.id, label: def.label, value }] : []
  })
  const icon = visit.notAtHome
    ? DoorClosedIcon
    : visit.isBibleStudy
      ? BookOpenIcon
      : MessageCircleIcon
  const textStyle = { fontSize: theme.fontSize('sm') + 1, lineHeight: 19 }

  const attribution = (() => {
    if (!showAuthor) return null
    const you = i18n.t('sharedContacts.visitedByYou')
    const people: {
      key: string
      name: string
      displayName: string
      isMe: boolean
      color?: string
    }[] = []
    if (visit.authorName) {
      const isMe = Boolean(myMemberId && visit.authorMemberId === myMemberId)
      people.push({
        key: visit.authorMemberId ?? `author-${visit.authorName}`,
        name: visit.authorName,
        displayName: isMe ? you : visit.authorName,
        isMe,
        color: visit.authorColor,
      })
    }
    for (const co of visit.coVisitors ?? []) {
      if (people.some((p) => p.key === co.memberId)) continue
      const isMe = Boolean(myMemberId && co.memberId === myMemberId)
      people.push({
        key: co.memberId,
        name: co.name,
        displayName: isMe ? you : co.name,
        isMe,
        color: co.color,
      })
    }
    if (people.length === 0) return null
    if (people.length === 1 && people[0].isMe && !visit.editedByName)
      return null
    const names = formatNameList(people.map((p) => p.displayName))
    const label = visit.notAtHome
      ? i18n.t('sharedContacts.triedBy', { names })
      : i18n.t('sharedContacts.visitedBy', { names })
    return { people, label }
  })()

  return (
    <DetailsCard
      testID='visit-details-visit'
      style={{ paddingHorizontal: DETAILS_CARD_EDGE + 2, gap: 6 }}
    >
      <StatusCaption
        icon={icon}
        text={`${outcomeLabel(visit)} · ${formatRelative(date)}`}
      />
      <Text
        accessibilityRole='header'
        style={{
          fontSize: theme.fontSize('lg'),
          fontFamily: theme.fonts.semiBold,
        }}
      >
        {detailsDateTime(date)}
      </Text>
      {hasNote(visit) ? (
        <View style={{ paddingTop: 2 }}>
          <RichNote
            note={visit}
            style={textStyle}
            onChange={(fields) => updateConversation({ ...visit, ...fields })}
          />
        </View>
      ) : null}
      {fields.length > 0 ? (
        <View style={{ gap: 2, paddingTop: 2 }}>
          {fields.map((field) => (
            <Text key={field.id} selectable style={textStyle}>
              <Text
                style={{
                  fontFamily: theme.fonts.semiBold,
                  color: theme.colors.textAlt,
                }}
              >
                {`${i18n.t('customFieldLabel', { label: field.label })} `}
              </Text>
              {field.value}
            </Text>
          ))}
        </View>
      ) : null}
      {attribution ? (
        <View
          testID={`visit-summary-author-${visit.id}`}
          style={{
            paddingTop: 6,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <AvatarGroup size={20} ringColor={theme.colors.card}>
            {attribution.people.slice(0, 3).map((person) => (
              <Avatar
                key={person.key}
                avatar={{ type: 'none', value: '' }}
                name={person.name}
                size={20}
                background={person.color}
              />
            ))}
          </AvatarGroup>
          <Text
            style={{
              flex: 1,
              fontSize: theme.fontSize('xs') + 1,
              color: theme.colors.textAlt,
            }}
          >
            {attribution.label}
            {visit.editedByName
              ? ` · ${i18n.t('sharedContacts.editedBy', {
                  name: visit.editedByName,
                })}`
              : ''}
          </Text>
        </View>
      ) : null}
    </DetailsCard>
  )
}
