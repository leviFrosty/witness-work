import { View } from 'react-native'
import InputRowContainer from '@/components/ui/inputs/InputRowContainer'
import DateTimePicker from '@/components/ui/DateTimePicker'

type ReminderTimeRowProps = {
  label: string
  minutes: number
  onChange: (minutes: number) => void
  lastInSection?: boolean
}

const ReminderTimeRow = ({
  label,
  minutes,
  onChange,
  lastInSection,
}: ReminderTimeRowProps) => {
  const today = new Date()

  return (
    <InputRowContainer label={label} lastInSection={lastInSection}>
      <View style={{ flex: 1, alignItems: 'flex-end' }}>
        <DateTimePicker
          value={
            new Date(
              today.getFullYear(),
              today.getMonth(),
              today.getDate(),
              0,
              minutes
            )
          }
          onChange={(_event, date) => {
            if (date) onChange(date.getHours() * 60 + date.getMinutes())
          }}
          iOSMode='time'
        />
      </View>
    </InputRowContainer>
  )
}

export default ReminderTimeRow
