import { Fragment } from 'react'
import {
  Column,
  DropdownMenuItem,
  HorizontalDivider,
  Icon,
  Image,
  Spacer,
  Text,
} from '@expo/ui/jetpack-compose'
import {
  selectable,
  selectableGroup,
  size,
} from '@expo/ui/jetpack-compose/modifiers'
import useTheme from '@/contexts/theme'
import androidMenuIcons from '@/components/ui/androidMenuIcons'
import { isSubmenu, MENU_IMAGE_SIZE } from '@/components/ui/menuEntries'
import type {
  ContextMenuAction,
  ContextMenuItem,
  ContextMenuSubmenu,
} from '@/components/ui/ContextMenu.types'
import checkIcon from '@/assets/icons/check.xml'

type MenuItemsProps = {
  groups: ContextMenuItem[][]

  submenu: ContextMenuSubmenu | null
  onSubmenuChange: (submenu: ContextMenuSubmenu | null) => void

  onSelect: (action: ContextMenuAction) => void
}

export default function MenuItems({
  groups,
  submenu,
  onSubmenuChange,
  onSelect,
}: MenuItemsProps) {
  const theme = useTheme()
  const iconFor = (systemImage: ContextMenuItem['systemImage']) =>
    systemImage ? androidMenuIcons[systemImage] : undefined
  const shown = submenu ? submenu.actions : groups.flat()
  const indent = shown.some(
    (entry) => iconFor(entry.systemImage) || ('image' in entry && entry.image)
  )

  const item = (
    key: string,
    title: string,
    onClick: () => void,
    {
      systemImage,
      image,
      destructive,
      checked,
      disabled,
    }: Partial<
      Pick<
        ContextMenuAction,
        'systemImage' | 'image' | 'destructive' | 'checked' | 'disabled'
      >
    > = {}
  ) => {
    const color = destructive ? theme.colors.error : theme.colors.text
    const icon = iconFor(systemImage)
    const iconTint = disabled ? theme.colors.textAlt : color
    return (
      <DropdownMenuItem
        key={key}
        enabled={!disabled}
        elementColors={{
          textColor: color,
          disabledTextColor: theme.colors.textAlt,
          disabledLeadingIconColor: theme.colors.textAlt,
        }}
        modifiers={
          checked === undefined
            ? undefined
            : [selectable(checked, onClick, 'radioButton')]
        }
        onClick={() => {
          if (!disabled) onClick()
        }}
      >
        <DropdownMenuItem.Text>
          <Text>{title}</Text>
        </DropdownMenuItem.Text>
        {image || icon || indent ? (
          <DropdownMenuItem.LeadingIcon>
            {image ? (
              <Image
                source={{ uri: image.uri, scale: image.scale }}
                modifiers={[size(MENU_IMAGE_SIZE, MENU_IMAGE_SIZE)]}
              />
            ) : icon ? (
              <Icon source={icon} size={24} tint={iconTint} />
            ) : (
              <Spacer modifiers={[size(24, 24)]} />
            )}
          </DropdownMenuItem.LeadingIcon>
        ) : null}
        {checked ? (
          <DropdownMenuItem.TrailingIcon>
            <Icon source={checkIcon} size={20} tint={theme.colors.text} />
          </DropdownMenuItem.TrailingIcon>
        ) : null}
      </DropdownMenuItem>
    )
  }

  const action = (entry: ContextMenuAction) =>
    item(entry.id, entry.title, () => onSelect(entry), entry)

  const group = (items: ContextMenuItem[]) => {
    const rendered = items.map((entry) =>
      isSubmenu(entry)
        ? item(entry.id, `${entry.title}  ›`, () => onSubmenuChange(entry), {
            systemImage: entry.systemImage,
          })
        : action(entry)
    )
    const radios = items.some(
      (entry) => !isSubmenu(entry) && entry.checked !== undefined
    )
    return radios ? (
      <Column modifiers={[selectableGroup()]}>{rendered}</Column>
    ) : (
      rendered
    )
  }

  if (submenu) {
    return (
      <>
        {item('back', `‹  ${submenu.title}`, () => onSubmenuChange(null))}
        <HorizontalDivider color={theme.colors.border} />
        {group(submenu.actions)}
      </>
    )
  }

  return groups.map((entries, index) => (
    <Fragment key={index}>
      {index > 0 ? <HorizontalDivider color={theme.colors.border} /> : null}
      {group(entries)}
    </Fragment>
  ))
}
