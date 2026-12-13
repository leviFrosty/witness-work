import { View } from 'react-native'
import { ChevronDown as ChevronDownIcon } from 'lucide-react-native'
import Button from '@/components/ui/Button'
import { UndoIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import XView from '@/components/ui/layout/XView'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerTooltip from '@/components/ui/PointerTooltip'
import PullDownMenu from '@/components/ui/PullDownMenu'
import { MIN_TOUCH_TARGET } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

export type ScopedBarItem = {
  id: string
  name: string
  ownCount: number
}

export default function ScopedBar({
  items,
  selectedId,
  onSelect,
  onResetAll,
  allLabel,
  chooseLabel,
  paddingHorizontal = 15,
}: {
  items: ScopedBarItem[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  onResetAll?: () => void
  allLabel?: string
  chooseLabel?: string
  paddingHorizontal?: number
}) {
  const theme = useTheme()
  if (items.length === 0) return null

  const selected = items.find((item) => item.id === selectedId) ?? null
  const own = selected ? selected.ownCount : 0
  const withOwn = items.filter((item) => item.ownCount > 0)
  const resolvedAllLabel = allLabel ?? i18n.t('buddies_allBuddies')
  const resolvedChooseLabel = chooseLabel ?? i18n.t('buddies_chooseBuddy')

  const crumb = {
    fontSize: theme.fontSize('lg'),
    fontFamily: theme.fonts.semiBold,
  }
  const note = {
    flex: 1,
    color: theme.colors.textAlt,
    fontSize: theme.fontSize('sm'),
  }

  return (
    <View style={{ gap: 6, paddingHorizontal }}>
      <XView style={{ gap: 8, flexWrap: 'wrap' }}>
        {selected ? (
          <Button
            noTransform
            onPress={() => onSelect(null)}
            accessibilityRole='link'
            style={{
              minHeight: MIN_TOUCH_TARGET,
              justifyContent: 'center',
              marginVertical: -8,
            }}
          >
            <Text style={{ ...crumb, color: theme.colors.textAlt }}>
              {resolvedAllLabel}
            </Text>
          </Button>
        ) : (
          <Text style={crumb} accessibilityRole='header'>
            {resolvedAllLabel}
          </Text>
        )}
        <Text style={{ ...crumb, color: theme.colors.textAlt }}>/</Text>
        <PullDownMenu
          accessibilityLabel={resolvedChooseLabel}
          accessibilityValue={selected ? selected.name : undefined}
          pointerEffect='tint'
          hoverRadius={theme.numbers.borderRadiusSm}
          style={{
            minHeight: MIN_TOUCH_TARGET,
            justifyContent: 'center',
            marginVertical: -8,
          }}
          actions={[
            items.map((other) => ({
              id: other.id,
              title: other.ownCount
                ? i18n.t('buddies_scopeChipLabel', {
                    name: other.name,
                    count: other.ownCount,
                  })
                : other.name,
              checked: other.id === selected?.id,
              onPress: () => onSelect(other.id),
            })),
          ]}
        >
          <XView style={{ gap: 4 }}>
            <Text
              style={{
                ...crumb,
                color: selected ? theme.colors.text : theme.colors.textAlt,
              }}
            >
              {selected ? selected.name : resolvedChooseLabel}
            </Text>
            <LucideIcon
              icon={ChevronDownIcon}
              size={theme.fontSize('md')}
              color={theme.colors.textAlt}
            />
          </XView>
        </PullDownMenu>
      </XView>
      <XView style={{ gap: 12, minHeight: 22 }}>
        <Text style={note}>
          {selected
            ? own > 0
              ? i18n.t('buddies_scopeBuddyOwn', {
                  count: own,
                  name: selected.name,
                })
              : i18n.t('buddies_scopeBuddyFollows', {
                  name: selected.name,
                })
            : withOwn.length > 0
              ? i18n.t('buddies_scopeAllSomeOwn', { count: withOwn.length })
              : i18n.t('buddies_scopeAllEveryone')}
        </Text>
        {selected && own > 0 && onResetAll && (
          <PointerTooltip
            label={i18n.t('buddies_settingsResetAllLabel', {
              name: selected.name,
            })}
            effect='none'
          >
            <IconButton
              icon={UndoIcon}
              size={16}
              color={theme.colors.textAlt}
              onPress={onResetAll}
              frame
              accessibilityLabel={i18n.t('buddies_settingsResetAllLabel', {
                name: selected.name,
              })}
            />
          </PointerTooltip>
        )}
      </XView>
    </View>
  )
}
