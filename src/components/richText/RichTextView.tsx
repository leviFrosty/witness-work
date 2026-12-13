import { ReactNode } from 'react'
import { StyleProp, TextStyle, View } from 'react-native'
import {
  Square as SquareIcon,
  SquareCheck as SquareCheckIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import Text from '@/components/ui/MyText'
import NoteImage from '@/components/richText/NoteImage'
import { RichTextSpans, SpanOptions } from '@/components/richText/RichTextSpans'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type {
  RichTextBlock,
  RichTextDoc,
  RichTextImageAttrs,
  RichTextInline,
  RichTextListItem,
  RichTextTaskItem,
} from '@/types/richText'
import { alignText, isRtlLayout } from '@/lib/direction'
import {
  IMAGE_ROW_GAP,
  computeImageRowLayout,
  groupImageRows,
} from '@/lib/richText/imageLayout'
import { textDirection } from '@/lib/textDirection'

const BLOCK_GAP = 6
const ITEM_GAP = 4
const RELAXED_BLOCK_GAP = 12
const RELAXED_ITEM_GAP = 8
const RELAXED_HEADING_SPACE = 8
const MARKER_WIDTH = 22
const BULLETS = ['•', '◦', '▪']

type Context = {
  theme: ReturnType<typeof useTheme>
  base: StyleProp<TextStyle>
  spans: SpanOptions
  showImages: boolean
  onToggleTask?: (index: number) => void
  onImagePress?: (image: RichTextImageAttrs) => void
  renderImage?: (image: RichTextImageAttrs) => ReactNode
  relaxed: boolean

  taskIndex: { value: number }
}

function headingStyle(level: 1 | 2, ctx: Context, first: boolean): TextStyle {
  return {
    fontFamily: ctx.theme.fonts.bold,
    fontSize: ctx.theme.fontSize(level === 1 ? 'xl' : 'lg'),
    ...(ctx.relaxed && !first && { marginTop: RELAXED_HEADING_SPACE }),
  }
}

const inlineText = (content: RichTextInline[] | undefined) =>
  (content ?? [])
    .map((node) => (node.type === 'text' ? node.text : ''))
    .join('')

const blocksText = (blocks: RichTextBlock[]): string =>
  blocks
    .map((block) =>
      block.type === 'paragraph' || block.type === 'heading'
        ? inlineText(block.content)
        : block.type === 'image'
          ? ''
          : block.content.map((item) => blocksText(item.content)).join('')
    )
    .join('')

const isAgainstLayout = (text: string) => {
  const direction = textDirection(text)
  return !!direction && direction !== (isRtlLayout() ? 'rtl' : 'ltr')
}

function directionStyle(content: RichTextInline[] | undefined): TextStyle {
  const text = inlineText(content)
  const direction = textDirection(text)
  if (!direction) return {}
  return {
    textAlign: alignText(isAgainstLayout(text) ? 'end' : 'start'),
    writingDirection: direction,
  }
}

function renderBlocks(
  blocks: RichTextBlock[],
  ctx: Context,
  depth: number
): ReactNode[] {
  return groupImageRows(blocks).map((group) => {
    if (group.type === 'imageRow') {
      if (!ctx.showImages && !ctx.renderImage) return null
      const layout = computeImageRowLayout(
        group.images.map((image) => image.attrs)
      )
      return (
        <View
          key={group.index}
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            alignSelf: 'center',
            gap: IMAGE_ROW_GAP,
            width:
              layout.widthPercent !== null ? `${layout.widthPercent}%` : '100%',
            ...(layout.maxWidthPx !== null && { maxWidth: layout.maxWidthPx }),
          }}
        >
          {group.images.map((image, itemIndex) => (
            <View
              key={`${group.index}.${itemIndex}`}
              style={{ flex: layout.weights[itemIndex] ?? 1, minWidth: 0 }}
            >
              {ctx.renderImage ? (
                ctx.renderImage(image.attrs)
              ) : (
                <NoteImage
                  image={image.attrs}
                  inRow
                  onPress={
                    ctx.onImagePress
                      ? () => ctx.onImagePress?.(image.attrs)
                      : undefined
                  }
                />
              )}
            </View>
          ))}
        </View>
      )
    }

    const { block, index } = group
    switch (block.type) {
      case 'paragraph':
        return (
          <Text key={index} style={[directionStyle(block.content), ctx.base]}>
            {block.content?.length ? (
              <RichTextSpans content={block.content} options={ctx.spans} />
            ) : (
              ' '
            )}
          </Text>
        )
      case 'heading':
        return (
          <Text
            key={index}
            accessibilityRole='header'
            style={[
              directionStyle(block.content),
              ctx.base,
              headingStyle(block.attrs.level, ctx, index === 0 && depth === 0),
            ]}
          >
            <RichTextSpans content={block.content} options={ctx.spans} />
          </Text>
        )
      case 'bulletList':
      case 'orderedList':
        return (
          <View
            key={index}
            style={{ gap: ctx.relaxed ? RELAXED_ITEM_GAP : ITEM_GAP }}
          >
            {block.content.map((item, itemIndex) => {
              const against = isAgainstLayout(blocksText(item.content))
              return (
                <ListRow
                  key={itemIndex}
                  against={against}
                  marker={
                    <Text
                      style={[
                        ctx.base,

                        { textAlign: alignText(against ? 'start' : 'end') },
                      ]}
                    >
                      {block.type === 'bulletList'
                        ? BULLETS[depth % BULLETS.length]
                        : `${(block.attrs?.start ?? 1) + itemIndex}.`}
                    </Text>
                  }
                >
                  {renderItem(item, ctx, depth)}
                </ListRow>
              )
            })}
          </View>
        )
      case 'taskList':
        return (
          <View key={index} style={{ gap: ITEM_GAP }}>
            {block.content.map((item, itemIndex) => {
              const taskIndex = ++ctx.taskIndex.value
              return (
                <ListRow
                  key={itemIndex}
                  against={isAgainstLayout(blocksText(item.content))}
                  marker={
                    <TaskBox
                      checked={item.attrs.checked}
                      ctx={ctx}
                      onPress={
                        ctx.onToggleTask
                          ? () => ctx.onToggleTask?.(taskIndex)
                          : undefined
                      }
                    />
                  }
                >
                  {renderItem(item, ctx, depth)}
                </ListRow>
              )
            })}
          </View>
        )
      case 'image':
        if (ctx.renderImage)
          return <View key={index}>{ctx.renderImage(block.attrs)}</View>
        return ctx.showImages ? (
          <NoteImage
            key={index}
            image={block.attrs}
            onPress={
              ctx.onImagePress
                ? () => ctx.onImagePress?.(block.attrs)
                : undefined
            }
          />
        ) : null
    }
  })
}

function renderItem(
  item: RichTextListItem | RichTextTaskItem,
  ctx: Context,
  depth: number
): ReactNode {
  const checked = item.type === 'taskItem' && item.attrs.checked
  const itemCtx: Context = checked
    ? {
        ...ctx,
        base: [
          ctx.base,
          {
            color: ctx.theme.colors.textAlt,
            textDecorationLine: 'line-through',
          },
        ],
      }
    : ctx
  return renderBlocks(item.content, itemCtx, depth + 1)
}

function ListRow(props: {
  marker: ReactNode
  against: boolean
  children: ReactNode
}) {
  return (
    <View
      style={{ flexDirection: props.against ? 'row-reverse' : 'row', gap: 6 }}
    >
      <View
        style={{
          width: MARKER_WIDTH,
          alignItems: props.against ? 'flex-start' : 'flex-end',
        }}
      >
        {props.marker}
      </View>
      <View style={{ flex: 1, gap: ITEM_GAP }}>{props.children}</View>
    </View>
  )
}

function TaskBox(props: {
  checked: boolean
  ctx: Context
  onPress?: () => void
}) {
  const { theme } = props.ctx
  const Icon = props.checked ? SquareCheckIcon : SquareIcon
  const icon = (
    <Icon
      size={18}
      color={props.checked ? theme.colors.accent : theme.colors.textAlt}
    />
  )
  if (!props.onPress) {
    return <View style={{ paddingTop: 1 }}>{icon}</View>
  }
  return (
    <Button
      onPress={props.onPress}
      hitSlop={10}
      accessibilityRole='checkbox'
      accessibilityState={{ checked: props.checked }}
      accessibilityLabel={i18n.t('richText_checklistItem')}
      style={{ paddingTop: 1 }}
    >
      {icon}
    </Button>
  )
}

const RichTextView = (props: {
  doc: RichTextDoc
  style?: StyleProp<TextStyle>
  spans: SpanOptions
  showImages?: boolean
  onToggleTask?: (index: number) => void
  onImagePress?: (image: RichTextImageAttrs) => void
  renderImage?: (image: RichTextImageAttrs) => ReactNode
  relaxed?: boolean
}) => {
  const theme = useTheme()
  const ctx: Context = {
    theme,
    base: props.style,
    spans: props.spans,
    showImages: props.showImages ?? true,
    onToggleTask: props.onToggleTask,
    onImagePress: props.onImagePress,
    renderImage: props.renderImage,
    relaxed: props.relaxed ?? false,
    taskIndex: { value: -1 },
  }
  return (
    <View style={{ gap: ctx.relaxed ? RELAXED_BLOCK_GAP : BLOCK_GAP }}>
      {renderBlocks(props.doc.content, ctx, 0)}
    </View>
  )
}

export default RichTextView
