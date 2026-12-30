import { Fragment } from 'react'
import { Platform, ScrollView, View } from 'react-native'
import {
  Bold as BoldIcon,
  Heading1 as Heading1Icon,
  Heading2 as Heading2Icon,
  Italic as ItalicIcon,
  KeyboardOff as KeyboardOffIcon,
  Link as LinkIcon,
  Plus as PlusIcon,
  Strikethrough as StrikethroughIcon,
  Underline as UnderlineIcon,
} from 'lucide-react-native'
import {
  BulletListIcon as ListIcon,
  ChecklistIcon as ListChecksIcon,
  IndentIcon,
  NumberedListIcon as ListOrderedIcon,
  OutdentIcon,
  RedoIcon,
  UndoIcon,
} from '@/components/ui/DirectionalIcon'
import Button from '@/components/ui/Button'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import PointerTooltip from '@/components/ui/PointerTooltip'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import { webFocusVisual } from '@/components/ui/webFocus'
import {
  NOTE_MAX_WIDTH,
  type EditorCommand,
  type EditorFormatState,
} from '@/components/richText/editor/editorProtocol'
import useTheme from '@/contexts/theme'
import { canCapturePhotos } from '@/lib/files/pickWebImages'
import i18n from '@/lib/locales'

export const TOOLBAR_HEIGHT = Platform.select({ android: 52, default: 48 })

const BUTTON_SIZE = MIN_TOUCH_TARGET
const ADD_FACE = 34
const ICON_SIZE = 20

type Tool = {
  key: string
  icon: AppIcon
  label: string
  active?: boolean
  disabled?: boolean
  onPress: () => void
}

function ToolButton(props: { tool: Tool; tooltip: 'top' | 'bottom' }) {
  const theme = useTheme()
  const { tool } = props
  return (
    <PointerTooltip label={tool.label} placement={props.tooltip}>
      <Button
        noTransform
        onPress={tool.onPress}
        disabled={tool.disabled}
        accessibilityRole='button'
        accessibilityLabel={tool.label}
        accessibilityState={{
          selected: tool.active,
          disabled: tool.disabled,
        }}
        testID={`note-editor-${tool.key}`}
        style={{
          width: BUTTON_SIZE,
          height: BUTTON_SIZE,
          borderRadius: theme.numbers.borderRadiusMd,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tool.active
            ? theme.colors.accentTranslucent
            : 'transparent',
          opacity: tool.disabled ? 0.35 : 1,
        }}
      >
        <LucideIcon
          icon={tool.icon}
          size={ICON_SIZE}
          color={tool.active ? theme.colors.accent : theme.colors.text}
        />
      </Button>
    </PointerTooltip>
  )
}

export function RichTextHistoryButtons(props: {
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  tooltip: 'top' | 'bottom'
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <ToolButton
        tooltip={props.tooltip}
        tool={{
          key: 'undo',
          icon: UndoIcon,
          label: i18n.t('richText_undo'),
          disabled: !props.canUndo,
          onPress: props.onUndo,
        }}
      />
      <ToolButton
        tooltip={props.tooltip}
        tool={{
          key: 'redo',
          icon: RedoIcon,
          label: i18n.t('richText_redo'),
          disabled: !props.canRedo,
          onPress: props.onRedo,
        }}
      />
    </View>
  )
}

function GroupDivider(props: { compact?: boolean }) {
  const theme = useTheme()
  return (
    <View
      style={{
        width: 1,
        height: 20,
        marginHorizontal: props.compact ? 2 : 4,
        alignSelf: 'center',
        backgroundColor: theme.colors.border,
      }}
    />
  )
}

const RichTextToolbar = (props: {
  format: EditorFormatState
  run: (command: EditorCommand) => void
  onLink: () => void
  onAddPhoto?: (source: 'camera' | 'library') => void
  onDismissKeyboard: () => void
  keyboardVisible: boolean
  embedded?: boolean
  showHistory?: boolean
}) => {
  const theme = useTheme()
  const { format, run, onAddPhoto } = props
  const inList = format.list !== null
  const tooltip = props.embedded ? 'bottom' : 'top'
  const showHistory = props.showHistory ?? !!props.embedded

  const listTools: Tool[] = [
    {
      key: 'bulletList',
      icon: ListIcon,
      label: i18n.t('richText_bulletList'),
      active: format.list === 'bulletList',
      onPress: () => run({ type: 'toggleList', list: 'bulletList' }),
    },
    {
      key: 'orderedList',
      icon: ListOrderedIcon,
      label: i18n.t('richText_numberedList'),
      active: format.list === 'orderedList',
      onPress: () => run({ type: 'toggleList', list: 'orderedList' }),
    },
    {
      key: 'taskList',
      icon: ListChecksIcon,
      label: i18n.t('richText_checklist'),
      active: format.list === 'taskList',
      onPress: () => run({ type: 'toggleList', list: 'taskList' }),
    },
    ...(inList
      ? [
          {
            key: 'outdent',
            icon: OutdentIcon,
            label: i18n.t('richText_outdent'),
            disabled: !format.canOutdent,
            onPress: () => run({ type: 'outdent' }),
          },
          {
            key: 'indent',
            icon: IndentIcon,
            label: i18n.t('richText_indent'),
            disabled: !format.canIndent,
            onPress: () => run({ type: 'indent' }),
          },
        ]
      : []),
  ]

  const groups: Tool[][] = [
    [
      {
        key: 'bold',
        icon: BoldIcon,
        label: i18n.t('richText_bold'),
        active: format.bold,
        onPress: () => run({ type: 'toggleMark', mark: 'bold' }),
      },
      {
        key: 'italic',
        icon: ItalicIcon,
        label: i18n.t('richText_italic'),
        active: format.italic,
        onPress: () => run({ type: 'toggleMark', mark: 'italic' }),
      },
      {
        key: 'underline',
        icon: UnderlineIcon,
        label: i18n.t('richText_underline'),
        active: format.underline,
        onPress: () => run({ type: 'toggleMark', mark: 'underline' }),
      },
      {
        key: 'strike',
        icon: StrikethroughIcon,
        label: i18n.t('richText_strikethrough'),
        active: format.strike,
        onPress: () => run({ type: 'toggleMark', mark: 'strike' }),
      },
    ],
    [
      {
        key: 'heading1',
        icon: Heading1Icon,
        label: i18n.t('richText_heading'),
        active: format.block === 'heading1',
        onPress: () => run({ type: 'setBlock', block: 'heading1' }),
      },
      {
        key: 'heading2',
        icon: Heading2Icon,
        label: i18n.t('richText_subheading'),
        active: format.block === 'heading2',
        onPress: () => run({ type: 'setBlock', block: 'heading2' }),
      },
    ],
    listTools,
    [
      {
        key: 'link',
        icon: LinkIcon,
        label: i18n.t('richText_link'),
        active: !!format.link,
        onPress: props.onLink,
      },
    ],
  ]

  const addButton = onAddPhoto && (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: props.embedded ? 3 : 5,
        borderEndWidth: 1,
        borderEndColor: theme.colors.border,
      }}
    >
      <PointerTooltip
        label={i18n.t('richText_addPhoto')}
        placement={tooltip}
        effect='none'
      >
        <PullDownMenu
          accessibilityLabel={i18n.t('richText_addPhoto')}
          testID='note-editor-photo'
          pointerEffect='highlight'
          hoverRadius={999}
          focusMode='proxy'
          actions={[
            !(Platform.OS === 'web' && !canCapturePhotos()) && {
              id: 'camera',
              title: i18n.t('richText_takePhoto'),
              systemImage: 'camera',
              onPress: () => onAddPhoto('camera'),
            },
            {
              id: 'library',
              title: i18n.t('richText_choosePhoto'),
              systemImage: 'photo.on.rectangle',
              onPress: () => onAddPhoto('library'),
            },
          ]}
        >
          <View
            style={{
              width: BUTTON_SIZE,
              height: BUTTON_SIZE,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <View
              {...webFocusVisual}
              style={{
                width: ADD_FACE,
                height: ADD_FACE,
                borderRadius: ADD_FACE / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: props.embedded
                  ? theme.colors.card
                  : theme.colors.backgroundLighter,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <LucideIcon icon={PlusIcon} size={19} color={theme.colors.text} />
            </View>
          </View>
        </PullDownMenu>
      </PointerTooltip>
    </View>
  )

  const tools = groups.map((group, index) => {
    const key = group[0]?.key ?? index
    return (
      <Fragment key={key}>
        {index > 0 && <GroupDivider compact={props.embedded} />}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: props.embedded ? 0 : 2,
          }}
        >
          {group.map((tool) => (
            <ToolButton key={tool.key} tool={tool} tooltip={tooltip} />
          ))}
        </View>
      </Fragment>
    )
  })

  const hasTrailing = showHistory || props.keyboardVisible

  return (
    <View
      style={{
        ...(props.embedded
          ? { minHeight: TOOLBAR_HEIGHT }
          : { height: TOOLBAR_HEIGHT }),
        backgroundColor: props.embedded ? 'transparent' : theme.colors.card,
        ...(props.embedded
          ? { borderBottomWidth: 1, borderBottomColor: theme.colors.border }
          : { borderTopWidth: 1, borderTopColor: theme.colors.border }),
        alignItems: 'center',
      }}
      accessibilityRole='toolbar'
      accessibilityLabel={i18n.t('richText_formatting')}
    >
      <View
        style={{
          flex: 1,
          width: '100%',
          maxWidth: props.embedded ? undefined : NOTE_MAX_WIDTH,
          flexDirection: 'row',
          alignItems: 'center',
        }}
      >
        {addButton}
        {props.embedded ? (
          <View
            style={{
              flex: 1,
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              paddingHorizontal: 3,
              paddingVertical: 2,
            }}
          >
            {tools}
          </View>
        ) : (
          <ScrollView
            horizontal
            keyboardShouldPersistTaps='always'
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{
              alignItems: 'center',
              paddingHorizontal: 6,
              gap: 2,
            }}
            style={{ flex: 1 }}
          >
            {tools}
          </ScrollView>
        )}
        {hasTrailing && (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: props.embedded ? 2 : 4,
              borderStartWidth: 1,
              borderStartColor: theme.colors.border,
            }}
          >
            {showHistory && (
              <RichTextHistoryButtons
                canUndo={format.canUndo}
                canRedo={format.canRedo}
                onUndo={() => run({ type: 'undo' })}
                onRedo={() => run({ type: 'redo' })}
                tooltip={tooltip}
              />
            )}
            {props.keyboardVisible && (
              <ToolButton
                tooltip={tooltip}
                tool={{
                  key: 'dismiss',
                  icon: KeyboardOffIcon,
                  label: i18n.t('richText_hideKeyboard'),
                  onPress: props.onDismissKeyboard,
                }}
              />
            )}
          </View>
        )}
      </View>
    </View>
  )
}

export default RichTextToolbar
