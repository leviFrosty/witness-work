import ShareReplyBadge from '@/components/ShareReplyBadge'
import Avatar from '@/components/ui/Avatar'
import AvatarGroup, { AvatarGroupCount } from '@/components/ui/AvatarGroup'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import {
  attendanceText,
  attendanceDescription,
} from '@/lib/buddyAttendanceText'
import type { FollowUpPerson } from '@/lib/followUpPeople'
import i18n from '@/lib/locales'
import { resolvePersonAvatar } from '@/lib/resolvePersonAvatar'

export default function FollowUpAttendees({
  people = [],
  leadName,
  onManage,
  testID,
}: {
  people?: FollowUpPerson[]
  leadName?: string
  onManage?: () => void
  testID: string
}) {
  const theme = useTheme()
  if (!people.length && !leadName) return null
  const visible = people.slice(0, 3)
  const overflow = people.length - visible.length
  const buddiesSummary = people.length
    ? attendanceText(people)
    : i18n.t('sharedContacts.leadLabel', { name: leadName })
  return (
    <Button
      testID={testID}
      accessibilityLabel={
        people.length ? attendanceDescription(people) : buddiesSummary
      }
      onPress={onManage}
      disabled={!onManage}
      hitSlop={0}
      style={{
        minHeight: MIN_TOUCH_TARGET,
        marginVertical: -5,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
      }}
    >
      {visible.length > 0 ? (
        <AvatarGroup size={24} ringColor={theme.colors.card}>
          {visible.map((buddy) => (
            <Avatar
              key={buddy.id}
              name={buddy.name}
              avatar={resolvePersonAvatar(buddy.avatar)}
              background={buddy.color}
              size={24}
            >
              <ShareReplyBadge
                status={buddy.status}
                ringColor={theme.colors.card}
              />
            </Avatar>
          ))}
          {overflow > 0 ? <AvatarGroupCount count={overflow} /> : null}
        </AvatarGroup>
      ) : null}
      {buddiesSummary ? (
        <Text
          style={{
            flexShrink: 1,
            fontSize: theme.fontSize('sm'),
            fontFamily: theme.fonts.medium,
            color: theme.colors.textAlt,
          }}
        >
          {buddiesSummary}
        </Text>
      ) : null}
      {onManage ? (
        <LucideIcon
          icon={ChevronForwardIcon}
          size={15}
          color={theme.colors.textAlt}
        />
      ) : null}
    </Button>
  )
}
