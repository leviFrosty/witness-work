import { Platform, View } from 'react-native'
import { Search as SearchIcon, X as XIcon } from 'lucide-react-native'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import SearchInput from '@/components/ui/SearchInput'
import LucideIcon from '@/components/ui/LucideIcon'
import IconButton from '@/components/ui/IconButton'
import { webFocus } from '@/components/ui/webFocus'

type Props = {
  query: string
  onChangeQuery: (query: string) => void
  placeholder: string
  onSubmit?: () => void
  testID?: string
}

export default function SearchField({
  query,
  onChangeQuery,
  placeholder,
  onSubmit,
  testID,
}: Props) {
  const theme = useTheme()

  return (
    <View
      {...webFocus('field')}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 12,
        minHeight: 44,
        borderRadius: theme.numbers.borderRadiusMd,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.backgroundLighter,
      }}
    >
      <LucideIcon
        icon={SearchIcon}
        size={theme.fontSize('xs')}
        style={{ color: theme.colors.textAlt }}
      />
      <SearchInput
        testID={testID}
        value={query}
        onChangeText={onChangeQuery}
        onSubmitEditing={onSubmit}
        placeholder={placeholder}
        returnKeyType='search'
        autoCorrect={false}
        autoCapitalize='none'
        style={{ minHeight: 44 }}
      />
      {Platform.OS !== 'ios' && query ? (
        <IconButton
          icon={XIcon}
          accessibilityLabel={i18n.t('clear')}
          onPress={() => onChangeQuery('')}
          color={theme.colors.textAlt}
          style={{
            width: 48,
            height: 48,
            marginEnd: -12,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        />
      ) : null}
    </View>
  )
}
