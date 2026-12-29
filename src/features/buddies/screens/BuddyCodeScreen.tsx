import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import { NativeStackScreenProps } from '@react-navigation/native-stack'
import Wrapper from '@/components/ui/layout/Wrapper'
import { RootStackParamList } from '@/types/rootStack'
import BuddyCodePanel from '@/features/buddies/components/BuddyCodePanel'
import BuddyScanPanel from '@/features/buddies/components/BuddyScanPanel'

type Props = NativeStackScreenProps<RootStackParamList, 'Buddy Code'>

export default function BuddyCodeScreen({ route, navigation }: Props) {
  return (
    <Wrapper insets='bottom' style={{ flex: 1 }}>
      <KeyboardAwareScrollView
        contentContainerStyle={{ gap: 24, padding: 20, paddingBottom: 40 }}
      >
        {route.params.mode === 'code' ? (
          <BuddyCodePanel
            inviteId={route.params.inviteId}
            onClosed={() => navigation.goBack()}
          />
        ) : (
          <BuddyScanPanel
            onInvite={(link) => navigation.replace('Buddy Invite', { link })}
          />
        )}
      </KeyboardAwareScrollView>
    </Wrapper>
  )
}
