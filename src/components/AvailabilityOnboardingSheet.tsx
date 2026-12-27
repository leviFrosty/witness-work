import { X as XIcon } from 'lucide-react-native'
import { useCallback, useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import Sheet from '@/components/ui/Sheet'
import Text from '@/components/ui/MyText'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import PointerHover from '@/components/ui/PointerHover'
import useTheme from '@/contexts/theme'
import useStartOfWeek from '@/hooks/useStartOfWeek'
import Haptics from '@/lib/haptics'
import i18n, { TranslationKey } from '@/lib/locales'
import { orderedWeekdays } from '@/lib/monthPlanner'
import { usePreferences } from '@/stores/preferences'
import { useShallow } from 'zustand/react/shallow'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  markSeenOnDismiss?: boolean
}

const WEEKDAY_KEYS: readonly TranslationKey[] = [
  'availability.weekday.sun',
  'availability.weekday.mon',
  'availability.weekday.tue',
  'availability.weekday.wed',
  'availability.weekday.thu',
  'availability.weekday.fri',
  'availability.weekday.sat',
]

const AvailabilityOnboardingSheet = ({
  open,
  onOpenChange,
  markSeenOnDismiss = true,
}: Props) => {
  const theme = useTheme()
  const startOfWeek = useStartOfWeek()
  const {
    offDays,
    meetingDays,
    setOffDays,
    setMeetingDays,
    setHasSeenAvailabilityOnboarding,
  } = usePreferences(
    useShallow((s) => ({
      offDays: s.offDays,
      meetingDays: s.meetingDays,
      setOffDays: s.setOffDays,
      setMeetingDays: s.setMeetingDays,
      setHasSeenAvailabilityOnboarding: s.setHasSeenAvailabilityOnboarding,
    }))
  )

  const [selected, setSelected] = useState<number[]>(offDays)
  const [meetings, setMeetings] = useState<number[]>(meetingDays)

  useEffect(() => {
    if (open) {
      setSelected(offDays)
      setMeetings(meetingDays)
    }
  }, [open, offDays, meetingDays])

  const toggle = useCallback((index: number) => {
    Haptics.selection()
    setSelected((prev) =>
      prev.includes(index) ? prev.filter((d) => d !== index) : [...prev, index]
    )
  }, [])

  const toggleMeeting = useCallback((index: number) => {
    Haptics.selection()
    setMeetings((prev) =>
      prev.includes(index) ? prev.filter((d) => d !== index) : [...prev, index]
    )
  }, [])

  const handleSave = useCallback(() => {
    setOffDays(selected.slice().sort((a, b) => a - b))
    setMeetingDays(meetings.slice().sort((a, b) => a - b))
    if (markSeenOnDismiss) setHasSeenAvailabilityOnboarding(true)
    onOpenChange(false)
  }, [
    selected,
    meetings,
    setOffDays,
    setMeetingDays,
    markSeenOnDismiss,
    setHasSeenAvailabilityOnboarding,
    onOpenChange,
  ])

  const handleSkip = useCallback(() => {
    if (markSeenOnDismiss) setHasSeenAvailabilityOnboarding(true)
    onOpenChange(false)
  }, [markSeenOnDismiss, setHasSeenAvailabilityOnboarding, onOpenChange])

  const weekdays = orderedWeekdays(startOfWeek)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <Sheet.ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <Text
            accessibilityRole='header'
            style={{
              fontSize: theme.fontSize('xl'),
              fontFamily: theme.fonts.semiBold,
              flexShrink: 1,
              paddingEnd: 12,
            }}
          >
            {i18n.t('availability.onboarding.title')}
          </Text>
          <IconButton
            frame
            noTransform
            icon={XIcon}
            onPress={handleSkip}
            accessibilityLabel={i18n.t('close')}
          />
        </View>
        <Text
          style={{
            color: theme.colors.textAlt,
            fontSize: theme.fontSize('sm'),
            lineHeight: theme.fontSize('sm') * 1.4,
          }}
        >
          {i18n.t('availability.onboarding.body')}
        </Text>

        <View style={{ flexDirection: 'row', gap: 6, paddingVertical: 4 }}>
          {weekdays.map((index) => {
            const isSelected = selected.includes(index)
            return (
              <PointerHover key={index} effect='highlight'>
                <Pressable
                  onPress={() => toggle(index)}
                  style={{
                    flex: 1,
                    height: 44,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: theme.numbers.borderRadiusMd,
                    borderWidth: 1,
                    borderColor: isSelected
                      ? theme.colors.text
                      : theme.colors.border,
                    backgroundColor: isSelected
                      ? theme.colors.backgroundLighter
                      : 'transparent',
                  }}
                  accessibilityRole='checkbox'
                  accessibilityState={{ checked: isSelected }}
                >
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={{
                      fontFamily: theme.fonts.semiBold,
                      color: isSelected
                        ? theme.colors.text
                        : theme.colors.textAlt,
                      fontSize: theme.fontSize('sm'),
                    }}
                  >
                    {i18n.t(WEEKDAY_KEYS[index])}
                  </Text>
                </Pressable>
              </PointerHover>
            )
          })}
        </View>

        <View style={{ gap: 8 }}>
          <Text
            style={{
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
            }}
          >
            {i18n.t('availability.onboarding.meetingDaysTitle')}
          </Text>
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: theme.fontSize('sm'),
              lineHeight: theme.fontSize('sm') * 1.4,
            }}
          >
            {i18n.t('availability.onboarding.meetingDaysBody')}
          </Text>
        </View>

        <View style={{ flexDirection: 'row', gap: 6, paddingVertical: 4 }}>
          {weekdays.map((index) => {
            const isMeeting = meetings.includes(index)
            return (
              <PointerHover key={`meeting-${index}`} effect='highlight'>
                <Pressable
                  onPress={() => toggleMeeting(index)}
                  style={{
                    flex: 1,
                    height: 44,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: theme.numbers.borderRadiusMd,
                    borderWidth: 1,
                    borderColor: isMeeting
                      ? theme.colors.warn
                      : theme.colors.border,
                    backgroundColor: isMeeting
                      ? theme.colors.warnTranslucent
                      : 'transparent',
                  }}
                  accessibilityRole='checkbox'
                  accessibilityState={{ checked: isMeeting }}
                >
                  <Text
                    adjustsFontSizeToFit
                    numberOfLines={1}
                    style={{
                      fontFamily: theme.fonts.semiBold,
                      color: isMeeting
                        ? theme.colors.warnText
                        : theme.colors.text,
                      fontSize: theme.fontSize('sm'),
                    }}
                  >
                    {i18n.t(WEEKDAY_KEYS[index])}
                  </Text>
                </Pressable>
              </PointerHover>
            )
          })}
        </View>

        <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
          <Button
            onPress={handleSkip}
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 44,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 999,
            }}
            noTransform
          >
            <Text
              style={{
                color: theme.colors.textAlt,
                fontFamily: theme.fonts.semiBold,
              }}
            >
              {i18n.t('availability.onboarding.skip')}
            </Text>
          </Button>
          <Button
            onPress={handleSave}
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 44,
              backgroundColor: theme.colors.accent,
              borderRadius: 999,
            }}
          >
            <Text
              style={{
                color: theme.colors.textInverse,
                fontFamily: theme.fonts.semiBold,
              }}
            >
              {i18n.t('availability.onboarding.save')}
            </Text>
          </Button>
        </View>
      </Sheet.ScrollView>
    </Sheet>
  )
}

export default AvailabilityOnboardingSheet
