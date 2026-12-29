import { PropsWithChildren, type ReactNode } from 'react'
import { View } from 'react-native'
import Section from '@/components/ui/inputs/Section'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'

export default function BuddiesSection({
  title,
  footer,
  overlay,
  children,
}: PropsWithChildren<{
  title?: string
  footer?: string
  overlay?: ReactNode
}>) {
  const theme = useTheme()
  const note = {
    color: theme.colors.textAlt,
    fontSize: theme.fontSize('sm'),
    paddingHorizontal: 15,
  }
  return (
    <View style={{ gap: 8 }}>
      {title ? (
        <Text
          style={{
            ...note,
            fontFamily: theme.fonts.semiBold,
            textTransform: 'uppercase',
          }}
        >
          {title}
        </Text>
      ) : null}
      <Section style={{ paddingVertical: 0 }}>{children}</Section>
      {overlay}
      {footer ? <Text style={note}>{footer}</Text> : null}
    </View>
  )
}
