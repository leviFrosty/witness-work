import { Plus as PlusIcon } from 'lucide-react-native'
import { StyleSheet, View } from 'react-native'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import { DISPLAY_FONT_SCALE_CAP } from '@/features/onboarding/constants/welcome'

interface Props {
  isDark: boolean
  ringColor: string
  textColor: string
  compact?: boolean
}

const COMMUNITY_AVATARS = [
  { emoji: '🌻', background: '#2E7D52' },
  { emoji: '📖', background: '#2C6496' },
  { emoji: '🌿', background: '#4F772D' },
  { emoji: '✨', background: '#8C52A8' },
  { emoji: '😊', background: '#C66A2B' },
] as const

const CommunityProof = ({ isDark, ringColor, textColor, compact }: Props) => {
  const theme = useTheme()
  const size = compact ? 34 : 40
  const overlap = compact ? -9 : -11
  const emojiSize = compact ? 17 : 20

  return (
    <View style={[styles.container, { gap: compact ? 8 : 11 }]}>
      <View style={styles.avatarRow} accessible={false}>
        {COMMUNITY_AVATARS.map((item, index) => (
          <View
            key={item.emoji}
            style={[
              styles.ring,
              {
                backgroundColor: ringColor,
                borderRadius: (size + 4) / 2,
                marginLeft: index === 0 ? 0 : overlap,
              },
            ]}
          >
            <View
              style={[
                styles.avatar,
                {
                  width: size,
                  height: size,
                  borderRadius: size / 2,
                  backgroundColor: item.background,
                },
              ]}
            >
              <Text
                maxFontSizeMultiplier={1.1}
                style={{ fontSize: emojiSize, lineHeight: emojiSize + 4 }}
              >
                {item.emoji}
              </Text>
            </View>
          </View>
        ))}
        <View
          style={[
            styles.ring,
            {
              backgroundColor: ringColor,
              borderRadius: (size + 4) / 2,
              marginLeft: overlap,
            },
          ]}
        >
          <View
            style={[
              styles.avatar,
              {
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: isDark ? '#E07A22' : '#D97706',
              },
            ]}
          >
            <LucideIcon
              icon={PlusIcon}
              size={compact ? 16 : 19}
              strokeWidth={2.8}
              color='#FFFFFF'
            />
          </View>
        </View>
      </View>

      <Text
        maxFontSizeMultiplier={DISPLAY_FONT_SCALE_CAP}
        style={[
          styles.caption,
          {
            color: textColor,
            fontFamily: theme.fonts.semiBold,
            fontSize: compact ? 13.5 : 14.5,
          },
        ]}
      >
        {i18n.t('reviewPrompt_communityProof')}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
  },
  avatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    padding: 2,
  },
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  caption: {
    textAlign: 'center',
  },
})

export default CommunityProof
