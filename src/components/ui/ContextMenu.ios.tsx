import {
  ContextMenu as SwiftContextMenu,
  Group,
  Host,
  RNHostView,
} from '@expo/ui/swift-ui'
import { onAppear, onDisappear } from '@expo/ui/swift-ui/modifiers'
import { useEffect, useRef, useState } from 'react'
import { type LayoutChangeEvent, Pressable, View } from 'react-native'
import { usePreferences } from '@/stores/preferences'
import { isRtlLayout } from '@/lib/direction'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import MenuItems from '@/components/ui/MenuItems.ios'
import { scheduleDeferredHost } from '@/components/ui/deferredHostQueue'
import { menuAccessibilityProps, menuGroups } from '@/components/ui/menuEntries'
import type { ContextMenuProps } from '@/components/ui/ContextMenu.types'
import { useInReorderableGhost } from '@/components/ui/reorderable/context'
import useHostedContentWidth from '@/components/ui/useHostedContentWidth'

export default function ContextMenu({
  actions,
  children,
  onPress,
  accessibilityLabel,
  accessibilityRole,
  accessibilityState,
  accessible = true,
  disabled = false,
  preview,
  onOpenChange,
  pointerEffect = 'tint',
  hoverRadius,
  fitContent = false,
  hosted = false,
  deferHost = false,
  style,
  testID,
}: ContextMenuProps) {
  const colorScheme = usePreferences((s) => s.colorScheme)
  const { width, overflowed, onLayout, onContentLayout } =
    useHostedContentWidth(fitContent)
  const [contentHeight, setContentHeight] = useState<number>()

  const handleContentLayout = (event: LayoutChangeEvent) => {
    onContentLayout?.(event)
    if (hosted) return
    const next = event.nativeEvent.layout.height
    setContentHeight((current) => (current === next ? current : next))
  }

  const [armed, setArmed] = useState(false)
  const [hovered, setHovered] = useState(false)
  const shouldDefer = deferHost && !hosted
  const [hostMounted, setHostMounted] = useState(!shouldDefer)
  const touchingRef = useRef(false)
  const pendingMountRef = useRef(false)
  const tint = onPress && pointerEffect === 'tint'

  const ghost = useInReorderableGhost()
  const allGroups = ghost ? [] : menuGroups(actions)
  const hasActions = allGroups.length > 0

  useEffect(() => {
    if (!shouldDefer) {
      setHostMounted(true)
      return
    }
    if (hostMounted || !hasActions) return
    return scheduleDeferredHost(() => {
      if (touchingRef.current) {
        pendingMountRef.current = true
      } else {
        setHostMounted(true)
      }
    })
  }, [shouldDefer, hostMounted, hasActions])

  const groups = disabled ? [] : allGroups
  const a11y = accessible
    ? menuAccessibilityProps(groups)
    : { accessible: false }

  const trigger = onPress ? (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => pressed && { opacity: 0.7 }}
      accessibilityRole={accessible ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      testID={testID}
      {...a11y}
    >
      {children}
    </Pressable>
  ) : (
    <View
      accessible={accessible && groups.length > 0}
      accessibilityRole={accessibilityRole}
      accessibilityState={accessibilityState}
      {...a11y}
    >
      {children}
    </View>
  )

  const triggerEffect =
    onPress && pointerEffect !== 'tint' ? pointerEffect : 'none'

  if (!hasActions) {
    const content = (
      <PointerHover
        effect={triggerEffect}
        onHoverChange={tint ? setHovered : undefined}
      >
        <View style={[style, { borderRadius: hoverRadius }]}>
          {trigger}
          <HoverTint visible={!!tint && hovered} borderRadius={hoverRadius} />
        </View>
      </PointerHover>
    )
    return hosted ? <RNHostView matchContents>{content}</RNHostView> : content
  }

  if (shouldDefer && !hostMounted) {
    const handleDeferredLayout = (event: LayoutChangeEvent) => {
      onLayout?.(event)
      handleContentLayout(event)
    }
    const handleTouchEnd = () => {
      touchingRef.current = false
      if (pendingMountRef.current) {
        pendingMountRef.current = false
        setHostMounted(true)
      }
    }
    return (
      <PointerHover
        effect={triggerEffect}
        onHoverChange={(next) => {
          if (next) {
            if (!armed) setArmed(true)
            setHostMounted(true)
          }
          if (tint) setHovered(next)
        }}
      >
        <View
          style={[style, { borderRadius: hoverRadius }]}
          onLayout={handleDeferredLayout}
          onTouchStart={() => {
            touchingRef.current = true
          }}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
        >
          {trigger}
          <HoverTint visible={!!tint && hovered} borderRadius={hoverRadius} />
        </View>
      </PointerHover>
    )
  }

  const arm = () => {
    if (!armed) setArmed(true)
  }

  const menu = (
    <SwiftContextMenu>
      <SwiftContextMenu.Items>
        {armed ? <MenuItems groups={groups} /> : null}
      </SwiftContextMenu.Items>
      <SwiftContextMenu.Trigger>
        <RNHostView matchContents>
          <PointerHover
            effect={triggerEffect}
            onHoverChange={(next) => {
              if (next && !armed) setArmed(true)
              if (tint) setHovered(next)
            }}
          >
            <View
              style={{ width, borderRadius: hoverRadius }}
              onLayout={handleContentLayout}
              onTouchStart={!armed ? arm : undefined}
            >
              {trigger}
              <HoverTint
                visible={!!tint && hovered}
                borderRadius={hoverRadius}
              />
            </View>
          </PointerHover>
        </RNHostView>
      </SwiftContextMenu.Trigger>
      {armed && preview && !disabled ? (
        <SwiftContextMenu.Preview>
          <Group
            modifiers={
              onOpenChange && [
                onAppear(() => onOpenChange(true)),
                onDisappear(() => onOpenChange(false)),
              ]
            }
          >
            <RNHostView matchContents>{preview}</RNHostView>
          </Group>
        </SwiftContextMenu.Preview>
      ) : null}
    </SwiftContextMenu>
  )

  if (hosted) return menu

  return (
    <View style={style} onLayout={onLayout}>
      <Host
        key={isRtlLayout() || overflowed ? width : undefined}
        matchContents
        colorScheme={colorScheme}
        ignoreSafeArea='all'
        style={
          contentHeight !== undefined
            ? { minHeight: contentHeight, maxHeight: contentHeight }
            : undefined
        }
      >
        {menu}
      </Host>
    </View>
  )
}
