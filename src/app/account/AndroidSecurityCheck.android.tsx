import { useEffect, useState } from 'react'
import { AppState, View } from 'react-native'
import { WebView } from 'react-native-webview'
import Sheet from '@/components/ui/Sheet'
import InlineNotice from '@/components/ui/InlineNotice'
import Text from '@/components/ui/MyText'
import links from '@/constants/links'
import useTheme from '@/contexts/theme'
import { analytics } from '@/lib/analytics'
import {
  type AndroidCheck,
  useAndroidCheck,
} from '@/lib/attestation/androidVerification'
import i18n from '@/lib/locales'
import {
  androidFrameEvent,
  androidFrameUrl,
} from '@/lib/turnstileFrame/android'
import { useAppLockSession, useAppLockSettings } from '@/stores/appLock'

function Challenge({ check }: { check: AndroidCheck }) {
  const theme = useTheme()
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>(
    'loading'
  )
  const origin =
    __DEV__ &&
    check.params.siteKey === '1x00000000000000000000AA' &&
    check.params.challenge !== 'preview'
      ? 'http://10.0.2.2:18891'
      : links.turnstileFrame
  const url = androidFrameUrl(origin, check.params)
  const expectedPage = (uri: string) =>
    uri === origin || uri === url || uri === `${origin}/`
  useEffect(() => {
    if (status !== 'loading') return
    const timeout = setTimeout(() => setStatus('failed'), 15_000)
    return () => clearTimeout(timeout)
  }, [status])
  useEffect(() => {
    if (status === 'failed')
      analytics.capture('android_security_check', { stage: 'widget_failed' })
  }, [status])
  return (
    <View style={{ padding: 20, gap: 12 }}>
      <Text
        accessibilityRole='header'
        style={{ fontSize: theme.fontSize('lg'), fontFamily: theme.fonts.bold }}
      >
        {i18n.t('webSignIn_recoveryCheckLabel')}
      </Text>
      <Text style={{ color: theme.colors.textAlt }}>
        {i18n.t('webSignIn_recoveryCheckInfo')}
      </Text>
      {status === 'failed' ? (
        <InlineNotice
          message={i18n.t('webSignUp_checkFailed')}
          onRetry={() => {
            setAttempt(attempt + 1)
            setStatus('loading')
          }}
        />
      ) : (
        <View style={{ height: 80 }}>
          {status === 'loading' && (
            <Text style={{ position: 'absolute', top: 16 }}>
              {i18n.t('webSignIn_recoveryCheckLoading')}
            </Text>
          )}
          <WebView
            key={attempt}
            testID='android-security-widget'
            source={{ uri: url }}
            style={{
              backgroundColor: 'transparent',
              opacity: status === 'loading' ? 0 : 1,
            }}
            cacheEnabled={false}
            allowFileAccess={false}
            mixedContentMode='never'
            javaScriptCanOpenWindowsAutomatically={false}
            onOpenWindow={() => {}}
            originWhitelist={['*']}
            onShouldStartLoadWithRequest={(request) =>
              expectedPage(request.url) ||
              request.url.startsWith('https://challenges.cloudflare.com/') ||
              request.url === 'about:blank' ||
              request.url === 'about:srcdoc'
            }
            onError={() => setStatus('failed')}
            onHttpError={({ nativeEvent }) => {
              if (expectedPage(nativeEvent.url)) setStatus('failed')
            }}
            onMessage={({ nativeEvent }) => {
              if (!expectedPage(nativeEvent.url)) return
              const event = androidFrameEvent(
                nativeEvent.data,
                check.params.challenge
              )
              if (!event) return
              if (event.type === 'token') check.finish(event.token)
              else setStatus(event.type === 'ready' ? 'ready' : 'failed')
            }}
          />
        </View>
      )}
    </View>
  )
}

export default function AndroidSecurityCheck() {
  const check = useAndroidCheck((state) => state.current)
  const enabled = useAppLockSettings((state) => state.enabled)
  const locked = useAppLockSession((state) => state.locked) && enabled
  useEffect(() => {
    if (!check) return
    if (locked || AppState.currentState !== 'active') {
      check.finish(null)
      return
    }
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') check.finish(null)
    })
    return () => subscription.remove()
  }, [check, locked])
  return (
    <Sheet
      open={!!check && !locked}
      testID='android-security-check'
      accessibilityLabel={i18n.t('webSignIn_recoveryCheckLabel')}
      onOpenChange={(open) => {
        if (!open) check?.finish(null)
      }}
    >
      {check && !locked && (
        <Challenge key={check.params.challenge} check={check} />
      )}
    </Sheet>
  )
}
