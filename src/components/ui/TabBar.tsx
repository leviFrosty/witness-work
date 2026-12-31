import {
  BookUser as BookUserIcon,
  CalendarDays as CalendarDaysIcon,
  ChartLine as ChartLineIcon,
  CircleQuestionMark as CircleQuestionMarkIcon,
  House as HouseIcon,
  Map as MapIcon,
  Plus as PlusIcon,
  Settings as SettingsIcon,
  Signpost as SignpostIcon,
  Users as UsersIcon,
  Wrench as WrenchIcon,
} from 'lucide-react-native'
import {
  type ReactNode,
  startTransition,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import {
  BottomTabBarHeightCallbackContext,
  BottomTabBarProps,
} from '@react-navigation/bottom-tabs'
import { BlurView } from '@/components/ui/BlurView'
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'

import useTheme from '@/contexts/theme'
import useGlassColorScheme from '@/hooks/useGlassColorScheme'
import i18n, { TranslationKey } from '@/lib/locales'
import IconButton from '@/components/ui/IconButton'
import Text from '@/components/ui/MyText'
import Button from '@/components/ui/Button'
import QuickActionSheet from '@/components/QuickActionSheet'
import QuickActionMenu from '@/components/QuickActionMenu'
import AnchoredPopover from '@/components/ui/AnchoredPopover'
import { RootStackNavigation } from '@/types/rootStack'
import { HomeTabStackNavigation } from '@/types/homeStack'
import useAdaptiveLayout from '@/hooks/useAdaptiveLayout'
import SidebarToggle from '@/components/ui/SidebarToggle'
import SidebarResizeHandle from '@/components/ui/SidebarResizeHandle'
import PointerTooltip from '@/components/ui/PointerTooltip'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import { webFocus } from '@/components/ui/webFocus'
import { supportsWebHover } from '@/lib/pointerHover'
import { refreshCurrentLocation } from '@/lib/currentLocation'
import { useTabBarHidden } from '@/stores/tabBarVisibility'
import { BARS_TRANSITION_MS } from '@/components/ui/ScrollAwayHeader'
import { alignText, isRtlLayout } from '@/lib/direction'
import { tracking } from '@/lib/tracking'
import {
  TabIcon,
  TabLabel,
  TabSelectionBackground,
} from '@/components/ui/TabBarSelection'
import {
  NAVIGATION_RAIL_MIN_WIDTH,
  SIDEBAR_INSET,
  SIDEBAR_PADDING,
} from '@/lib/sidebarLayout'

const CAPSULE_HEIGHT = 52
const RAIL_ITEM_SIZE = 48
const RAIL_PADDING = 4
const HORIZONTAL_MARGIN = 12
const PILL_GAP = 8
const SIDEBAR_RADIUS = 28
const SIDEBAR_CONTROL_RADIUS = SIDEBAR_RADIUS - SIDEBAR_PADDING

const HIDDEN_OVERSHOOT = 24

const CAPSULE_LABEL_FONT_SCALE_CAP = 1.3

const BAR_BACKING_ALPHA = 'cc'

export const TAB_BAR_HEIGHT = CAPSULE_HEIGHT

const liquidGlass = isLiquidGlassAvailable()

type Props = BottomTabBarProps & {
  shortcutHints?: Record<string, string>

  onPreloadTab?: (routeName: string) => void

  renderQuickActionLeading?: (close: () => void) => ReactNode

  renderSidebarAccount?: (compact: boolean) => ReactNode
}

const TabBar = ({
  state,
  descriptors,
  shortcutHints,
  onPreloadTab,
  renderQuickActionLeading,
  renderSidebarAccount,
  ...props
}: Props) => {
  const [sheetOpen, setSheetOpen] = useState(false)
  const [hoveredTab, setHoveredTab] = useState<string>()
  const [pendingRouteKey, setPendingRouteKey] = useState<string>()
  const pendingNavFrame = useRef<number | null>(null)
  const activeRouteKey = state.routes[state.index]?.key
  const quickActionFocusRef = useRef<View>(null)

  useEffect(() => {
    setPendingRouteKey(undefined)
  }, [activeRouteKey])

  useEffect(
    () => () => {
      if (
        pendingNavFrame.current !== null &&
        typeof cancelAnimationFrame === 'function'
      ) {
        cancelAnimationFrame(pendingNavFrame.current)
      }
    },
    []
  )
  const rootNavigation = props.navigation as unknown as RootStackNavigation &
    HomeTabStackNavigation
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const glassColorScheme = useGlassColorScheme()
  const isDark = theme.colors.background === '#121212'
  const {
    hasSidebar,
    sidebarVisible,
    sidebarCompact,
    sidebarWidth,
    navigationRail,
  } = useAdaptiveLayout({ liveResize: true })
  const rail = navigationRail !== null

  const iconOnly = sidebarCompact || rail

  const railTooltipPlacement =
    (navigationRail === 'right') !== isRtlLayout()
      ? ('left' as const)
      : ('right' as const)

  const hidden = useTabBarHidden()
  const reduceMotion = useReducedMotion()

  const reportHeight = useContext(BottomTabBarHeightCallbackContext)
  const barHeight = insets.bottom + CAPSULE_HEIGHT
  useEffect(() => {
    reportHeight?.(barHeight)
  }, [reportHeight, barHeight])

  const liveSidebarWidth = useSharedValue(sidebarWidth)
  const sidebarWidthStyle = useAnimatedStyle(() => ({
    width: liveSidebarWidth.value,
  }))

  useEffect(() => {
    if (sidebarWidth === 0) return

    liveSidebarWidth.value =
      liveSidebarWidth.value > 0
        ? withTiming(sidebarWidth, { duration: 200 })
        : sidebarWidth
  }, [liveSidebarWidth, sidebarWidth])

  const renderTab = (route: (typeof state.routes)[number], index: number) => {
    const { options } = descriptors[route.key]
    const label = route.name
    const labelKey: TranslationKey =
      label === 'Settings'
        ? 'settings'
        : label === 'Buddies'
          ? 'buddies_title'
          : (label as TranslationKey)
    const isFocused = state.index === index
    const isSelected = (pendingRouteKey ?? activeRouteKey) === route.key
    const isSettings = label === 'Settings'
    const shortcut = shortcutHints?.[route.key]

    const onPress = () => {
      const event = props.navigation.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      })
      if (!isFocused && !event.defaultPrevented) {
        if (
          pendingNavFrame.current !== null &&
          typeof cancelAnimationFrame === 'function'
        ) {
          cancelAnimationFrame(pendingNavFrame.current)
          pendingNavFrame.current = null
        }
        setPendingRouteKey(route.key)
        const navigate = () => {
          pendingNavFrame.current = null
          startTransition(() => {
            props.navigation.navigate(route.name, route.params)
            setPendingRouteKey(undefined)
          })
        }
        if (typeof requestAnimationFrame === 'function') {
          pendingNavFrame.current = requestAnimationFrame(navigate)
        } else {
          navigate()
        }
      }
    }

    const icon = (() => {
      switch (label) {
        case 'Home':
          return HouseIcon
        case 'Contacts':
          return BookUserIcon
        case 'Tools':
          return WrenchIcon
        case 'Progress':
          return ChartLineIcon
        case 'Schedule':
          return CalendarDaysIcon
        case 'Settings':
          return SettingsIcon
        case 'Buddies':
          return UsersIcon
        case 'Territories':
          return SignpostIcon
        case 'Map':
          return MapIcon
        default:
          return CircleQuestionMarkIcon
      }
    })()

    const colorFor = (focused: boolean) =>
      focused && !isSettings ? theme.colors.text : theme.colors.textAlt
    const iconColorFor = (focused: boolean) =>
      (hasSidebar && !isSettings) || (focused && !isSettings)
        ? theme.colors.accent
        : colorFor(focused)

    const itemRadius = rail
      ? RAIL_ITEM_SIZE / 2
      : hasSidebar
        ? SIDEBAR_CONTROL_RADIUS
        : (CAPSULE_HEIGHT - 8) / 2

    return (
      <PointerTooltip
        key={route.key}
        label={i18n.t(labelKey)}
        placement={railTooltipPlacement}
        enabled={(hasSidebar && sidebarCompact) || rail}
        effect={supportsWebHover ? 'none' : 'highlight'}
        style={{
          flex: hasSidebar || rail ? undefined : 1,
          borderRadius: itemRadius,
        }}
      >
        <PointerHover
          onHoverChange={
            supportsWebHover
              ? (hovered) => {
                  if (hovered && !isFocused) onPreloadTab?.(route.name)
                  setHoveredTab((current) =>
                    hovered
                      ? route.key
                      : current === route.key
                        ? undefined
                        : current
                  )
                }
              : undefined
          }
        >
          <Pressable
            {...(!hasSidebar ? webFocus('inset') : undefined)}
            accessibilityRole='button'
            accessibilityState={isSelected ? { selected: true } : {}}
            accessibilityLabel={
              options.tabBarAccessibilityLabel ?? i18n.t(labelKey)
            }
            onPress={onPress}
            onPressIn={
              !isFocused && onPreloadTab
                ? () => onPreloadTab(route.name)
                : undefined
            }
            onFocus={
              !isFocused && onPreloadTab
                ? () => onPreloadTab(route.name)
                : undefined
            }
            hitSlop={
              hasSidebar || rail
                ? 0
                : { top: 20, bottom: 20, left: 4, right: 4 }
            }
            style={({ pressed }) => ({
              flex: hasSidebar || rail ? undefined : 1,
              width: rail ? RAIL_ITEM_SIZE : undefined,
              height: rail
                ? RAIL_ITEM_SIZE
                : hasSidebar
                  ? undefined
                  : CAPSULE_HEIGHT - 8,
              flexDirection: hasSidebar ? 'row' : 'column',
              alignItems: 'center',
              justifyContent:
                hasSidebar && !sidebarCompact ? 'flex-start' : 'center',
              gap: hasSidebar ? 12 : 2,
              paddingHorizontal: hasSidebar ? (sidebarCompact ? 0 : 14) : 4,
              paddingVertical: hasSidebar ? 14 : 0,
              minHeight: hasSidebar ? 50 : undefined,
              borderRadius: itemRadius,
              borderCurve: 'continuous',
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <TabSelectionBackground
              selected={isSelected && !isSettings}
              color={theme.colors.accentTranslucent}
              borderRadius={itemRadius}
            />
            <HoverTint
              visible={hoveredTab === route.key}
              borderRadius={itemRadius}
              borderCurve='continuous'
            />
            <View>
              <TabIcon
                icon={icon}
                size={hasSidebar || rail ? 22 : 18}
                color={iconColorFor(false)}
                selectedColor={iconColorFor(true)}
                selected={isSelected}
              />
              {options.tabBarBadge !== undefined && (
                <View
                  style={{
                    position: 'absolute',
                    top: -2,
                    right: -4,
                    width: 9,
                    height: 9,
                    borderRadius: 4.5,
                    backgroundColor: theme.colors.error,
                  }}
                />
              )}
            </View>
            <View
              style={{
                flex: hasSidebar && !sidebarCompact ? 1 : undefined,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: iconOnly ? 'center' : undefined,
                position: iconOnly ? 'absolute' : undefined,
                bottom: iconOnly ? 1 : undefined,
                left: iconOnly ? 0 : undefined,
                right: iconOnly ? 0 : undefined,
                maxWidth: '100%',
                gap: 4,
              }}
            >
              {!sidebarCompact && !rail && (
                <TabLabel
                  label={i18n.t(labelKey)}
                  selected={isSelected}
                  look={{
                    color: colorFor(false),
                    fontFamily: theme.fonts.regular,
                  }}
                  selectedLook={{
                    color: colorFor(true),
                    fontFamily: theme.fonts.semiBold,
                  }}
                  fontSize={theme.fontSize(hasSidebar ? 'md' : 'xs')}
                  textAlign={hasSidebar ? alignText('start') : 'center'}
                  maxFontSizeMultiplier={
                    hasSidebar ? undefined : CAPSULE_LABEL_FONT_SCALE_CAP
                  }
                  fill={hasSidebar}
                />
              )}
              {shortcut && (
                <Text
                  accessible={false}
                  numberOfLines={1}
                  style={{
                    color: theme.colors.textAlt,
                    fontFamily: Platform.select({
                      ios: 'Menlo',
                      default: 'monospace',
                    }),
                    fontSize: theme.fontSize('xs') - 2,
                  }}
                >
                  {i18n.t('navigationShortcut', { number: shortcut })}
                </Text>
              )}
            </View>
          </Pressable>
        </PointerHover>
      </PointerTooltip>
    )
  }

  const pillShape = {
    flex: 1,
    height: CAPSULE_HEIGHT,
    borderRadius: CAPSULE_HEIGHT / 2,
    borderCurve: 'continuous' as const,
    overflow: 'hidden' as const,
  }

  const tabsRow = (
    <View
      style={{
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 4,
      }}
    >
      {state.routes.map(renderTab)}
    </View>
  )

  const mainPill = liquidGlass ? (
    <GlassView
      key='main'
      glassEffectStyle='regular'
      tintColor={theme.colors.card + BAR_BACKING_ALPHA}
      colorScheme={glassColorScheme}
      style={pillShape}
    >
      {tabsRow}
    </GlassView>
  ) : (
    <View
      key='main'
      style={[
        pillShape,
        { backgroundColor: theme.colors.card + BAR_BACKING_ALPHA },
      ]}
    >
      <BlurView
        tint={isDark ? 'dark' : 'light'}
        intensity={60}
        style={StyleSheet.absoluteFill}
      />
      {tabsRow}
    </View>
  )

  const accessoryShape = {
    width: CAPSULE_HEIGHT,
    height: CAPSULE_HEIGHT,
    borderRadius: CAPSULE_HEIGHT / 2,
    overflow: 'hidden' as const,
  }

  const plusButton = (
    <Button
      noTransform
      {...webFocus('inset')}
      onPress={() => {
        setSheetOpen(true)
      }}
      accessibilityLabel={i18n.t('quickAction')}
      hitSlop={{ top: 20, bottom: 20, left: 12, right: 12 }}
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: CAPSULE_HEIGHT / 2,
        backgroundColor: 'transparent',
      }}
    >
      <IconButton icon={PlusIcon} color={theme.colors.textInverse} size={24} />
    </Button>
  )

  const accessoryPill = liquidGlass ? (
    <GlassView
      key='accessory'
      glassEffectStyle='regular'
      tintColor={theme.colors.accent}
      colorScheme={glassColorScheme}
      isInteractive
      style={accessoryShape}
    >
      {plusButton}
    </GlassView>
  ) : (
    <View
      key='accessory'
      style={[accessoryShape, { backgroundColor: theme.colors.accent }]}
    >
      {plusButton}
    </View>
  )

  if (hasSidebar && !sidebarVisible) return null

  if (hasSidebar) {
    return (
      <Animated.View
        key='sidebar'
        pointerEvents='box-none'
        style={[
          sidebarWidthStyle,
          {
            flexGrow: 0,
            flexShrink: 0,
            paddingTop: insets.top + SIDEBAR_INSET,
            paddingBottom: insets.bottom + SIDEBAR_INSET,
            paddingHorizontal: SIDEBAR_INSET,
            backgroundColor: theme.colors.background,
          },
        ]}
      >
        <View
          style={{
            flex: 1,
            borderRadius: SIDEBAR_RADIUS,
            borderCurve: 'continuous',
            overflow: 'hidden',
            backgroundColor: liquidGlass
              ? 'transparent'
              : theme.colors.backgroundLighter,
          }}
        >
          {}
          {liquidGlass && (
            <GlassView
              pointerEvents='none'
              glassEffectStyle='regular'
              colorScheme={glassColorScheme}
              style={[
                StyleSheet.absoluteFill,
                { borderRadius: SIDEBAR_RADIUS, borderCurve: 'continuous' },
              ]}
            />
          )}
          <ScrollView
            style={{ flex: 1 }}
            contentInsetAdjustmentBehavior='never'
            contentContainerStyle={{
              flexGrow: 1,

              paddingTop: SIDEBAR_PADDING,
              paddingBottom: SIDEBAR_PADDING,
              paddingHorizontal: sidebarCompact ? 8 : SIDEBAR_PADDING,
              gap: 24,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: sidebarCompact ? 'center' : 'space-between',
                gap: 4,
              }}
            >
              {!sidebarCompact && (
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.85}
                  style={{
                    flex: 1,
                    paddingLeft: 4,
                    fontFamily: theme.fonts.bold,
                    fontSize: theme.fontSize('lg'),
                  }}
                >
                  {i18n.t('witnessWork')}
                </Text>
              )}
              <SidebarToggle mode='hide' />
            </View>
            <View style={{ gap: 16 }}>
              {(
                [
                  { key: 'overview', label: null, names: ['Home'] },
                  {
                    key: 'field',
                    label: 'navGroup_field' as TranslationKey,
                    names: ['Contacts', 'Map', 'Territories'],
                  },
                  {
                    key: 'reporting',
                    label: 'navGroup_reporting' as TranslationKey,
                    names: ['Progress'],
                  },
                  {
                    key: 'planning',
                    label: 'navGroup_planning' as TranslationKey,
                    names: ['Schedule', 'Buddies', 'Tools'],
                  },
                ] as const
              ).map((group, groupIndex) => {
                const entries = group.names
                  .map((name) => {
                    const index = state.routes.findIndex((r) => r.name === name)
                    return index >= 0
                      ? { route: state.routes[index], index }
                      : null
                  })
                  .filter(
                    (
                      entry
                    ): entry is {
                      route: (typeof state.routes)[number]
                      index: number
                    } => entry !== null
                  )
                if (entries.length === 0) return null
                return (
                  <View key={group.key} style={{ gap: 4 }}>
                    {group.label && !sidebarCompact ? (
                      <Text
                        style={{
                          paddingHorizontal: 14,
                          paddingBottom: 2,
                          fontSize: 11,
                          fontFamily: theme.fonts.semiBold,
                          color: theme.colors.textAlt,
                          textTransform: 'uppercase',
                          letterSpacing: tracking(0.8),
                        }}
                      >
                        {i18n.t(group.label)}
                      </Text>
                    ) : groupIndex > 0 && sidebarCompact ? (
                      <View
                        style={{
                          height: StyleSheet.hairlineWidth,
                          marginHorizontal: 12,
                          marginBottom: 6,
                          backgroundColor: theme.colors.border,
                        }}
                      />
                    ) : null}
                    {entries.map(({ route, index }) => renderTab(route, index))}
                  </View>
                )
              })}
            </View>
            <View style={{ marginTop: 'auto', gap: 12 }}>
              <View style={{ gap: 6 }}>
                {renderSidebarAccount?.(sidebarCompact)}
                {state.routes.map((route, index) =>
                  route.name === 'Settings' ? renderTab(route, index) : null
                )}
              </View>
              <AnchoredPopover
                contentWidth={400}
                accessibilityFocusRef={quickActionFocusRef}
                contentStyle={{ gap: 12 }}
                resolvePosition={({
                  anchor,
                  windowWidth,
                  windowHeight,
                  contentWidth,
                }) => ({
                  left: Math.min(
                    anchor.x + anchor.width + 12,
                    windowWidth - contentWidth - 12
                  ),
                  bottom: Math.max(
                    insets.bottom + 12,
                    windowHeight - anchor.y - anchor.height
                  ),
                  maxHeight: Math.max(
                    100,
                    Math.min(
                      anchor.y + anchor.height,
                      windowHeight - insets.bottom - 12
                    ) -
                      insets.top -
                      12
                  ),
                })}
                renderTrigger={({ onPress, anchorRef, expanded }) => (
                  <View ref={anchorRef} collapsable={false}>
                    <PointerTooltip
                      label={i18n.t('add')}
                      placement='right'
                      enabled={sidebarCompact}
                      effect='none'
                    >
                      <Button
                        noTransform
                        onPress={() => {
                          if (!expanded) void refreshCurrentLocation()
                          onPress()
                        }}
                        accessibilityLabel={i18n.t('quickAction')}
                        accessibilityState={{ expanded }}
                        style={{
                          minHeight: 48,
                          padding: sidebarCompact ? 0 : 12,
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: 8,
                          borderRadius: SIDEBAR_CONTROL_RADIUS,
                          borderCurve: 'continuous',
                          backgroundColor: theme.colors.accent,
                        }}
                      >
                        <IconButton
                          icon={PlusIcon}
                          color={theme.colors.textInverse}
                          size={20}
                        />
                        {!sidebarCompact && (
                          <Text
                            style={{
                              color: theme.colors.textInverse,
                              fontFamily: theme.fonts.semiBold,
                            }}
                          >
                            {i18n.t('add')}
                          </Text>
                        )}
                      </Button>
                    </PointerTooltip>
                  </View>
                )}
              >
                {({ close }) => (
                  <>
                    <View
                      ref={quickActionFocusRef}
                      accessible
                      accessibilityRole='header'
                    >
                      <Text
                        style={{
                          fontFamily: theme.fonts.semiBold,
                          fontSize: theme.fontSize('lg'),
                        }}
                      >
                        {i18n.t('quickAction')}
                      </Text>
                    </View>
                    <QuickActionMenu
                      navigation={rootNavigation}
                      onAction={close}
                      leading={renderQuickActionLeading?.(close)}
                    />
                  </>
                )}
              </AnchoredPopover>
            </View>
          </ScrollView>
        </View>
        <SidebarResizeHandle
          width={sidebarWidth}
          liveWidth={liveSidebarWidth}
        />
      </Animated.View>
    )
  }

  if (navigationRail) {
    const sideInset = navigationRail === 'right' ? insets.right : insets.left
    const railShape = {
      width: RAIL_ITEM_SIZE + RAIL_PADDING * 2,
      borderRadius: RAIL_ITEM_SIZE / 2 + RAIL_PADDING,
      borderCurve: 'continuous' as const,
      overflow: 'hidden' as const,
    }
    const railTabs = (
      <View style={{ padding: RAIL_PADDING, gap: 4 }}>
        {state.routes.map(renderTab)}
      </View>
    )

    return (
      <>
        <View
          style={{
            width: Math.max(sideInset, NAVIGATION_RAIL_MIN_WIDTH),
            alignItems: 'center',

            justifyContent: 'flex-end',
            gap: 12,
            paddingTop: insets.top + 12,
            paddingBottom: Math.max(insets.bottom, 12),
            backgroundColor: theme.colors.background,
          }}
        >
          {liquidGlass ? (
            <GlassView
              glassEffectStyle='regular'
              colorScheme={glassColorScheme}
              style={railShape}
            >
              {railTabs}
            </GlassView>
          ) : (
            <View
              style={[
                railShape,
                { backgroundColor: theme.colors.card + BAR_BACKING_ALPHA },
              ]}
            >
              <BlurView
                tint={isDark ? 'dark' : 'light'}
                intensity={60}
                style={StyleSheet.absoluteFill}
              />
              {railTabs}
            </View>
          )}
          {}
          <PointerTooltip
            label={i18n.t('settings')}
            placement={railTooltipPlacement}
            effect='none'
          >
            <IconButton
              icon={SettingsIcon}
              size={22}
              color={theme.colors.textAlt}
              accessibilityLabel={i18n.t('settings')}
              hitSlop={0}
              style={{
                width: RAIL_ITEM_SIZE,
                height: RAIL_ITEM_SIZE,
                borderRadius: RAIL_ITEM_SIZE / 2,
                alignItems: 'center',
                justifyContent: 'center',
              }}
              onPress={() => rootNavigation.navigate('SettingsMenu')}
              testID='rail-settings'
            />
          </PointerTooltip>
          <PointerTooltip
            label={i18n.t('add')}
            placement={railTooltipPlacement}
            effect='none'
          >
            <Button
              noTransform
              onPress={() => setSheetOpen(true)}
              accessibilityLabel={i18n.t('quickAction')}
              style={{
                width: RAIL_ITEM_SIZE + RAIL_PADDING * 2,
                height: RAIL_ITEM_SIZE + RAIL_PADDING * 2,
                borderRadius: RAIL_ITEM_SIZE / 2 + RAIL_PADDING,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.colors.accent,
              }}
            >
              <IconButton
                icon={PlusIcon}
                color={theme.colors.textInverse}
                size={22}
              />
            </Button>
          </PointerTooltip>
        </View>
        <QuickActionSheet
          navigation={rootNavigation}
          setSheetOpen={setSheetOpen}
          sheetOpen={sheetOpen}
          leading={renderQuickActionLeading?.(() => setSheetOpen(false))}
        />
      </>
    )
  }

  return (
    <>
      <Animated.View
        key='bar'
        pointerEvents={hidden ? 'none' : 'box-none'}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
        style={{
          position: 'absolute',
          left: HORIZONTAL_MARGIN,
          right: HORIZONTAL_MARGIN,
          bottom: insets.bottom,
          height: CAPSULE_HEIGHT,
          flexDirection: 'row',
          alignItems: 'center',
          gap: PILL_GAP,
          transform: [
            {
              translateY: hidden
                ? CAPSULE_HEIGHT + insets.bottom + HIDDEN_OVERSHOOT
                : 0,
            },
          ],
          transitionProperty: 'transform',
          transitionDuration: reduceMotion ? 0 : BARS_TRANSITION_MS,
          transitionTimingFunction: 'ease-in-out',
        }}
      >
        {mainPill}
        {accessoryPill}
      </Animated.View>
      <QuickActionSheet
        navigation={
          props.navigation as unknown as RootStackNavigation &
            HomeTabStackNavigation
        }
        setSheetOpen={setSheetOpen}
        sheetOpen={sheetOpen}
        leading={renderQuickActionLeading?.(() => setSheetOpen(false))}
      />
    </>
  )
}

export default TabBar
