import type { ComponentPropsWithRef } from 'react'
import { Platform, TextInput } from 'react-native'
import useTheme from '@/contexts/theme'
import { alignInput } from '@/lib/direction'
import { inputFontSize } from '@/lib/inputFontSize'

export default function SearchInput({
  style,
  placeholder,
  ...props
}: ComponentPropsWithRef<typeof TextInput>) {
  const theme = useTheme()
  return (
    <TextInput
      accessibilityLabel={placeholder}
      placeholder={placeholder}
      placeholderTextColor={theme.colors.textAlt}
      clearButtonMode='while-editing'
      enterKeyHint='search'
      {...(Platform.OS === 'web' && { blurOnSubmit: false })}
      {...props}
      style={[
        {
          flex: 1,
          color: theme.colors.text,
          fontFamily: theme.fonts.regular,
          fontSize: inputFontSize(theme.fontSize('md')),
          textAlign: alignInput('start'),
          ...(Platform.OS === 'web' && {
            outlineWidth: 0,
            alignSelf: 'stretch',
          }),
        },
        style,
      ]}
    />
  )
}
