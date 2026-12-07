import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import {
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native'
import {
  Globe as GlobeIcon,
  ShieldCheck as ShieldCheckIcon,
  SquareArrowOutUpRight as ExternalIcon,
} from 'lucide-react-native'
import { usePreferences } from '@/stores/preferences'
import Button from '@/components/ui/Button'
import Switch from '@/components/ui/Switch'
import { ChecklistIcon } from '@/components/ui/DirectionalIcon'
import InfoPopover from '@/components/ui/InfoPopover'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import links from '@/constants/links'
import useTheme from '@/contexts/theme'
import { openURL } from '@/lib/links'
import i18n from '@/lib/locales'
import type { RootStackNavigation, RootStackParamList } from '@/types/rootStack'
import { ScribePill } from '@/features/scribe/components/ScribeBadge'
import { scribeKey } from '@/features/scribe/components/scribeCopy'
import { settleScribeConsent } from '@/features/scribe/components/scribeConsentGate'
import ScribeSheetFrame, {
  type ScribeSheetDismissal,
} from '@/features/scribe/components/ScribeSheetFrame'
import {
  acceptScribeTerms,
  scribeTermsPending,
} from '@/features/scribe/stores/consent'
import {
  trackTermsResolved,
  type ScribeTermsDismissedVia,
} from '@/features/scribe/analytics'

const ScribeConsentSheet = () => {
  const navigation = useNavigation<RootStackNavigation>()
  const { params } = useRoute<RouteProp<RootStackParamList, 'ScribeConsent'>>()
  const { surface, next } = params
  const [alreadyAgreed] = useState(() => !scribeTermsPending())
  const resolved = useRef(false)

  const goOn = () => {
    if (!next) navigation.goBack()
    else if (next.route === 'ScribeVoice')
      navigation.replace('ScribeVoice', next.params)
    else navigation.replace('ScribeConversation', next.params)
  }

  const agree = () => {
    if (resolved.current) return
    resolved.current = true
    acceptScribeTerms()
    trackTermsResolved(surface, 'accepted')
    settleScribeConsent(true)
    goOn()
  }

  const continueIfAgreed = useEffectEvent(() => {
    if (!alreadyAgreed) return
    resolved.current = true
    settleScribeConsent(true)
    goOn()
  })
  useEffect(() => continueIfAgreed(), [])

  const dismissed = (via: ScribeTermsDismissedVia) => {
    if (resolved.current) return
    resolved.current = true
    trackTermsResolved(surface, 'dismissed', via)
    settleScribeConsent(false)
  }

  const dismissedBySystem = useEffectEvent(() => dismissed('system'))
  useEffect(
    () => navigation.addListener('beforeRemove', () => dismissedBySystem()),
    [navigation]
  )

  const close = (via: ScribeSheetDismissal) => {
    dismissed(via === 'escape' ? 'system' : via)
    navigation.goBack()
  }

  if (alreadyAgreed) return null

  return (
    <ScribeSheetFrame onDismissRequest={close}>
      <TermsStep onAccept={agree} />
    </ScribeSheetFrame>
  )
}

function TermsStep({ onAccept }: { onAccept: () => void }) {
  const theme = useTheme()
  const dataProtectionMode = usePreferences((s) => s.dataProtectionMode)
  const [aiConsentChecked, setAiConsentChecked] = useState(false)
  return (
    <>
      <ScrollView
        style={{ flexGrow: 0, flexShrink: 1 }}
        contentContainerStyle={{
          paddingHorizontal: 22,
          paddingTop: 4,
          gap: 18,
        }}
      >
        <View style={{ alignItems: 'flex-start', gap: 10 }}>
          <ScribePill />
          <Text
            accessibilityRole='header'
            style={{
              fontSize: theme.fontSize('xl'),
              fontFamily: theme.fonts.bold,
            }}
          >
            {i18n.t('scribe_termsTitle')}
          </Text>
        </View>
        <Point
          icon={ShieldCheckIcon}
          title={i18n.t('scribe_termsPrivateTitle')}
          body={i18n.t(scribeKey('scribe_termsPrivateBody'))}
          info={{
            title: i18n.t('scribe_termsZdrInfoTitle'),
            description: i18n.t(scribeKey('scribe_termsZdrInfoBody')),
          }}
        />
        {dataProtectionMode ? (
          <Point
            icon={GlobeIcon}
            title={i18n.t('scribe_termsGdprProcessorsTitle')}
            body={i18n.t('scribe_termsGdprProcessorsBody')}
          />
        ) : null}
        <Point
          icon={ChecklistIcon}
          title={i18n.t('scribe_termsMistakesTitle')}
          body={i18n.t('scribe_termsMistakesBody')}
        />
        <View style={{ gap: 2 }}>
          <Text
            style={{
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
              lineHeight: 19,
            }}
          >
            {i18n.t('scribe_termsBody')}
          </Text>
          <View
            style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 }}
          >
            <PolicyLink label={i18n.t('termsOfUse')} url={links.termsOfUse} />
            <PolicyLink
              label={i18n.t('privacyPolicy')}
              url={links.privacyPolicy}
            />
          </View>
        </View>
      </ScrollView>
      <View
        style={{
          paddingHorizontal: 22,
          paddingTop: 6,
          paddingBottom: 8,
          gap: 12,
        }}
      >
        {dataProtectionMode ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingHorizontal: 14,
              paddingVertical: 12,
              borderRadius: 16,
              backgroundColor: theme.colors.card,
            }}
          >
            <Text
              style={{
                flex: 1,
                fontSize: theme.fontSize('sm'),
                color: theme.colors.text,
                lineHeight: 19,
              }}
            >
              {i18n.t('scribe_termsGdprConsentToggle')}
            </Text>
            <Switch
              accessibilityLabel={i18n.t('scribe_termsGdprConsentToggle')}
              value={aiConsentChecked}
              onValueChange={setAiConsentChecked}
              testID='scribe-gdpr-consent-switch'
            />
          </View>
        ) : null}
        <PrimaryButton
          label={i18n.t('scribe_termsAgree')}
          onPress={onAccept}
          disabled={dataProtectionMode && !aiConsentChecked}
        />
      </View>
    </>
  )
}

function Point({
  icon,
  title,
  body,
  info,
}: {
  icon: AppIcon
  title: string
  body: string
  info?: { title: string; description: string }
}) {
  const theme = useTheme()
  return (
    <View accessible={!info} style={{ flexDirection: 'row', gap: 14 }}>
      <View
        style={{
          width: 38,
          height: 38,
          borderRadius: 19,
          backgroundColor: theme.colors.accentTranslucent,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <LucideIcon icon={icon} size={19} color={theme.colors.accent} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text
            style={{
              fontSize: theme.fontSize('md'),
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.text,
            }}
          >
            {title}
          </Text>
          {info ? (
            <InfoPopover title={info.title} description={info.description} />
          ) : null}
        </View>
        <Text
          style={{
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
            lineHeight: 20,
          }}
        >
          {body}
        </Text>
      </View>
    </View>
  )
}

function PolicyLink({ label, url }: { label: string; url: string }) {
  const theme = useTheme()
  return (
    <Button
      noTransform
      accessibilityRole='link'
      onPress={() => openURL(url)}
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        backgroundColor: 'transparent',
      }}
    >
      <Text
        style={{
          fontSize: theme.fontSize('sm'),
          fontFamily: theme.fonts.semiBold,
          color: theme.colors.accent,
        }}
      >
        {label}
      </Text>
      <LucideIcon icon={ExternalIcon} size={13} color={theme.colors.accent} />
    </Button>
  )
}

function PrimaryButton({
  label,
  onPress,
  disabled = false,
}: {
  label: string
  onPress: () => void
  disabled?: boolean
}) {
  const theme = useTheme()
  return (
    <Button
      noTransform
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 52,
        paddingHorizontal: 20,
        paddingVertical: 10,
        borderRadius: 999,
        backgroundColor: theme.colors.accent,
        opacity: disabled ? 0.45 : 1,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text
        style={{
          fontSize: theme.fontSize('lg'),
          fontFamily: theme.fonts.semiBold,
          color: theme.colors.textInverse,
        }}
      >
        {label}
      </Text>
    </Button>
  )
}

export default ScribeConsentSheet
