import {
  Calendar as CalendarIcon,
  Clock as ClockIcon,
  DoorOpen as DoorOpenIcon,
  IdCard as IdCardIcon,
} from 'lucide-react-native'
import { StyleSheet, View, useWindowDimensions } from 'react-native'
import * as Crypto from 'expo-crypto'
import { useNavigation } from '@react-navigation/native'
import { useShallow } from 'zustand/react/shallow'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import HomeSectionMenu from '@/components/HomeSectionMenu'
import useTheme from '@/contexts/theme'
import useAccessibilityTextSize from '@/hooks/useAccessibilityTextSize'
import usePublisher from '@/hooks/usePublisher'
import { analytics } from '@/lib/analytics'
import { isHomeSectionOn } from '@/lib/homeSections'
import i18n, { type TranslationKey } from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import type { RootStackNavigation } from '@/types/rootStack'
import { useOpenScribe } from '@/features/scribe/components/openScribe'
import { scribeKey } from '@/features/scribe/components/scribeCopy'
import ScribeMicOrb from '@/features/scribe/components/ScribeMicOrb'
import { ScribeLabel } from '@/features/scribe/components/ScribeBadge'

type Tile = 'time' | 'visit' | 'contact' | 'plan'

const TILES: Record<
  Tile,
  { icon: AppIcon; label: TranslationKey; a11y: TranslationKey }
> = {
  time: { icon: ClockIcon, label: 'quickActions_time', a11y: 'addTime' },
  visit: {
    icon: DoorOpenIcon,
    label: 'quickActions_visit',
    a11y: 'logVisitAction',
  },
  contact: {
    icon: IdCardIcon,
    label: 'quickActions_contact',
    a11y: 'addContact',
  },
  plan: { icon: CalendarIcon, label: 'quickActions_plan', a11y: 'createPlan' },
}

const TILE_GAP = 8

const NARROW_WINDOW = 360

const SectionLabel = ({ largeText }: { largeText: boolean }) => {
  const theme = useTheme()
  return (
    <Text
      numberOfLines={largeText ? undefined : 1}
      style={{
        fontFamily: theme.fonts.semiBold,
        color: theme.colors.text,
        fontSize: theme.fontSize('lg'),
      }}
    >
      {i18n.t('quickActions_sectionTitle')}
    </Text>
  )
}

const TileButton = ({
  tile,
  onPress,
  stacked,
}: {
  tile: Tile
  onPress: () => void

  stacked: boolean
}) => {
  const theme = useTheme()
  const { icon, label, a11y } = TILES[tile]
  return (
    <Button
      noTransform
      onPress={onPress}
      accessibilityLabel={i18n.t(a11y)}
      style={[
        {
          borderRadius: 14,
          backgroundColor: theme.colors.backgroundLighter,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.border,
          alignItems: 'center',
        },
        stacked
          ? {
              flexDirection: 'row',
              minHeight: 48,
              gap: 12,
              paddingHorizontal: 14,
              paddingVertical: 10,
            }
          : {
              flex: 1,
              minHeight: 58,
              justifyContent: 'center',
              gap: 6,
              paddingVertical: 10,
              paddingHorizontal: 6,
            },
      ]}
    >
      <LucideIcon icon={icon} size={20} color={theme.colors.accent} />
      <Text
        numberOfLines={stacked ? undefined : 1}
        adjustsFontSizeToFit={!stacked}
        minimumFontScale={0.8}
        style={{
          flexShrink: 1,
          fontSize: theme.fontSize('sm'),
          fontFamily: theme.fonts.semiBold,
          color: theme.colors.text,
        }}
      >
        {i18n.t(label)}
      </Text>
    </Button>
  )
}

const ScribeQuickActionsCard = () => {
  const theme = useTheme()
  const navigation = useNavigation<RootStackNavigation>()
  const { showsTimeEntry } = usePublisher()
  const { homeScreenElements, homeChecklistDismissed } = usePreferences(
    useShallow((s) => ({
      homeScreenElements: s.homeScreenElements,
      homeChecklistDismissed: s.homeChecklistDismissed,
    }))
  )
  const serviceReportShown = isHomeSectionOn(
    'serviceReport',
    homeScreenElements,
    homeChecklistDismissed
  )
  const scribe = useOpenScribe()
  const largeText = useAccessibilityTextSize()
  const narrow = useWindowDimensions().width < NARROW_WINDOW
  const orbBelow = largeText || narrow
  const tiles: Tile[] = [
    showsTimeEntry && !serviceReportShown ? 'time' : 'visit',
    'contact',
    'plan',
  ]

  const run = (tile: Tile) => {
    analytics.capture('quick_actions_tile_tapped', { tile })
    switch (tile) {
      case 'time':
        navigation.navigate('Add Time')
        break
      case 'visit':
        navigation.navigate('Log Visit')
        break
      case 'contact':
        navigation.navigate('Contact Form', { id: Crypto.randomUUID() })
        break
      case 'plan':
        navigation.navigate('PlanDay', {})
        break
    }
  }

  const tileButtons = tiles.map((tile) => (
    <TileButton
      key={tile}
      tile={tile}
      stacked={largeText}
      onPress={() => run(tile)}
    />
  ))
  const tileRow = largeText ? (
    <View style={{ gap: TILE_GAP }}>{tileButtons}</View>
  ) : (
    <View
      style={{
        flexDirection: 'row',
        marginHorizontal: -TILE_GAP / 2,
      }}
    >
      {tileButtons.map((button) => (
        <View
          key={button.key}
          style={{
            width: `${100 / tiles.length}%`,
            paddingHorizontal: TILE_GAP / 2,
          }}
        >
          {button}
        </View>
      ))}
    </View>
  )
  const orbLabel = i18n.t(
    scribe.offline ? 'scribe_orbOfflineLabel' : scribeKey('scribe_orbLabel')
  )

  if (orbBelow)
    return (
      <HomeSectionMenu
        accessible={false}
        hoverRadius={theme.numbers.borderRadiusLg}
      >
        <Card style={{ gap: 12 }}>
          <SectionLabel largeText={largeText} />
          {tileRow}
          {!scribe.hidden && (
            <Button
              noTransform
              onPress={() => scribe.open('home_orb')}
              accessibilityLabel={orbLabel}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 8,
                paddingRight: 14,
                backgroundColor: 'transparent',
                borderRadius: theme.numbers.borderRadiusMd,
              }}
            >
              <ScribeMicOrb
                box={56}
                canvas={84}
                core={0.235}
                iconSize={18}
                offline={scribe.offline}
                surface={theme.colors.card}
                badgeOffset={7}
              />
              <ScribeLabel muted={scribe.offline} wrap />
            </Button>
          )}
        </Card>
      </HomeSectionMenu>
    )

  return (
    <HomeSectionMenu
      accessible={false}
      hoverRadius={theme.numbers.borderRadiusLg}
    >
      <Card style={{ gap: 0, flexDirection: 'row' }}>
        <View style={{ flex: 1, gap: 12 }}>
          <SectionLabel largeText={false} />
          {tileRow}
        </View>
        {!scribe.hidden && (
          <>
            <View
              style={{
                width: StyleSheet.hairlineWidth,
                marginVertical: 4,
                marginHorizontal: 14,
                backgroundColor: theme.colors.border,
              }}
            />
            <Button
              noTransform
              onPress={() => scribe.open('home_orb')}
              accessibilityLabel={orbLabel}
              style={{
                width: 72,
                alignSelf: 'center',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                backgroundColor: 'transparent',
                borderRadius: theme.numbers.borderRadiusMd,
              }}
            >
              <ScribeMicOrb
                box={56}
                canvas={84}
                core={0.235}
                iconSize={18}
                offline={scribe.offline}
                surface={theme.colors.card}
                badgeOffset={7}
                pausesOffscreen
              />
              <ScribeLabel muted={scribe.offline} />
            </Button>
          </>
        )}
      </Card>
    </HomeSectionMenu>
  )
}

export default ScribeQuickActionsCard
