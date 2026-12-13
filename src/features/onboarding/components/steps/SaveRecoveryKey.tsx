import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, View } from 'react-native'
import { KeyRound as KeyRoundIcon } from 'lucide-react-native'
import { styles } from '@/features/onboarding/components/Onboarding.styles'
import OnboardingNav from '@/features/onboarding/components/OnboardingNav'
import OnboardingFooter, {
  STEP_BOTTOM_PADDING,
} from '@/features/onboarding/components/OnboardingFooter'
import OnboardingScrollView from '@/features/onboarding/components/OnboardingScrollView'
import {
  getOnboardingRevealedKey,
  rememberOnboardingRevealedKey,
} from '@/features/onboarding/lib/onboardingCloudSyncAccount'
import { RecoveryKeyContent } from '@/features/settings/components/account/RecoveryKeySheet'
import { accountKey } from '@/app/account/accountKey'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import InfoPopover from '@/components/ui/InfoPopover'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import ContentColumn from '@/components/ui/layout/ContentColumn'
import Wrapper from '@/components/ui/layout/Wrapper'
import useTheme from '@/contexts/theme'
import { encodeRecoveryKey } from '@/lib/accountKey/recoveryKey'
import { analytics } from '@/lib/analytics'
import { confirmSensitiveStepUp } from '@/lib/confirmSensitive'
import i18n from '@/lib/locales'
import { logger } from '@/lib/logger'
import { type SensitiveCheck, stopsQuietly } from '@/lib/sensitiveCheck'
import type { StepUpResult } from '@/lib/serverAccount/stepUp'

interface Props {
  goBack: () => void
  goNext: () => void
}

const recoveryKeyAuth = (
  owner: SensitiveCheck,
  stepUp: StepUpResult | null
) => {
  if (owner !== 'confirmed') return 'none'
  if (!stepUp) return 'device'
  return stepUp.status === 'confirmed' && stepUp.via === 'session'
    ? 'session'
    : 'step_up'
}

const initialEncodedKey = (): string | null => {
  const revealed = getOnboardingRevealedKey()
  return revealed ? encodeRecoveryKey(revealed) : null
}

const SaveRecoveryKey = ({ goBack, goNext }: Props) => {
  const theme = useTheme()
  const [recoveryKey, setRecoveryKey] = useState<string | null>(
    initialEncodedKey
  )
  const [opening, setOpening] = useState(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const show = async () => {
    if (opening) return
    setOpening(true)
    try {
      const { check: owner, stepUp } = await confirmSensitiveStepUp(
        'recovery_key',
        i18n.t('account_unlockPrompt')
      )
      if (stopsQuietly(owner)) return
      if (owner === 'failed') {
        Alert.alert(
          i18n.t('account_unlockFailedTitle'),
          i18n.t('account_unlockFailedBody')
        )
        return
      }
      const hadKey = (await accountKey.peek()) !== null
      const key = await accountKey.getOrCreate()
      rememberOnboardingRevealedKey(key)
      if (mounted.current) setRecoveryKey(encodeRecoveryKey(key))
      analytics.capture('recovery_key_viewed', {
        auth: recoveryKeyAuth(owner, stepUp),
        created: !hadKey,
      })
    } catch (error) {
      logger.warn('Showing the recovery key failed', error)
      Alert.alert(
        i18n.t('account_keyFailedTitle'),
        i18n.t('account_keyFailedBody')
      )
    } finally {
      if (mounted.current) setOpening(false)
    }
  }

  const notNow = () => {
    analytics.capture('onboarding_step_skipped', { step_id: 'recoveryKey' })
    goNext()
  }

  const buttonText = {
    fontSize: theme.fontSize('lg'),
    fontFamily: theme.fonts.bold,
  }

  return (
    <Wrapper
      style={{
        flex: 1,
        paddingHorizontal: 20,
        paddingTop: 60,
        paddingBottom: STEP_BOTTOM_PADDING,
      }}
    >
      <OnboardingNav goBack={goBack} />
      <OnboardingScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          paddingVertical: 20,
        }}
        showsVerticalScrollIndicator={false}
      >
        <ContentColumn>
          <View
            style={{
              width: 88,
              height: 88,
              borderRadius: 44,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.colors.backgroundLighter,
              marginBottom: 24,
            }}
          >
            <LucideIcon
              icon={KeyRoundIcon}
              size={40}
              color={theme.colors.accent}
            />
          </View>
          <Text
            accessibilityRole='header'
            style={[styles.stepTitle, { fontFamily: theme.fonts.bold }]}
          >
            {i18n.t('onboardingRecoveryKey_title')}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text
              style={{
                fontSize: 14,
                lineHeight: 20,
                color: theme.colors.textAlt,
                flexShrink: 1,
              }}
            >
              {i18n.t(
                recoveryKey
                  ? 'onboardingRecoveryKey_desc'
                  : 'onboardingRecoveryKey_lockedDesc'
              )}
            </Text>
            <InfoPopover
              title={i18n.t('account_recoveryKeyTitle')}
              description={i18n.t('account_recoveryKeyInfo')}
            />
          </View>
          {recoveryKey && (
            <View style={{ marginTop: 24 }}>
              <RecoveryKeyContent
                recoveryKey={recoveryKey}
                showHeader={false}
                padding={0}
              />
            </View>
          )}
        </ContentColumn>
      </OnboardingScrollView>
      <OnboardingFooter style={{ gap: 10 }}>
        <ContentColumn style={{ gap: 10 }}>
          {recoveryKey ? (
            <ActionButton
              onPress={goNext}
              testID='onboarding-recovery-key-continue'
            >
              <Text style={[buttonText, { color: theme.colors.textInverse }]}>
                {i18n.t('continue')}
              </Text>
            </ActionButton>
          ) : (
            <>
              <ActionButton
                disabled={opening}
                onPress={() => void show()}
                testID='onboarding-recovery-key-show'
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  {opening && (
                    <ActivityIndicator color={theme.colors.textInverse} />
                  )}
                  <Text
                    style={[buttonText, { color: theme.colors.textInverse }]}
                  >
                    {i18n.t('account_showRecoveryKey')}
                  </Text>
                </View>
              </ActionButton>
              <Button
                variant='outline'
                disabled={opening}
                style={{
                  borderRadius: theme.numbers.borderRadiusSm,
                  paddingVertical: 11,
                  paddingHorizontal: 24,
                  justifyContent: 'center',
                }}
                onPress={notNow}
                testID='onboarding-recovery-key-skip'
              >
                <Text style={[buttonText, { color: theme.colors.text }]}>
                  {i18n.t('notNow')}
                </Text>
              </Button>
            </>
          )}
        </ContentColumn>
      </OnboardingFooter>
    </Wrapper>
  )
}

export default SaveRecoveryKey
