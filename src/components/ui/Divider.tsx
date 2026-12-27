import { DimensionValue, View, ViewProps } from 'react-native'
import useTheme from '@/contexts/theme'

interface Props extends ViewProps {
  marginHorizontal?: DimensionValue
  marginVertical?: DimensionValue
  borderStyle?: 'solid' | 'dotted' | 'dashed' | undefined
  borderWidth?: number
  vertical?: boolean
}

const Divider = ({
  marginVertical,
  marginHorizontal,
  borderWidth = 1,
  borderStyle,
  vertical,
  style,
  ...rest
}: Props) => {
  const theme = useTheme()

  return (
    <View
      style={[
        {
          width: vertical ? borderWidth : '100%',
          height: vertical ? '100%' : borderWidth,
          borderColor: theme.colors.border,
          borderTopWidth: vertical ? undefined : borderWidth,
          borderStartWidth: vertical ? borderWidth : undefined,
          borderStyle,
          marginVertical,
          marginHorizontal,
        },
        style,
      ]}
      {...rest}
    />
  )
}

export default Divider
