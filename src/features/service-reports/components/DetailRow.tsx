import { StyleSheet, View } from 'react-native'
import Button from '@/components/ui/Button'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import { alignText } from '@/lib/direction'

const DetailRow = (props: {
  label: string
  value: string
  onPress: () => void

  divider?: boolean
  paddingX: number
  testID?: string
}) => {
  const theme = useTheme()
  return (
    <Button
      noTransform
      onPress={props.onPress}
      accessibilityRole='button'
      accessibilityLabel={props.label}
      accessibilityValue={{ text: props.value }}
      testID={props.testID}
    >
      {props.divider && (
        <View
          pointerEvents='none'
          style={{
            position: 'absolute',
            top: 0,
            start: props.paddingX,
            end: props.paddingX,
            height: StyleSheet.hairlineWidth,
            backgroundColor: theme.colors.border,
          }}
        />
      )}
      <View
        style={{
          minHeight: inputLayout.rowMinHeight,
          paddingHorizontal: props.paddingX,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Text
          style={{
            fontFamily: theme.fonts.medium,
            fontSize: theme.fontSize('md'),
            flexShrink: 0,
          }}
        >
          {props.label}
        </Text>
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            textAlign: alignText('end'),
            color: theme.colors.textAlt,
            fontSize: theme.fontSize('md'),
          }}
        >
          {props.value}
        </Text>
        <View style={{ width: 18, alignItems: 'center' }}>
          <LucideIcon
            icon={ChevronForwardIcon}
            size={16}
            color={theme.colors.textAlt}
          />
        </View>
      </View>
    </Button>
  )
}

export default DetailRow
