import {
  Bug as BugIcon,
  ExternalLink as ExternalLinkIcon,
  Hand as HandIcon,
  Mail as MailIcon,
} from 'lucide-react-native'
import { View } from 'react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import Card from '@/components/ui/Card'
import CopyButton, { useCopyFeedback } from '@/components/ui/CopyButton'
import IconButton from '@/components/ui/IconButton'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import InputRowButton from '@/components/ui/inputs/InputRowButton'
import Section from '@/components/ui/inputs/Section'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { email } from '@/constants/contactInformation'
import links from '@/constants/links'
import useTheme from '@/contexts/theme'
import { ltrIsolate } from '@/lib/direction'
import { openURL } from '@/lib/links'
import i18n from '@/lib/locales'

export default function HelpContactContent({
  showHero = true,
}: {
  showHero?: boolean
}) {
  const theme = useTheme()
  const emailCopy = useCopyFeedback()

  const copyEmail = () => {
    void emailCopy.copy(email)
  }

  return (
    <View style={{ gap: 24 }} testID='help-contact-content'>
      {showHero && (
        <View
          style={{
            alignItems: 'center',
            gap: 8,
            paddingTop: 8,
            paddingHorizontal: 12,
          }}
        >
          <View
            style={{
              width: 72,
              height: 72,
              borderRadius: 20,
              borderCurve: 'continuous',
              backgroundColor: theme.colors.accentTranslucent,
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 4,
            }}
          >
            <LucideIcon icon={MailIcon} size={34} color={theme.colors.accent} />
          </View>
          <Text
            accessibilityRole='header'
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('2xl'),
              color: theme.colors.text,
              textAlign: 'center',
            }}
          >
            {i18n.t('helpContact_title')}
          </Text>
          <Text
            style={{
              fontSize: theme.fontSize('md'),
              color: theme.colors.textAlt,
              textAlign: 'center',
              lineHeight: 22,
              maxWidth: 420,
            }}
          >
            {i18n.t('helpContact_subtitle')}
          </Text>
        </View>
      )}

      <Card style={{ gap: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <LucideIcon icon={MailIcon} size={16} color={theme.colors.accent} />
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('sm'),
              color: theme.colors.textAlt,
            }}
          >
            {i18n.t('helpContact_directEmail')}
          </Text>
        </View>

        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <Button
            noTransform
            pointerEffect='tint'
            onPress={() => void openURL(`mailto:${email}`)}
            onLongPress={copyEmail}
            delayLongPress={350}
            accessibilityRole='button'
            accessibilityLabel={email}
            accessibilityHint={i18n.t('helpContact_emailHint')}
            testID='help-contact-email'
            style={{
              flex: 1,
              minWidth: 0,
              borderRadius: 14,
              borderCurve: 'continuous',
              paddingVertical: 6,
              paddingHorizontal: 8,
              marginStart: -8,
            }}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.65}
              style={{
                fontFamily: theme.fonts.bold,
                fontSize: theme.fontSize('xl'),
                color: theme.colors.text,
              }}
            >
              {ltrIsolate(email)}
            </Text>
          </Button>

          <CopyButton
            value={email}
            variant='icon'
            accessibilityLabel={i18n.t('helpContact_copyEmail')}
            copiedLabel={i18n.t('copied')}
            copied={emailCopy.copied}
            onCopied={emailCopy.markCopied}
            testID='help-contact-copy-email'
          />
        </View>

        <ActionButton
          onPress={() => void openURL(`mailto:${email}`)}
          size='md'
          submitShortcut={false}
          testID='help-contact-send-email'
          style={{
            minHeight: 44,
            backgroundColor: theme.colors.accent,
            borderRadius: 999,
            paddingVertical: 11,
            paddingHorizontal: 18,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
          }}
        >
          <LucideIcon
            icon={MailIcon}
            size={17}
            color={theme.colors.textInverse}
          />
          <Text
            numberOfLines={1}
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('md'),
              color: theme.colors.textInverse,
            }}
          >
            {i18n.t('helpContact_sendEmail')}
          </Text>
        </ActionButton>
      </Card>

      <View style={{ gap: 8 }}>
        <Text
          accessibilityRole='header'
          style={{
            marginStart: inputLayout.horizontalPadding,
            fontFamily: theme.fonts.semiBold,
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
          }}
        >
          {i18n.t('helpContact_otherWays')}
        </Text>
        <Section animateRows={false}>
          <InputRowButton
            leftIcon={BugIcon}
            label={i18n.t('bugReport')}
            sublabel={i18n.t('helpContact_bugReportSublabel')}
            url={links.bugReport}
            onPress={() => void openURL(links.bugReport)}
            testID='help-contact-bug-report'
          >
            <IconButton icon={ExternalLinkIcon} />
          </InputRowButton>
          <InputRowButton
            leftIcon={HandIcon}
            label={i18n.t('featureRequest')}
            sublabel={i18n.t('helpContact_featureRequestSublabel')}
            url={links.featureRequest}
            onPress={() => void openURL(links.featureRequest)}
            lastInSection
            testID='help-contact-feature-request'
          >
            <IconButton icon={ExternalLinkIcon} />
          </InputRowButton>
        </Section>
        <Text
          style={{
            marginHorizontal: inputLayout.horizontalPadding,
            fontSize: theme.fontSize('sm'),
            color: theme.colors.textAlt,
            lineHeight: 20,
          }}
        >
          {i18n.t('helpContact_helpfulDetails')}
        </Text>
      </View>
    </View>
  )
}
