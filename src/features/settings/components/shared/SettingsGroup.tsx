import type { ReactNode } from 'react'
import { View } from 'react-native'
import Section from '@/components/ui/inputs/Section'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import SectionTitle from '@/features/settings/components/shared/SectionTitle'

export default function SettingsGroup({
  title,
  footer,
  children,
}: {
  title?: string
  footer?: string
  children: ReactNode
}) {
  const theme = useTheme()
  return (
    <View>
      {title && <SectionTitle text={title} />}
      <Section>{children}</Section>
      {footer && (
        <Text
          style={{
            color: theme.colors.textAlt,
            fontSize: theme.fontSize('sm'),
            paddingHorizontal: 15,
            marginTop: 8,
          }}
        >
          {footer}
        </Text>
      )}
    </View>
  )
}
