import { useEffect } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated'
import { UserRound as UserRoundIcon } from 'lucide-react-native'
import Svg, { Path } from 'react-native-svg'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { tracking } from '@/lib/tracking'
import { DISPLAY_FONT_SCALE_CAP } from '@/features/onboarding/constants/welcome'
import type { StoreReviewQuote } from '@/features/updates/constants/storeReviews'

interface Props {
  reviews: StoreReviewQuote[]
  isDark: boolean
  reduceMotion: boolean
  compact?: boolean
}

const CARD_WIDTH = 276
const COMPACT_CARD_WIDTH = 248
const CARD_GAP = 14
const PIXELS_PER_SECOND = 28

const STAR_PATH =
  'M12 1.6l2.92 5.92 6.53.95-4.73 4.61 1.12 6.5L12 16.5l-5.84 3.08 1.12-6.5L2.55 8.47l6.53-.95L12 1.6z'

const StarRow = () => (
  <View style={styles.starRow} accessible={false}>
    {[0, 1, 2, 3, 4].map((index) => (
      <Svg key={index} width={14} height={14} viewBox='0 0 24 24'>
        <Path d={STAR_PATH} fill='#F59E0B' />
      </Svg>
    ))}
  </View>
)

const ReviewCard = ({
  review,
  isDark,
  width,
  compact,
}: {
  review: StoreReviewQuote
  isDark: boolean
  width: number
  compact?: boolean
}) => {
  const theme = useTheme()
  const cardBg = isDark
    ? 'rgba(255, 255, 255, 0.068)'
    : 'rgba(255, 255, 255, 0.88)'
  const cardBorder = isDark
    ? 'rgba(255, 255, 255, 0.11)'
    : 'rgba(17, 19, 21, 0.08)'
  const titleColor = isDark ? '#F5F6F7' : '#111315'
  const bodyColor = isDark
    ? 'rgba(245, 246, 247, 0.68)'
    : 'rgba(17, 19, 21, 0.68)'
  const metaColor = isDark
    ? 'rgba(245, 246, 247, 0.82)'
    : 'rgba(17, 19, 21, 0.78)'
  const sourceColor = isDark
    ? 'rgba(245, 246, 247, 0.56)'
    : 'rgba(17, 19, 21, 0.52)'

  return (
    <View
      style={[
        styles.card,
        {
          width,
          minHeight: compact ? 174 : 204,
          padding: compact ? 16 : 20,
          backgroundColor: cardBg,
          borderColor: cardBorder,
        },
      ]}
    >
      <View style={styles.cardBody}>
        <StarRow />
        <Text
          maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
          numberOfLines={2}
          style={[
            styles.title,
            {
              color: titleColor,
              fontFamily: theme.fonts.bold,
              fontSize: compact ? 14.5 : 15.5,
            },
          ]}
        >
          {review.title}
        </Text>
        <Text
          maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
          numberOfLines={compact ? 4 : 5}
          style={[
            styles.body,
            {
              color: bodyColor,
              fontFamily: theme.fonts.regular,
              fontSize: compact ? 13 : 13.5,
              lineHeight: compact ? 18 : 19.5,
            },
          ]}
        >
          {review.body}
        </Text>
      </View>

      <View style={styles.footer}>
        <View style={styles.authorRow}>
          <LucideIcon icon={UserRoundIcon} size={13} color={metaColor} />
          <Text
            maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
            numberOfLines={1}
            style={[
              styles.author,
              {
                color: metaColor,
                fontFamily: theme.fonts.semiBold,
              },
            ]}
          >
            {review.author}
          </Text>
        </View>
        <Text
          maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
          numberOfLines={1}
          style={[
            styles.source,
            {
              color: sourceColor,
              fontFamily: theme.fonts.medium,
            },
          ]}
        >
          {i18n.t('shareApp_appStore')}
        </Text>
      </View>
    </View>
  )
}

const ReviewMarquee = ({ reviews, isDark, reduceMotion, compact }: Props) => {
  const cardWidth = compact ? COMPACT_CARD_WIDTH : CARD_WIDTH
  const cycleWidth = reviews.length * (cardWidth + CARD_GAP)
  const durationMs = Math.max(
    6000,
    Math.round((cycleWidth / PIXELS_PER_SECOND) * 1000)
  )
  const translateX = useSharedValue(0)

  useEffect(() => {
    if (reduceMotion || cycleWidth <= 0) {
      translateX.value = 0
      return
    }
    translateX.value = 0
    translateX.value = withRepeat(
      withTiming(-cycleWidth, {
        duration: durationMs,
        easing: Easing.linear,
      }),
      -1,
      false
    )
  }, [cycleWidth, durationMs, reduceMotion, translateX])

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }],
  }))

  if (reduceMotion) {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.staticList}
        snapToInterval={cardWidth + CARD_GAP}
        decelerationRate='fast'
      >
        {reviews.map((review) => (
          <ReviewCard
            key={review.author}
            review={review}
            isDark={isDark}
            width={cardWidth}
            compact={compact}
          />
        ))}
      </ScrollView>
    )
  }

  return (
    <View style={styles.viewport}>
      <Animated.View style={[styles.track, trackStyle]}>
        {[0, 1].map((copy) => (
          <View
            key={copy}
            style={styles.segment}
            accessibilityElementsHidden={copy === 1}
            importantForAccessibility={
              copy === 1 ? 'no-hide-descendants' : 'auto'
            }
          >
            {reviews.map((review) => (
              <ReviewCard
                key={`${copy}:${review.author}`}
                review={review}
                isDark={isDark}
                width={cardWidth}
                compact={compact}
              />
            ))}
          </View>
        ))}
      </Animated.View>
    </View>
  )
}

const styles = StyleSheet.create({
  viewport: {
    width: '100%',
    overflow: 'hidden',
    direction: 'ltr',
  },
  track: {
    flexDirection: 'row',
    alignItems: 'stretch',
    paddingLeft: 16,
  },
  segment: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: CARD_GAP,
    marginRight: CARD_GAP,
  },
  staticList: {
    paddingHorizontal: 20,
    gap: CARD_GAP,
    alignItems: 'stretch',
  },
  card: {
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: 1,
    justifyContent: 'space-between',
    gap: 14,
  },
  cardBody: {
    gap: 8,
  },
  starRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    marginBottom: 2,
  },
  title: {
    letterSpacing: tracking(-0.2),
  },
  body: {},
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1,
  },
  author: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  source: {
    fontSize: 12,
  },
})

export default ReviewMarquee
