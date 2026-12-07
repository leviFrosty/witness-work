import { View } from 'react-native'
import {
  Clock as ClockIcon,
  Globe as GlobeIcon,
  Scale as ScaleIcon,
  ShieldCheck as ShieldCheckIcon,
  SquareArrowOutUpRight as ExternalIcon,
  X as XIcon,
} from 'lucide-react-native'
import Sheet from '@/components/ui/Sheet'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import links from '@/constants/links'
import useTheme from '@/contexts/theme'
import { openURL } from '@/lib/links'
import i18n from '@/lib/locales'

type Props = {
  open: boolean
  setOpen: (open: boolean) => void
}

const POINTS: ReadonlyArray<{
  icon: AppIcon
  title:
    | 'gdprDisclosures_controllerTitle'
    | 'gdprDisclosures_processorsTitle'
    | 'gdprDisclosures_retentionTitle'
    | 'gdprDisclosures_rightsTitle'
  body:
    | 'gdprDisclosures_controllerBody'
    | 'gdprDisclosures_processorsBody'
    | 'gdprDisclosures_retentionBody'
    | 'gdprDisclosures_rightsBody'
}> = [
  {
    icon: ShieldCheckIcon,
    title: 'gdprDisclosures_controllerTitle',
    body: 'gdprDisclosures_controllerBody',
  },
  {
    icon: GlobeIcon,
    title: 'gdprDisclosures_processorsTitle',
    body: 'gdprDisclosures_processorsBody',
  },
  {
    icon: ClockIcon,
    title: 'gdprDisclosures_retentionTitle',
    body: 'gdprDisclosures_retentionBody',
  },
  {
    icon: ScaleIcon,
    title: 'gdprDisclosures_rightsTitle',
    body: 'gdprDisclosures_rightsBody',
  },
]

const GdprPrivacyDisclosuresSheet = ({ open, setOpen }: Props) => {
  const theme = useTheme()

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Sheet.ScrollView
        contentContainerStyle={{
          width: '100%',
          maxWidth: inputLayout.contentMaxWidth,
          alignSelf: 'center',
          padding: 24,
          paddingBottom: 32,
          gap: 20,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: 12,
          }}
        >
          <View style={{ flex: 1, gap: 6 }}>
            <Text
              accessibilityRole='header'
              style={{
                fontSize: theme.fontSize('xl'),
                fontFamily: theme.fonts.bold,
                color: theme.colors.text,
              }}
            >
              {i18n.t('gdprDisclosures_title')}
            </Text>
            <Text
              style={{
                fontSize: theme.fontSize('sm'),
                color: theme.colors.textAlt,
                lineHeight: 20,
              }}
            >
              {i18n.t('gdprDisclosures_intro')}
            </Text>
          </View>
          <IconButton
            noTransform
            icon={XIcon}
            size='xl'
            onPress={() => setOpen(false)}
            accessibilityLabel={i18n.t('close')}
          />
        </View>

        <View style={{ gap: 18 }}>
          {POINTS.map((point) => (
            <View
              key={point.title}
              accessible
              style={{ flexDirection: 'row', gap: 14 }}
            >
              <View
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  backgroundColor: theme.colors.accentTranslucent,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <LucideIcon
                  icon={point.icon}
                  size={20}
                  color={theme.colors.accent}
                />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text
                  style={{
                    fontSize: theme.fontSize('md'),
                    fontFamily: theme.fonts.semiBold,
                    color: theme.colors.text,
                  }}
                >
                  {i18n.t(point.title)}
                </Text>
                <Text
                  style={{
                    fontSize: theme.fontSize('sm'),
                    color: theme.colors.textAlt,
                    lineHeight: 20,
                  }}
                >
                  {i18n.t(point.body)}
                </Text>
              </View>
            </View>
          ))}
        </View>

        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            columnGap: 24,
            rowGap: 8,
            paddingTop: 4,
          }}
        >
          <Button
            noTransform
            accessibilityRole='link'
            onPress={() => void openURL(links.privacyPolicy)}
            style={{
              minHeight: 44,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              backgroundColor: 'transparent',
            }}
          >
            <Text
              style={{
                fontSize: theme.fontSize('md'),
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.accent,
              }}
            >
              {i18n.t('privacyPolicy')}
            </Text>
            <LucideIcon
              icon={ExternalIcon}
              size={14}
              color={theme.colors.accent}
            />
          </Button>
          <Button
            noTransform
            accessibilityRole='link'
            onPress={() => void openURL(links.termsOfUse)}
            style={{
              minHeight: 44,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              backgroundColor: 'transparent',
            }}
          >
            <Text
              style={{
                fontSize: theme.fontSize('md'),
                fontFamily: theme.fonts.semiBold,
                color: theme.colors.accent,
              }}
            >
              {i18n.t('termsOfUse')}
            </Text>
            <LucideIcon
              icon={ExternalIcon}
              size={14}
              color={theme.colors.accent}
            />
          </Button>
        </View>
      </Sheet.ScrollView>
    </Sheet>
  )
}

export default GdprPrivacyDisclosuresSheet
