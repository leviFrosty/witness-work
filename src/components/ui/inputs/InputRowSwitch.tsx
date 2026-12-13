import Switch from '@/components/ui/Switch'
import InputRowContainer, {
  InputRowContainerProps,
} from '@/components/ui/inputs/InputRowContainer'

interface Props
  extends Pick<
    InputRowContainerProps,
    'labelTrailing' | 'info' | 'lastInSection' | 'leftIcon' | 'indented'
  > {
  label: string

  description?: string
  value: boolean
  onValueChange: (value: boolean) => void
  disabled?: boolean
  testID?: string
}

export default function InputRowSwitch({
  value,
  onValueChange,
  disabled,
  testID,
  ...props
}: Props) {
  return (
    <InputRowContainer
      {...props}
      labelReadByControl
      descriptionReadByControl
      onRowPress={disabled ? undefined : () => onValueChange(!value)}
      controlStyle={{ width: 'auto', flexShrink: 0 }}
    >
      <Switch
        testID={testID}
        disabled={disabled}
        accessibilityLabel={props.label}
        accessibilityHint={props.description}
        value={value}
        onValueChange={onValueChange}
      />
    </InputRowContainer>
  )
}
