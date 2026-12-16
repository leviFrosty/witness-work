import { View } from 'react-native'
import i18n from '@/lib/locales'
import { usePreferences } from '@/stores/preferences'
import Select, { SelectData } from '@/components/ui/Select'
import usePublisher from '@/hooks/usePublisher'
import { useShallow } from 'zustand/react/shallow'

const AnnualGoalSelector = () => {
  const { hasAnnualGoal: hasAnnualGoalByDefault } = usePublisher('standing')
  const { set, userSpecifiedHasAnnualGoal } = usePreferences(
    useShallow((s) => ({
      set: s.set,
      userSpecifiedHasAnnualGoal: s.userSpecifiedHasAnnualGoal,
    }))
  )

  const items: SelectData<boolean | 'default'> = [
    {
      label: i18n.t('defaultWithValue', {
        value: i18n.t(hasAnnualGoalByDefault ? 'yes' : 'no'),
      }),
      value: 'default',
    },
    {
      label: i18n.t('yes'),
      value: true,
    },
    {
      label: i18n.t('no'),
      value: false,
    },
  ]

  return (
    <View>
      <Select
        variant='plain'
        data={items}
        onChange={({ value }) => set({ userSpecifiedHasAnnualGoal: value })}
        value={userSpecifiedHasAnnualGoal}
      />
    </View>
  )
}
export default AnnualGoalSelector
