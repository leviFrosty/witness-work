import { Button, Divider, Image, Label, Menu, Toggle } from '@expo/ui/swift-ui'
import { disabled as disabledModifier } from '@expo/ui/swift-ui/modifiers'
import { Fragment } from 'react'
import { isSubmenu } from '@/components/ui/menuEntries'
import type {
  ContextMenuAction,
  ContextMenuItem,
} from '@/components/ui/ContextMenu.types'

export default function MenuItems({ groups }: { groups: ContextMenuItem[][] }) {
  const action = (item: ContextMenuAction, key: string) => {
    const modifiers = item.disabled ? [disabledModifier(true)] : undefined
    return item.image && item.checked === undefined ? (
      <Button
        key={key}
        role={item.destructive ? 'destructive' : undefined}
        modifiers={modifiers}
        onPress={() => {
          if (!item.disabled) item.onPress()
        }}
      >
        <Label
          title={item.title}
          icon={
            <Image
              uiImage={item.image.uri}
              uiImageScale={item.image.scale}
              renderingMode='original'
            />
          }
        />
      </Button>
    ) : item.checked === undefined ? (
      <Button
        key={key}
        label={item.title}
        systemImage={item.systemImage}
        role={item.destructive ? 'destructive' : undefined}
        modifiers={modifiers}
        onPress={() => {
          if (!item.disabled) item.onPress()
        }}
      />
    ) : (
      <Toggle
        key={key}
        label={item.title}
        systemImage={item.systemImage}
        isOn={item.checked}
        modifiers={modifiers}
        onIsOnChange={() => {
          if (!item.disabled) item.onPress()
        }}
      />
    )
  }

  return groups.map((group, index) => (
    <Fragment key={index}>
      {index > 0 ? <Divider /> : null}
      {group.map((item) =>
        isSubmenu(item) ? (
          <Menu key={item.id} label={item.title} systemImage={item.systemImage}>
            {item.actions.map((sub) => action(sub, `${item.id}.${sub.id}`))}
          </Menu>
        ) : (
          action(item, item.id)
        )
      )}
    </Fragment>
  ))
}
