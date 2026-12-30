import { Heart as HeartIcon } from 'lucide-react-native'
import LucideIcon from '@/components/ui/LucideIcon'
import { useState } from 'react'
import {
  LayoutChangeEvent,
  NativeSyntheticEvent,
  Platform,
  TextLayoutEventData,
  View,
} from 'react-native'
import { Image as ExpoImage } from 'expo-image'
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view'
import OnboardingNav from '@/features/onboarding/components/OnboardingNav'
import Text from '@/components/ui/MyText'
import Wrapper from '@/components/ui/layout/Wrapper'
import ActionButton from '@/components/ui/ActionButton'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { tracking } from '@/lib/tracking'

interface Props {
  goBack: () => void
  goNext: () => void
}

const IMAGE_SIZE = 102
const HALO_PADDING = 4
const IMAGE_SLOT = IMAGE_SIZE + HALO_PADDING * 2
const IMAGE_GAP = 14
const BODY_LINE_HEIGHT = 26
const LINES_BESIDE_IMAGE = Math.ceil(IMAGE_SLOT / BODY_LINE_HEIGHT)

const FounderNote = ({ goBack, goNext }: Props) => {
  const theme = useTheme()
  const body = i18n.t('founderNoteBody')
  const [wrapWidth, setWrapWidth] = useState<number | null>(null)
  const [splitIndex, setSplitIndex] = useState<number | null>(null)

  const supportsTextLayout = Platform.OS !== 'web'

  const handleWrapLayout = (e: LayoutChangeEvent) => {
    const width = e.nativeEvent.layout.width
    if (wrapWidth === null && width > 0) {
      setWrapWidth(width)
    }
  }

  const handleMeasureTextLayout = (
    e: NativeSyntheticEvent<TextLayoutEventData>
  ) => {
    const { lines } = e.nativeEvent
    if (lines.length <= LINES_BESIDE_IMAGE) {
      setSplitIndex(body.length)
      return
    }
    let index = 0
    for (let i = 0; i < LINES_BESIDE_IMAGE; i++) {
      index += lines[i].text.length
    }
    setSplitIndex(index)
  }

  const besideText = splitIndex !== null ? body.slice(0, splitIndex) : body
  const belowText = splitIndex !== null ? body.slice(splitIndex) : ''
  const besideWidth =
    wrapWidth !== null ? wrapWidth - IMAGE_SLOT - IMAGE_GAP : 0
  const shouldMeasure =
    supportsTextLayout && besideWidth > 0 && splitIndex === null

  return (
    <Wrapper
      style={{
        flex: 1,
        paddingHorizontal: 20,
        paddingTop: 60,
        paddingBottom: 60,
      }}
    >
      <OnboardingNav goBack={goBack} />
      <KeyboardAwareScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: 30,
          paddingBottom: 20,
        }}
        showsVerticalScrollIndicator={false}
        enableOnAndroid={true}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            marginBottom: 18,
          }}
        >
          <View
            style={{
              width: 26,
              height: 26,
              borderRadius: 13,
              backgroundColor: theme.colors.supporterTranslucent,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <LucideIcon
              icon={HeartIcon}
              size={11}
              color={theme.colors.supporter}
              fill={theme.colors.supporter}
            />
          </View>
          <Text
            accessibilityRole='header'
            style={{
              fontSize: 11,
              fontFamily: theme.fonts.semiBold,
              color: theme.colors.supporterText,
              letterSpacing: tracking(1.2),
              textTransform: 'uppercase',
            }}
          >
            {i18n.t('founderNoteTitle')}
          </Text>
        </View>

        <View
          style={{
            backgroundColor: theme.colors.card,
            borderRadius: theme.numbers.borderRadiusLg,
            paddingVertical: 20,
            paddingHorizontal: 18,
            marginBottom: 24,
            borderStartWidth: 3,
            borderStartColor: theme.colors.supporter,
            shadowColor: theme.colors.shadow,
            shadowOffset: { width: 0, height: 1 },
            shadowOpacity: theme.numbers.shadowOpacity,
          }}
        >
          <View onLayout={supportsTextLayout ? handleWrapLayout : undefined}>
            {shouldMeasure && (
              <Text
                onTextLayout={handleMeasureTextLayout}
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility='no-hide-descendants'
                pointerEvents='none'
                style={{
                  position: 'absolute',
                  opacity: 0,
                  width: besideWidth,
                  fontSize: 16,
                  lineHeight: BODY_LINE_HEIGHT,
                }}
              >
                {body}
              </Text>
            )}
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: IMAGE_GAP,
              }}
            >
              <View
                style={{
                  padding: HALO_PADDING,
                  borderRadius: IMAGE_SLOT / 2,
                  backgroundColor: theme.colors.supporterTranslucent,
                }}
              >
                <ExpoImage
                  source={require('@/assets/levi-portrait.webp')}
                  style={{
                    width: IMAGE_SIZE,
                    height: IMAGE_SIZE,
                    borderRadius: IMAGE_SIZE / 2,
                  }}
                  contentFit='cover'
                  cachePolicy='memory-disk'
                  transition={150}
                />
              </View>
              <Text
                style={{
                  flex: 1,
                  fontSize: 16,
                  color: theme.colors.text,
                  lineHeight: BODY_LINE_HEIGHT,
                }}
              >
                {besideText}
              </Text>
            </View>
            {belowText.length > 0 && (
              <Text
                style={{
                  fontSize: 16,
                  color: theme.colors.text,
                  lineHeight: BODY_LINE_HEIGHT,
                }}
              >
                {belowText}
              </Text>
            )}
          </View>

          <View style={{ marginTop: 8, alignItems: 'flex-start', gap: 4 }}>
            <ExpoImage
              source={require('@/assets/signature.webp')}
              style={{
                width: 180,
                height: 64,
              }}
              contentFit='contain'
              cachePolicy='memory-disk'
              tintColor={theme.colors.text}
            />
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontFamily: theme.fonts.semiBold,
                  color: theme.colors.text,
                  letterSpacing: tracking(0.3),
                }}
              >
                {i18n.t('founderNoteSignOff')}
              </Text>
              <LucideIcon
                icon={HeartIcon}
                size={12}
                color={theme.colors.supporter}
                fill={theme.colors.supporter}
              />
            </View>
          </View>

          <Text
            style={{
              marginTop: 16,
              fontSize: 14,
              color: theme.colors.textAlt,
              lineHeight: 20,
            }}
          >
            {i18n.t('founderNotePostscript')}
          </Text>
        </View>
      </KeyboardAwareScrollView>
      {}
      <ActionButton onPress={goNext}>{i18n.t('onboardingFinish')}</ActionButton>
    </Wrapper>
  )
}

export default FounderNote
