import { useEffect, useRef } from 'react'
import type { PickerItem } from '@quidone/react-native-wheel-picker'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import { inputFontSize } from '@/lib/inputFontSize'
import useResolvedScheme from '@/components/ui/web/useResolvedScheme'

const VISIBLE_ITEM_COUNT = 5

type Props<T extends string | number> = {
  data: ReadonlyArray<PickerItem<T>>
  value: T
  onValueChange: (value: T) => void

  accessibilityLabel: string
  testID?: string
}

const WheelPicker = <T extends string | number>({
  data,
  value,
  onValueChange,
  accessibilityLabel,
  testID,
}: Props<T>) => {
  const theme = useTheme()
  const scheme = useResolvedScheme()
  const ref = useRef<HTMLSelectElement>(null)
  const selectedIndex = data.findIndex((item) => item.value === value)

  useEffect(() => {
    const select = ref.current
    if (!select || selectedIndex < 0 || data.length === 0) return
    if (select.scrollHeight <= select.clientHeight) return
    const rowHeight = select.scrollHeight / data.length
    const rowTop = selectedIndex * rowHeight
    const rowBottom = rowTop + rowHeight
    const visible =
      rowTop >= select.scrollTop + 1 &&
      rowBottom <= select.scrollTop + select.clientHeight - 1
    if (visible && document.activeElement === select) return
    const target = rowTop - (select.clientHeight - rowHeight) / 2
    select.scrollTop = Math.max(
      0,
      Math.min(select.scrollHeight - select.clientHeight, target)
    )
  }, [selectedIndex, data.length])

  return (
    <select
      ref={ref}
      size={VISIBLE_ITEM_COUNT}
      aria-label={accessibilityLabel}
      data-testid={testID}
      value={String(value)}
      onChange={(event) => {
        const chosen = data.find(
          (item) => String(item.value) === event.target.value
        )
        if (chosen) onValueChange(chosen.value)
      }}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        minHeight: MIN_TOUCH_TARGET,
        padding: '0 8px',
        border: `1px solid ${theme.colors.border}`,
        borderRadius: theme.numbers.borderRadiusMd,
        backgroundColor: theme.colors.card,
        color: theme.colors.text,
        colorScheme: scheme,
        font: `${inputFontSize(theme.fontSize('xl'))}px ${theme.fonts.regular}, system-ui, sans-serif`,
        textAlign: 'center',
      }}
    >
      {data.map((item) => (
        <option
          key={item.value}
          value={String(item.value)}
          data-testid={testID && `${testID}-${item.value}`}
        >
          {item.label ?? item.value}
        </option>
      ))}
    </select>
  )
}

export default WheelPicker
