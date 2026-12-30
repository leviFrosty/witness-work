import type { ReactNode } from 'react'
import { View } from 'react-native'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import StatusCaption from '@/components/ui/StatusCaption'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { formatRelative, formatTime } from '@/lib/dates'
import i18n from '@/lib/locales'
import { relativeDayLabel, visitDayLabel } from '@/lib/visitDates'

type Props = {
  date: Date
  topic?: string
  caption?: string
  action?: ReactNode
  onEdit?: () => void
  onSuggest?: () => void
  testID: string
}

export default function UpcomingFollowUp({
  date,
  topic,
  caption,
  action,
  onEdit,
  onSuggest,
  testID,
}: Props) {
  const theme = useTheme()
  const day = relativeDayLabel(date)
  const status =
    caption ??
    (day !== visitDayLabel(date)
      ? i18n.t('contactDetails.upNextSoon')
      : i18n.t('contactDetails.upNext', { countdown: formatRelative(date) }))
  const when = i18n.t('contactDetails.upNextWhen', {
    day,
    time: formatTime(date),
  })
  const details = (
    <View style={{ flexShrink: 1, flexGrow: 1, minWidth: 0, gap: 6 }}>
      {!action ? <StatusCaption text={status} /> : null}
      <Text
        style={{ fontSize: theme.fontSize('xl'), fontFamily: theme.fonts.bold }}
      >
        {when}
      </Text>
      {topic ? (
        <Text style={{ fontSize: theme.fontSize('sm') + 1, lineHeight: 19 }}>
          {topic}
        </Text>
      ) : null}
    </View>
  )
  const onPress = onEdit ?? onSuggest
  const content = onPress ? (
    <Button
      testID={testID}
      onPress={onPress}
      accessibilityRole='button'
      accessibilityLabel={[
        !action && status,
        when,
        topic,
        onEdit
          ? i18n.t('editFollowUp_title')
          : i18n.t('sharedContacts.suggestTimeShort'),
      ]
        .filter(Boolean)
        .join(', ')}
      hitSlop={0}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: MIN_TOUCH_TARGET,
      }}
    >
      {details}
      <LucideIcon
        icon={ChevronForwardIcon}
        size={18}
        color={theme.colors.textAlt}
      />
    </Button>
  ) : (
    details
  )
  if (!action) return content
  return (
    <View style={{ gap: 8 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <StatusCaption text={status} />
        {action}
      </View>
      {content}
    </View>
  )
}
