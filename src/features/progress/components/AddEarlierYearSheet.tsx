import { useEffect, useRef, useState } from 'react'
import { Platform, View } from 'react-native'
import Sheet from '@/components/ui/Sheet'

import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { formatPlainNumber } from '@/lib/numbers'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { webFocusHeader } from '@/components/ui/webFocus'
import WheelPicker from '@/components/ui/WheelPicker'

interface AddEarlierYearSheetProps {
  open: boolean

  availableEndYears: number[]

  onConfirm: (endYear: number) => void

  onClose: () => void
}

const formatPickerLabel = (endYear: number): string =>
  i18n.t('scheduleCalendar.serviceYearSpan', {
    start: formatPlainNumber(endYear - 1),
    end: formatPlainNumber(endYear),
  })

const AddEarlierYearSheet = ({
  open,
  availableEndYears,
  onConfirm,
  onClose,
}: AddEarlierYearSheetProps) => {
  const theme = useTheme()

  const initialValue = availableEndYears[0]
  const [draftValue, setDraftValue] = useState<number | undefined>(initialValue)
  const draftRef = useRef(initialValue)

  useEffect(() => {
    if (open) {
      draftRef.current = availableEndYears[0]
      setDraftValue(availableEndYears[0])
    }
  }, [open, availableEndYears])

  const handleDraftChange = (next: number) => {
    draftRef.current = next
    setDraftValue(next)
  }

  const handleConfirm = () => {
    if (draftRef.current !== undefined) onConfirm(draftRef.current)
  }

  const edge = (MIN_TOUCH_TARGET - 20) / 2

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      backgroundColor={theme.colors.background}
      accessibilityLabel={i18n.t('addEarlierYear')}
    >
      <View
        {...webFocusHeader}
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <Text
          accessibilityRole='header'
          style={{ fontSize: 16, fontFamily: theme.fonts.semiBold }}
        >
          {i18n.t('addEarlierYear')}
        </Text>
        <Button
          noTransform
          onPress={handleConfirm}
          style={{
            minWidth: MIN_TOUCH_TARGET,
            minHeight: MIN_TOUCH_TARGET,
            justifyContent: 'center',
            alignItems: 'flex-end',
            paddingHorizontal: edge,
            marginHorizontal: -edge,
          }}
        >
          <Text
            style={{
              color: theme.colors.accent,
              fontSize: 16,
              fontFamily: theme.fonts.semiBold,
            }}
          >
            {i18n.t('add')}
          </Text>
        </Button>
      </View>
      {draftValue !== undefined ? (
        <View
          style={{
            paddingHorizontal: 16,
            paddingTop: Platform.OS === 'web' ? 16 : 0,
            paddingBottom: Platform.OS === 'web' ? 4 : 0,
          }}
        >
          <WheelPicker
            data={availableEndYears.map((endYear) => ({
              label: formatPickerLabel(endYear),
              value: endYear,
            }))}
            value={draftValue}
            onValueChange={handleDraftChange}
            accessibilityLabel={i18n.t('serviceYear')}
          />
        </View>
      ) : null}
    </Sheet>
  )
}

export default AddEarlierYearSheet
