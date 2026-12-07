import {
  Bug as BugIcon,
  Hand as HandIcon,
  Mail as MailIcon,
  Search as SearchIcon,
} from 'lucide-react-native'
import LucideIcon from '@/components/ui/LucideIcon'
import { useState } from 'react'
import { Image, Platform, Share, View } from 'react-native'
import { Collapsible, Host, RNHostView } from '@expo/ui'
import * as Clipboard from 'expo-clipboard'
import { toast } from '@/stores/toasts'
import { Input, InputProps } from 'tamagui'
import Text from '@/components/ui/MyText'
import ActionButton from '@/components/ui/ActionButton'
import Card, { useCardStyle } from '@/components/ui/Card'
import IconButton from '@/components/ui/IconButton'
import Button from '@/components/ui/Button'
import ContextMenu from '@/components/ui/ContextMenu'
import { errorTracking } from '@/lib/errorTracking'
import { webFocus } from '@/components/ui/webFocus'
import useTheme from '@/contexts/theme'
import { usePreferences } from '@/stores/preferences'
import i18n from '@/lib/locales'
import links from '@/constants/links'
import { openURL } from '@/lib/links'
import RichTextView from '@/components/richText/RichTextView'
import HelpImage from '@/features/updates/components/HelpImage'
import { useItalicFonts } from '@/components/richText/richTextFonts'
import { richTextHasMark } from '@/lib/richText/inspect'
import type { HelpEntry } from '@/features/updates/types/helpCenter'
import { alignInput, alignText } from '@/lib/direction'
import { inputFontSize } from '@/lib/inputFontSize'
import { postScriptName } from '@/lib/postScriptName'
import { inputLayout } from '@/components/ui/inputs/InputLayout'

const ReportLinks = () => {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
      <Button
        onPress={() => openURL(links.bugReport)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: theme.numbers.borderRadiusSm,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.backgroundLighter,
        }}
      >
        <IconButton icon={BugIcon} />
        <Text style={{ fontFamily: theme.fonts.semiBold }}>
          {i18n.t('bugReport')}
        </Text>
      </Button>
      <Button
        onPress={() => openURL(links.featureRequest)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: theme.numbers.borderRadiusSm,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.backgroundLighter,
        }}
      >
        <IconButton icon={HandIcon} />
        <Text style={{ fontFamily: theme.fonts.semiBold }}>
          {i18n.t('featureRequest')}
        </Text>
      </Button>
    </View>
  )
}

const CARD_PADDING = Platform.select({
  ios: { vertical: 16, horizontal: inputLayout.horizontalPadding },
  android: { vertical: 4, horizontal: 4 },
  default: { vertical: 4, horizontal: 0 },
})
const COLLAPSIBLE_CONTENT_INSET = Platform.select({ ios: 0, default: 32 })
const CONTENT_INSET =
  2 + CARD_PADDING.horizontal * 2 + COLLAPSIBLE_CONTENT_INSET

export const FAQ_TEXT_INSET =
  1 + CARD_PADDING.horizontal + COLLAPSIBLE_CONTENT_INSET / 2

export const FAQItem = ({ entry }: { entry: HelpEntry }) => {
  const theme = useTheme()
  const { question, plainText: answer } = entry
  const cardStyle = useCardStyle()
  const colorScheme = usePreferences((s) => s.colorScheme)
  const [expanded, setExpanded] = useState(false)

  const [opened, setOpened] = useState(false)
  const italicsReady = useItalicFonts(
    opened && richTextHasMark(entry.doc, 'italic')
  )
  const [width, setWidth] = useState<number>()
  const contentWidth = width && width - CONTENT_INSET

  const copyAnswer = async () => {
    try {
      await Clipboard.setStringAsync(answer)
      toast.success(i18n.t('copied'), { durationMs: 2000 })
    } catch (error) {
      errorTracking.captureException(error)
    }
  }

  return (
    <View
      style={[
        cardStyle,
        {
          flexShrink: 1,
          paddingVertical: CARD_PADDING.vertical,
          paddingHorizontal: CARD_PADDING.horizontal,
        },
      ]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {}
      <Host
        matchContents={{ vertical: true }}
        colorScheme={colorScheme}
        seedColor={theme.colors.accent}
        ignoreSafeArea='all'
      >
        <Collapsible
          isOpen={expanded}
          onOpenChange={(open) => {
            if (open) setOpened(true)
            setExpanded(open)
          }}
          label={question}
          stateDescription={i18n.t(
            expanded ? 'a11y_expanded' : 'a11y_collapsed'
          )}
          labelStyle={{
            fontFamily:
              Platform.OS === 'ios'
                ? postScriptName(theme.fonts.semiBold)
                : theme.fonts.semiBold,
            fontSize: theme.fontSize('md'),
            color: theme.colors.text,
            textAlign: alignText('start'),
          }}
        >
          {opened && (
            <>
              {}
              <ContextMenu
                hosted
                actions={[
                  {
                    id: 'copy_answer',
                    title: i18n.t('copyAnswer'),
                    systemImage: 'doc.on.doc',
                    onPress: () => void copyAnswer(),
                  },
                  {
                    id: 'share',
                    title: i18n.t('shareEllipsis'),
                    systemImage: 'square.and.arrow.up',
                    onPress: () =>
                      void Share.share({
                        message: `${question}\n\n${answer}`,
                      }).catch(() => {}),
                  },
                  {
                    id: 'share_link',
                    title: i18n.t('faq_shareLink'),
                    systemImage: 'link',
                    onPress: () =>
                      void Share.share(
                        Platform.OS === 'ios'
                          ? { url: entry.url }
                          : { message: entry.url }
                      ).catch(() => {}),
                  },
                ]}
              >
                {}
                <View
                  style={{
                    width: contentWidth,
                    paddingTop: Platform.OS === 'ios' ? 12 : 0,
                  }}
                >
                  <RichTextView
                    doc={entry.doc}
                    style={{ lineHeight: 22 }}
                    relaxed
                    renderImage={(image) => (
                      <HelpImage image={image} maxWidth={contentWidth ?? 0} />
                    )}
                    spans={{
                      italicsReady,
                      linkColor: theme.colors.accent,
                      onLinkPress: (href) => void openURL(href),
                    }}
                  />
                </View>
              </ContextMenu>
              {entry.id === 'reportBug' && (
                <RNHostView matchContents>
                  <View style={{ width: contentWidth, paddingTop: 12 }}>
                    <ReportLinks />
                  </View>
                </RNHostView>
              )}
            </>
          )}
        </Collapsible>
      </Host>
    </View>
  )
}

const REACH_OUT_MARK = '\u0001'

export const FAQIntro = ({
  compact = false,
  onPressReachOut,
}: {
  compact?: boolean
  onPressReachOut?: () => void
}) => {
  const theme = useTheme()
  const reachOutLabel = i18n.t('helpCenter_intro_reachOut')
  const rawBlurb = i18n.t('helpCenter_intro_blurb', {
    reachOut: REACH_OUT_MARK,
  })
  const parts = rawBlurb.split(REACH_OUT_MARK)
  const hasInlineLink = parts.length > 1

  const reachOutLink = (
    <Text
      onPress={onPressReachOut}
      accessibilityRole='link'
      testID='help-center-reach-out-link'
      style={{
        color: theme.colors.accent,
        fontFamily: theme.fonts.semiBold,
        textDecorationLine: 'underline',
      }}
    >
      {reachOutLabel}
    </Text>
  )

  return (
    <View
      style={{
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 25,
        paddingTop: 5,
        paddingBottom: 5,
      }}
    >
      <Image
        source={require('@/assets/icon.png')}
        style={{
          width: compact ? 44 : 64,
          height: compact ? 44 : 64,
          borderRadius: 16,
        }}
      />
      <Text
        style={{
          fontFamily: theme.fonts.bold,
          fontSize: theme.fontSize(compact ? 'lg' : 'xl'),
          color: theme.colors.text,
          textAlign: 'center',
        }}
      >
        {i18n.t('helpCenter_intro_title')}
      </Text>
      <Text
        style={{
          color: theme.colors.textAlt,
          textAlign: 'center',
          lineHeight: 22,
        }}
      >
        {hasInlineLink ? (
          parts.map((part, index) => (
            <Text
              key={index}
              style={{ color: theme.colors.textAlt, lineHeight: 22 }}
            >
              {part}
              {index < parts.length - 1 ? reachOutLink : null}
            </Text>
          ))
        ) : (
          <>
            {rawBlurb} {reachOutLink}
          </>
        )}
      </Text>
    </View>
  )
}

export const FAQSearch = ({
  search,
  setSearch,
}: {
  search: string
  setSearch: (value: string) => void
}) => {
  const theme = useTheme()
  return (
    <View style={{ paddingHorizontal: 15 }}>
      <View
        {...webFocus('field')}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 12,
          minHeight: 44,
          borderRadius: theme.numbers.borderRadiusMd,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.backgroundLighter,
        }}
      >
        <LucideIcon
          icon={SearchIcon}
          size={theme.fontSize('xs')}
          style={{ color: theme.colors.textAlt }}
        />
        <Input
          unstyled
          value={search}
          onChangeText={setSearch}
          accessibilityLabel={i18n.t('faq_searchPlaceholder')}
          placeholder={i18n.t('faq_searchPlaceholder')}
          placeholderTextColor={
            theme.colors.textAlt as InputProps['placeholderTextColor']
          }
          clearButtonMode='while-editing'
          enterKeyHint='search'
          autoCorrect={false}
          autoCapitalize='none'
          style={{
            flex: 1,
            color: theme.colors.text,
            fontFamily: theme.fonts.regular,
            fontSize: inputFontSize(theme.fontSize('md')),

            textAlign: alignInput('start'),
          }}
        />
      </View>
    </View>
  )
}

export const FAQSupport = ({
  onPressReachOut,
}: {
  onPressReachOut: () => void
}) => {
  const theme = useTheme()
  return (
    <View style={{ paddingHorizontal: 15 }}>
      <Card style={{ gap: 14 }}>
        <View style={{ gap: 6 }}>
          <Text
            style={{
              fontFamily: theme.fonts.semiBold,
              fontSize: theme.fontSize('lg'),
            }}
          >
            {i18n.t('faq_stillNeedHelp')}
          </Text>
          <Text style={{ color: theme.colors.textAlt, lineHeight: 22 }}>
            {i18n.t('helpContact_ctaDescription')}
          </Text>
        </View>
        <ActionButton
          size='md'
          submitShortcut={false}
          onPress={onPressReachOut}
          testID='faq-support-reach-out'
          style={{
            backgroundColor: theme.colors.accent,
            borderRadius: 999,
            minHeight: 44,
            paddingVertical: 11,
            paddingHorizontal: 20,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            alignSelf: 'flex-start',
          }}
        >
          <LucideIcon
            icon={MailIcon}
            size={17}
            color={theme.colors.textInverse}
          />
          <Text
            style={{
              fontFamily: theme.fonts.bold,
              fontSize: theme.fontSize('md'),
              color: theme.colors.textInverse,
            }}
          >
            {i18n.t('helpContact_title')}
          </Text>
        </ActionButton>
      </Card>
    </View>
  )
}
