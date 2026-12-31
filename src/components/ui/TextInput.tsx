import { forwardRef, useState } from 'react'
import {
  Platform,
  StyleSheet,
  Text,
  TextInput as RNTextInput,
  type TextInputProps as RNTextInputProps,
  type TextStyle,
  View,
  type ViewStyle,
} from 'react-native'
import useTheme from '@/contexts/theme'
import { inputLayout } from '@/components/ui/inputs/InputLayout'
import { alignInput, alignText, type FlowAlign } from '@/lib/direction'
import { inputFontSize } from '@/lib/inputFontSize'
import { tracking } from '@/lib/tracking'

export interface TextInputProps extends Omit<RNTextInputProps, 'textAlign'> {
  textAlign?: FlowAlign | 'center'
  surface?: 'section' | 'screen'
  invalid?: boolean
  error?: string
  fontSize?: TextStyle['fontSize']
  fontFamily?: TextStyle['fontFamily']
  fontWeight?: TextStyle['fontWeight']
  lineHeight?: TextStyle['lineHeight']
  letterSpacing?: TextStyle['letterSpacing']
}

const OUTER_LAYOUT_KEYS = [
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'alignSelf',
  'width',
  'minWidth',
  'maxWidth',
  'margin',
  'marginHorizontal',
  'marginVertical',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'marginStart',
  'marginEnd',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'zIndex',
] as const

const PLACEHOLDER_ALIGN_VERTICAL = {
  top: 'flex-start',
  bottom: 'flex-end',
} as const

const WEB_SIDES = [
  ['Top', 'Vertical'],
  ['Bottom', 'Vertical'],
  ['Left', 'Horizontal'],
  ['Right', 'Horizontal'],
] as const

const WEB_FLOW_SIDES = { Start: 'InlineStart', End: 'InlineEnd' } as const

export const toWebSpacing = (style: Record<string, unknown>) => {
  for (const box of ['padding', 'margin'] as const) {
    for (const [side, axis] of WEB_SIDES) {
      const value = style[`${box}${side}`] ?? style[`${box}${axis}`]
      if (value !== undefined) style[`${box}${side}`] = value
      else if (style[box] !== undefined) style[`${box}${side}`] = style[box]
    }
    for (const [flow, inline] of Object.entries(WEB_FLOW_SIDES)) {
      if (style[`${box}${flow}`] !== undefined)
        style[`${box}${inline}`] = style[`${box}${flow}`]
      delete style[`${box}${flow}`]
    }
    delete style[box]
    delete style[`${box}Horizontal`]
    delete style[`${box}Vertical`]
  }
  return style
}

const toFlow = (
  align: TextStyle['textAlign'] | FlowAlign | undefined
): FlowAlign | 'center' => {
  if (align === 'center') return 'center'
  if (align === 'left' || align === 'start') return 'start'
  return 'end'
}

const TextInput = forwardRef<RNTextInput, TextInputProps>((props, ref) => {
  const {
    error,
    invalid,
    style,
    fontSize,
    fontFamily,
    fontWeight,
    lineHeight,
    letterSpacing,
    textAlign,
    textAlignVertical,
    surface = 'section',
    ...rest
  } = props
  const theme = useTheme()
  const onScreen = surface === 'screen'
  const isArea = onScreen && !!rest.multiline

  const flatStyle = StyleSheet.flatten(style)
  const flowAlign = toFlow(textAlign ?? flatStyle?.textAlign)
  const inputAlign = flowAlign === 'center' ? 'center' : alignInput(flowAlign)
  const transparentBackground = flatStyle?.backgroundColor === 'transparent'

  const resolvedStyle = StyleSheet.flatten([
    {
      minHeight: inputLayout.controlMinHeight,
      borderWidth: 0,
      borderStyle: 'solid',
      borderRadius: isArea
        ? inputLayout.sectionRadius
        : rest.multiline
          ? inputLayout.controlRadius
          : transparentBackground
            ? theme.numbers.borderRadiusSm
            : 999,
      borderCurve: 'continuous',
      borderColor: theme.colors.border,
      backgroundColor: onScreen
        ? theme.colors.backgroundLighter
        : theme.colors.background,
      paddingHorizontal: inputLayout.controlPadding,
      paddingVertical: isArea ? inputLayout.controlPadding : 10,
      fontFamily: theme.fonts.regular,
      fontSize: theme.fontSize('md'),
      color: theme.colors.text,
      ...(Platform.OS === 'web' && { outlineWidth: 0 }),
    } as TextStyle,
    {
      ...(fontSize !== undefined && { fontSize }),
      ...(fontFamily !== undefined && { fontFamily }),
      ...(fontWeight !== undefined && { fontWeight }),
      ...(lineHeight !== undefined && { lineHeight }),
      ...(letterSpacing !== undefined && {
        letterSpacing: tracking(letterSpacing),
      }),
      ...(textAlignVertical !== undefined && { textAlignVertical }),
    },
    flatStyle,
    { textAlign: inputAlign },
  ]) as TextStyle

  if (typeof resolvedStyle.fontSize === 'number')
    resolvedStyle.fontSize = inputFontSize(resolvedStyle.fontSize)

  resolvedStyle.fontFamily ??= theme.fonts.regular
  if (error || invalid) {
    resolvedStyle.borderWidth = 1
    resolvedStyle.borderColor = theme.colors.error
  }
  if (Platform.OS === 'web')
    toWebSpacing(resolvedStyle as unknown as Record<string, unknown>)
  const borderWidth = resolvedStyle.borderWidth ?? 0

  const accessibleLabel = rest.accessibilityLabel ?? rest['aria-label']
  const drawsPlaceholder =
    Platform.OS === 'android' &&
    !!accessibleLabel &&
    !!rest.placeholder &&
    rest.placeholder !== accessibleLabel
  const [uncontrolledText, setUncontrolledText] = useState(
    rest.defaultValue ?? ''
  )
  const isEmpty = !(rest.value ?? uncontrolledText)

  const [placeholderHeight, setPlaceholderHeight] = useState(0)

  const outerStyle: ViewStyle = {}
  const innerStyle = { ...(resolvedStyle as object) } as TextStyle &
    Record<string, unknown>
  if (drawsPlaceholder) {
    for (const key of OUTER_LAYOUT_KEYS) {
      if (innerStyle[key] === undefined) continue
      ;(outerStyle as Record<string, unknown>)[key] = innerStyle[key]
      delete innerStyle[key]
    }
    innerStyle.flexGrow = 1
  }
  const inset = (side: 'Top' | 'Right' | 'Bottom' | 'Left') => {
    const axis = side === 'Top' || side === 'Bottom' ? 'Vertical' : 'Horizontal'
    const padding =
      innerStyle[`padding${side}`] ??
      innerStyle[`padding${axis}`] ??
      innerStyle.padding
    return (typeof padding === 'number' ? padding : 0) + borderWidth
  }
  if (drawsPlaceholder && rest.multiline && isEmpty && placeholderHeight) {
    const fit = placeholderHeight + inset('Top') + inset('Bottom')
    const min = innerStyle.minHeight
    innerStyle.minHeight = typeof min === 'number' ? Math.max(min, fit) : fit
  }

  const input = (
    <RNTextInput
      ref={ref}
      style={resolvedStyle}
      placeholderTextColor={theme.colors.textAlt}
      hitSlop={{ top: 20, bottom: 20 }}
      clearButtonMode='while-editing'
      returnKeyType='next'
      {...rest}
      {...(Platform.OS === 'web' && {
        dataSet: rest.autoFocus ? { initialFocus: '' } : undefined,
        blurOnSubmit:
          rest.blurOnSubmit ?? rest.submitBehavior === 'blurAndSubmit',
      })}
      textAlign={inputAlign}
      {...(textAlignVertical !== undefined && { textAlignVertical })}
      {...(drawsPlaceholder && {
        style: innerStyle,
        placeholder: undefined,
        accessibilityHint:
          rest.accessibilityHint ?? (isEmpty ? rest.placeholder : undefined),
        onChangeText: (text: string) => {
          setUncontrolledText(text)
          rest.onChangeText?.(text)
        },
      })}
    />
  )

  if (!drawsPlaceholder) return input

  return (
    <View style={outerStyle}>
      {input}
      {isEmpty ? (
        <View
          pointerEvents='none'
          importantForAccessibility='no-hide-descendants'
          style={{
            ...StyleSheet.absoluteFill,

            ...(rest.multiline && { bottom: undefined, minHeight: '100%' }),
            paddingTop: inset('Top'),
            paddingRight: inset('Right'),
            paddingBottom: inset('Bottom'),
            paddingLeft: inset('Left'),
            justifyContent:
              PLACEHOLDER_ALIGN_VERTICAL[
                textAlignVertical as keyof typeof PLACEHOLDER_ALIGN_VERTICAL
              ] ?? 'center',
          }}
        >
          <Text
            numberOfLines={rest.multiline ? undefined : 1}
            onLayout={
              rest.multiline
                ? (e) => setPlaceholderHeight(e.nativeEvent.layout.height)
                : undefined
            }
            style={{
              color: rest.placeholderTextColor ?? theme.colors.textAlt,
              fontFamily: innerStyle.fontFamily,
              fontSize: innerStyle.fontSize,
              fontWeight: innerStyle.fontWeight,

              letterSpacing: innerStyle.letterSpacing,
              textAlign:
                flowAlign === 'center' ? 'center' : alignText(flowAlign),
            }}
          >
            {rest.placeholder}
          </Text>
        </View>
      ) : null}
    </View>
  )
})

export default TextInput
