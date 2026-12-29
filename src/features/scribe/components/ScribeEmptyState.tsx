import { View } from 'react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import useUnbrokenWords from '@/hooks/useUnbrokenWords'
import Haptics from '@/lib/haptics'
import i18n from '@/lib/locales'
import { useScribeAvailability, useScribeSuggestions } from '@/features/scribe'
import { trackSuggestionTapped } from '@/features/scribe/analytics'
import { ScribePill } from '@/features/scribe/components/ScribeBadge'

interface Props {
  onSelectSuggestion?: (text: string) => void
}

const ScribeEmptyState = ({ onSelectSuggestion }: Props) => {
  const theme = useTheme()
  const titleFit = useUnbrokenWords(i18n.t('scribe_emptyTitle'))
  const availability = useScribeAvailability()
  const { suggestions, source } = useScribeSuggestions()
  const canSend =
    availability.status === 'available' &&
    !availability.limited &&
    Boolean(onSelectSuggestion)

  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 16,
        paddingHorizontal: 8,
        paddingVertical: 28,
      }}
    >
      <ScribePill />
      <Text
        accessibilityRole='header'
        onTextLayout={titleFit.onTextLayout}
        style={{
          fontSize: theme.fontSize('2xl') * titleFit.scale,
          fontFamily: theme.fonts.bold,
          textAlign: 'center',
        }}
      >
        {i18n.t('scribe_emptyTitle')}
      </Text>
      {canSend && suggestions.length > 0 ? (
        <View
          style={{
            width: '100%',
            maxWidth: 560,
            flexDirection: 'row',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: 12,
            marginTop: 4,
          }}
        >
          {suggestions.map((suggestion, index) => (
            <Button
              key={`${index}:${suggestion}`}
              noTransform
              accessibilityRole='button'
              accessibilityLabel={suggestion}
              onPress={() => {
                void Haptics.for('scribe').selection()
                trackSuggestionTapped({ index, source })
                onSelectSuggestion?.(suggestion)
              }}
              style={{
                minHeight: MIN_TOUCH_TARGET,
                maxWidth: '100%',
                paddingHorizontal: 18,
                paddingVertical: 10,
                borderRadius: 999,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.card,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text
                numberOfLines={2}
                style={{
                  fontSize: theme.fontSize('md'),
                  fontFamily: theme.fonts.medium,
                  color: theme.colors.text,
                  textAlign: 'center',
                }}
              >
                {suggestion}
              </Text>
            </Button>
          ))}
        </View>
      ) : null}
    </View>
  )
}

export default ScribeEmptyState
