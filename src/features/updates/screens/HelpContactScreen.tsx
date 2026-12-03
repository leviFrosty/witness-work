import { ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFoldColumn } from '@/components/ui/layout/FoldPane'
import Wrapper from '@/components/ui/layout/Wrapper'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import HelpContactContent from '@/features/updates/components/HelpContactContent'

export default function HelpContactScreen() {
  const insets = useSafeAreaInsets()
  const foldColumn = useFoldColumn(inputLayout.contentMaxWidth)

  return (
    <Wrapper insets='none' style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 20,
          paddingBottom: insets.bottom + 32,
        }}
      >
        <View
          style={[
            {
              width: '100%',
              maxWidth: inputLayout.contentMaxWidth,
              alignSelf: 'center',
            },
            foldColumn,
          ]}
        >
          <HelpContactContent />
        </View>
      </ScrollView>
    </Wrapper>
  )
}
