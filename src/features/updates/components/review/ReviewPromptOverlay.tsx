import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  BackHandler,
  LayoutChangeEvent,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import { getLocales } from 'expo-localization'
import * as StoreReview from 'expo-store-review'
import { X as XIcon } from 'lucide-react-native'
import {
  PostHogPersistedProperty,
  PostHogProvider,
  SurveyModal,
  type Survey,
} from 'posthog-react-native'
import { applySurveyTranslation } from '@posthog/core/surveys'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import FoldPane from '@/components/ui/layout/FoldPane'
import useTheme from '@/contexts/theme'
import { analytics, surveyClient } from '@/lib/analytics'
import Haptics from '@/lib/haptics'
import i18n, { handleLangFallback } from '@/lib/locales'
import { openStoreListing } from '@/lib/storeListing'
import {
  closeSurvey,
  surveyAppearance,
  surveyEventProperties,
} from '@/lib/surveySdk'
import { tracking } from '@/lib/tracking'
import { usePreferences } from '@/stores/preferences'
import { useTakeover } from '@/stores/takeover'
import { DISPLAY_FONT_SCALE_CAP } from '@/features/onboarding/constants/welcome'
import { selectStoreReviews } from '@/features/updates/constants/storeReviews'
import { REVIEW_FEEDBACK_SURVEY_ID } from '@/features/updates/lib/reviewPrompt'
import type { ReviewPromptSource } from '@/features/updates/stores/reviewPrompt'
import CommunityProof from '@/features/updates/components/review/CommunityProof'
import LaurelStars from '@/features/updates/components/review/LaurelStars'
import ReviewAmbientGlow from '@/features/updates/components/review/ReviewAmbientGlow'
import ReviewMarquee from '@/features/updates/components/review/ReviewMarquee'

type DismissMethod = 'close' | 'back' | 'feedback_submitted'

interface Props {
  source: ReviewPromptSource
  onClosed: () => void
}

const CLOSE_DURATION_MS = 260

const ReviewPromptOverlay = ({ source, onClosed }: Props) => {
  const theme = useTheme()
  const isDark = theme.colors.background === '#121212'
  const insets = useSafeAreaInsets()
  const window = useWindowDimensions()
  const reduceMotion = useReducedMotion()
  const locale = usePreferences((s) => s.locale)
  const updateLastTimeRequestedStoreReview = usePreferences(
    (s) => s.updateLastTimeRequestedStoreReview
  )
  const language = handleLangFallback(
    locale ?? getLocales()[0]?.languageTag.toLowerCase() ?? 'en-us'
  ).locale

  const reviews = selectStoreReviews(language)
  const compact = window.height < 720

  const [size, setSize] = useState({
    width: window.width,
    height: window.height,
  })
  const [hasRated, setHasRated] = useState(false)
  const [survey, setSurvey] = useState<Survey | null>(null)
  const [openedSurvey, setOpenedSurvey] = useState<{
    survey: Survey
    matchedKey: string | null
  } | null>(null)

  const closingRef = useRef(false)
  const backdropOpacity = useSharedValue(reduceMotion ? 1 : 0)
  const heroProgress = useSharedValue(reduceMotion ? 1 : 0)
  const proofProgress = useSharedValue(reduceMotion ? 1 : 0)
  const marqueeProgress = useSharedValue(reduceMotion ? 1 : 0)
  const ctaProgress = useSharedValue(reduceMotion ? 1 : 0)

  useEffect(() => {
    analytics.capture('review_prompt_shown', { source })
  }, [source])

  useEffect(() => {
    if (reduceMotion) return
    const ease = Easing.out(Easing.cubic)
    backdropOpacity.value = withTiming(1, { duration: 320, easing: ease })
    heroProgress.value = withDelay(
      80,
      withTiming(1, { duration: 480, easing: ease })
    )
    proofProgress.value = withDelay(
      200,
      withTiming(1, { duration: 460, easing: ease })
    )
    marqueeProgress.value = withDelay(
      300,
      withTiming(1, { duration: 520, easing: ease })
    )
    ctaProgress.value = withDelay(
      380,
      withTiming(1, { duration: 460, easing: ease })
    )
  }, [
    backdropOpacity,
    ctaProgress,
    heroProgress,
    marqueeProgress,
    proofProgress,
    reduceMotion,
  ])

  useEffect(() => {
    const client = surveyClient
    if (!client) return
    let cancelled = false
    void client
      .ready()
      .then(() => client._onSurveysReady())
      .then(() => client.getSurveys())
      .then((items) => {
        if (cancelled) return
        setSurvey(
          items.find(
            (item) =>
              item.id === REVIEW_FEEDBACK_SURVEY_ID &&
              !!item.start_date &&
              !item.end_date
          ) ?? null
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const finish = (method: DismissMethod) => {
    if (closingRef.current) return
    closingRef.current = true
    analytics.capture('review_prompt_dismissed', {
      source,
      after_rate: hasRated,
      method,
    })
    if (reduceMotion) {
      onClosed()
      return
    }
    backdropOpacity.value = withTiming(
      0,
      { duration: CLOSE_DURATION_MS, easing: Easing.in(Easing.cubic) },
      (done) => {
        if (done) scheduleOnRN(onClosed)
      }
    )
  }

  const rootFocused = useIsFocused()
  const onScreen = useTakeover(
    (s) => s.arbiter.active?.kind === 'review-prompt'
  )
  useEffect(() => {
    if (!rootFocused || !onScreen || openedSurvey) return
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        finish('back')
        return true
      }
    )
    return () => subscription.remove()
  })

  const handlePrimaryPress = async () => {
    void Haptics.light().catch(() => {})
    if (!hasRated) {
      setHasRated(true)
      updateLastTimeRequestedStoreReview()
      analytics.capture('review_prompt_rate_tapped', { source })
      try {
        if (await StoreReview.hasAction()) {
          await StoreReview.requestReview()
          return
        }
      } catch {}
      await openStoreListing({ review: true })
      return
    }

    analytics.capture('review_prompt_write_review_tapped', { source })
    await openStoreListing({ review: true })
  }

  const handleFeedbackPress = () => {
    if (!survey || !surveyClient) {
      analytics.capture('review_prompt_feedback_unavailable', { source })
      Alert.alert(
        i18n.t('reviewPrompt_feedbackUnavailableTitle'),
        i18n.t('reviewPrompt_feedbackUnavailableBody')
      )
      return
    }
    analytics.capture('review_prompt_feedback_opened', { source })
    setOpenedSurvey(applySurveyTranslation(survey, language))
  }

  const handleSurveyClose = (submitted: boolean) => {
    const client = surveyClient
    if (openedSurvey && client) {
      closeSurvey(client, openedSurvey.survey, submitted)
    }
    setOpenedSurvey(null)
    if (submitted) {
      updateLastTimeRequestedStoreReview()
      analytics.capture('review_prompt_feedback_submitted', { source })
      finish('feedback_submitted')
    }
  }

  const rootStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }))
  const heroStyle = useAnimatedStyle(() => ({
    opacity: heroProgress.value,
    transform: [{ translateY: (1 - heroProgress.value) * 14 }],
  }))
  const proofStyle = useAnimatedStyle(() => ({
    opacity: proofProgress.value,
    transform: [{ translateY: (1 - proofProgress.value) * 12 }],
  }))
  const marqueeStyle = useAnimatedStyle(() => ({
    opacity: marqueeProgress.value,
    transform: [{ translateY: (1 - marqueeProgress.value) * 16 }],
  }))
  const ctaStyle = useAnimatedStyle(() => ({
    opacity: ctaProgress.value,
    transform: [{ translateY: (1 - ctaProgress.value) * 14 }],
  }))

  const canvasBg = isDark ? '#060708' : '#FAFAF8'
  const titleColor = isDark ? '#FFFFFF' : '#111315'
  const subtitleColor = isDark
    ? 'rgba(255, 255, 255, 0.64)'
    : 'rgba(17, 19, 21, 0.62)'
  const feedbackColor = isDark
    ? 'rgba(255, 255, 255, 0.86)'
    : 'rgba(17, 19, 21, 0.78)'
  const primaryBg = isDark ? '#FFFFFF' : '#111315'
  const primaryText = isDark ? '#0B0C0E' : '#FFFFFF'
  const closeBg = isDark
    ? 'rgba(255, 255, 255, 0.09)'
    : 'rgba(17, 19, 21, 0.06)'
  const closeBorder = isDark
    ? 'rgba(255, 255, 255, 0.14)'
    : 'rgba(17, 19, 21, 0.10)'

  return (
    <Animated.View
      accessibilityViewIsModal
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: canvasBg },
        rootStyle,
      ]}
      onLayout={(e: LayoutChangeEvent) => {
        const { width, height } = e.nativeEvent.layout
        setSize((prev) =>
          prev.width === width && prev.height === height
            ? prev
            : { width, height }
        )
      }}
    >
      <ReviewAmbientGlow
        width={size.width}
        height={size.height}
        isDark={isDark}
        reduceMotion={reduceMotion}
      />

      <FoldPane pointerEvents='auto'>
        <View
          style={[
            styles.shell,
            {
              paddingTop: insets.top + 6,
              paddingBottom: Math.max(insets.bottom, 20),
            },
          ]}
        >
          <View style={styles.topBar}>
            <Button
              onPress={() => finish('close')}
              accessibilityRole='button'
              accessibilityLabel={i18n.t('close')}
              style={styles.closeHit}
            >
              <View
                style={[
                  styles.closeCircle,
                  { backgroundColor: closeBg, borderColor: closeBorder },
                ]}
              >
                <LucideIcon icon={XIcon} size={18} color={titleColor} />
              </View>
            </Button>
          </View>

          <ScrollView
            bounces={false}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[
              styles.bodyScroll,
              { gap: compact ? 20 : 28 },
            ]}
          >
            <Animated.View
              style={[styles.heroBlock, { gap: compact ? 14 : 18 }, heroStyle]}
            >
              <LaurelStars
                color={titleColor}
                starColor={isDark ? '#FFFFFF' : '#F59E0B'}
                reduceMotion={reduceMotion}
                compact={compact}
              />

              <View style={styles.headingGroup}>
                <Text
                  accessibilityRole='header'
                  maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
                  style={[
                    styles.title,
                    {
                      color: titleColor,
                      fontFamily: theme.fonts.bold,
                      fontSize: compact ? 25 : 29,
                      letterSpacing: tracking(-0.6),
                    },
                  ]}
                >
                  {i18n.t('reviewPrompt_title')}
                </Text>
                <Text
                  maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
                  style={[
                    styles.subtitle,
                    {
                      color: subtitleColor,
                      fontFamily: theme.fonts.regular,
                      fontSize: compact ? 14 : 15,
                      lineHeight: compact ? 20 : 22,
                    },
                  ]}
                >
                  {i18n.t('reviewPrompt_subtitle')}
                </Text>
              </View>
            </Animated.View>

            <Animated.View style={proofStyle}>
              <CommunityProof
                isDark={isDark}
                ringColor={canvasBg}
                textColor={titleColor}
                compact={compact}
              />
            </Animated.View>

            <Animated.View style={[styles.marqueeWrap, marqueeStyle]}>
              <ReviewMarquee
                reviews={reviews}
                isDark={isDark}
                reduceMotion={reduceMotion}
                compact={compact}
              />
            </Animated.View>
          </ScrollView>

          <Animated.View style={[styles.ctaArea, ctaStyle]}>
            <Button
              onPress={handleFeedbackPress}
              accessibilityRole='button'
              style={styles.feedbackButton}
            >
              <Text
                maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
                style={[
                  styles.feedbackLabel,
                  {
                    color: feedbackColor,
                    fontFamily: theme.fonts.medium,
                  },
                ]}
              >
                {i18n.t('reviewPrompt_notHappyFeedback')}
              </Text>
            </Button>

            <Button
              onPress={handlePrimaryPress}
              accessibilityRole='button'
              submitShortcut
              style={[styles.primaryButton, { backgroundColor: primaryBg }]}
            >
              <Text
                maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
                style={[
                  styles.primaryLabel,
                  {
                    color: primaryText,
                    fontFamily: theme.fonts.bold,
                  },
                ]}
              >
                {hasRated
                  ? i18n.t('reviewPrompt_writeReview')
                  : i18n.t('continue')}
              </Text>
            </Button>
          </Animated.View>
        </View>
      </FoldPane>

      {openedSurvey && surveyClient && (
        <PostHogProvider
          client={surveyClient}
          autocapture={false}
          style={{ flex: 0 }}
        >
          <SurveyModal
            survey={openedSurvey.survey}
            surveyLanguage={openedSurvey.matchedKey}
            appearance={{
              ...surveyAppearance(theme.colors),
              ...openedSurvey.survey.appearance,
            }}
            onShow={() => {
              surveyClient?.capture(
                'survey shown',
                surveyEventProperties(openedSurvey.survey)
              )
              surveyClient?.setPersistedProperty(
                PostHogPersistedProperty.SurveyLastSeenDate,
                new Date().toISOString()
              )
            }}
            onClose={handleSurveyClose}
          />
        </PostHogProvider>
      )}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: 14,
  },
  closeHit: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyScroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 8,
  },
  heroBlock: {
    alignItems: 'center',
    paddingHorizontal: 28,
  },
  headingGroup: {
    alignItems: 'center',
    gap: 8,
    maxWidth: 320,
  },
  title: {
    textAlign: 'center',
  },
  subtitle: {
    textAlign: 'center',
  },
  marqueeWrap: {
    width: '100%',
  },
  ctaArea: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    paddingHorizontal: 24,
    paddingTop: 10,
    gap: 6,
  },
  feedbackButton: {
    minHeight: 44,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  feedbackLabel: {
    fontSize: 14,
    textAlign: 'center',
  },
  primaryButton: {
    height: 56,
    borderRadius: 999,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  primaryLabel: {
    fontSize: 16.5,
  },
})

export default ReviewPromptOverlay
