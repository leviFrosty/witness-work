import { View } from 'react-native'
import InfoPopover from '@/components/ui/InfoPopover'
import InlineNotice from '@/components/ui/InlineNotice'
import Text from '@/components/ui/MyText'
import XView from '@/components/ui/layout/XView'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { TurnstileAction } from '@/lib/turnstileFrame/protocol'
import SecurityCheck from '@/app/web-sign-in/components/SecurityCheck'
import type { WebSignupConfigState } from '@/app/web-sign-in/useWebSignupConfig'

export default function SecurityCheckField({
  config,
  action,
  infoDescription,
  resetKey,
  onToken,
  onRetry,
  failedMessage,
  failedTestID,
  testID,
}: {
  config: WebSignupConfigState
  action: TurnstileAction
  infoDescription: string
  resetKey: number
  onToken: (token: string | null) => void
  onRetry: () => void
  failedMessage: string
  failedTestID?: string
  testID: string
}) {
  const theme = useTheme()
  const failedNotice = (
    <InlineNotice message={failedMessage} onRetry={onRetry} />
  )

  return (
    <View style={{ gap: 6 }}>
      <XView style={{ alignItems: 'center' }}>
        <Text
          style={{
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
          }}
        >
          {i18n.t('webSignIn_recoveryCheckLabel')}
        </Text>
        <InfoPopover
          title={i18n.t('webSignIn_recoveryCheckLabel')}
          description={infoDescription}
          inline
        />
      </XView>
      {config.status === 'ready' ? (
        <SecurityCheck
          siteKey={config.siteKey}
          action={action}
          resetKey={resetKey}
          onToken={onToken}
          testID={testID}
        />
      ) : config.status === 'loading' ? (
        <Text style={{ color: theme.colors.textAlt }}>
          {i18n.t('webSignIn_recoveryCheckLoading')}
        </Text>
      ) : failedTestID ? (
        <View testID={failedTestID}>{failedNotice}</View>
      ) : (
        failedNotice
      )}
    </View>
  )
}
