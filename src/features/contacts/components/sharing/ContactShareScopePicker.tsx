import { View } from 'react-native'
import {
  CalendarClock as CalendarClockIcon,
  UsersRound as UsersRoundIcon,
} from 'lucide-react-native'
import Button from '@/components/ui/Button'
import { inputLayout, RowSeparator } from '@/components/ui/inputs/InputLayout'
import Section from '@/components/ui/inputs/Section'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'
import type { ContactShareScope } from '@/types/contact'
import SharedPickMark from '@/features/contacts/components/sharing/SharedPickMark'
import SharedSectionTitle from '@/features/contacts/components/sharing/SharedSectionTitle'

function ScopeOptionRow({
  icon,
  label,
  sublabel,
  picked,
  last,
  testID,
  onPress,
}: {
  icon: AppIcon
  label: string
  sublabel: string
  picked: boolean
  last?: boolean
  testID: string
  onPress: () => void
}) {
  const theme = useTheme()
  return (
    <View>
      <Button
        noTransform
        testID={testID}
        onPress={onPress}
        accessibilityRole='radio'
        aria-checked={picked}
        accessibilityState={{ checked: picked }}
        accessibilityLabel={`${label}, ${sublabel}`}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: inputLayout.labelGap,
          minHeight: inputLayout.rowMinHeight,
          paddingVertical: 11,
          paddingHorizontal: inputLayout.horizontalPadding,
        }}
      >
        <LucideIcon
          icon={icon}
          size={inputLayout.iconSize}
          color={picked ? theme.colors.text : theme.colors.textAlt}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontFamily: theme.fonts.semiBold }}>{label}</Text>
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: theme.fontSize('sm'),
            }}
          >
            {sublabel}
          </Text>
        </View>
        <SharedPickMark picked={picked} single />
      </Button>
      {!last ? <RowSeparator /> : null}
    </View>
  )
}

export default function ContactShareScopePicker({
  scope,
  onChange,
  followUpSubtitle,
  followUpLabel = i18n.t('sharedContacts.scopeNextFollowUp'),
}: {
  scope: ContactShareScope
  onChange: (next: ContactShareScope) => void
  followUpSubtitle?: string
  followUpLabel?: string
}) {
  return (
    <View style={{ gap: 8 }}>
      <SharedSectionTitle>
        {i18n.t('sharedContacts.whatToShareTitle')}
      </SharedSectionTitle>
      <Section>
        <ScopeOptionRow
          testID='share-scope-followup'
          icon={CalendarClockIcon}
          label={followUpLabel}
          sublabel={
            followUpSubtitle || i18n.t('sharedContacts.scopeNextFollowUpSub')
          }
          picked={scope === 'followUp'}
          onPress={() => onChange('followUp')}
        />
        <ScopeOptionRow
          testID='share-scope-contact'
          icon={UsersRoundIcon}
          label={i18n.t('sharedContacts.scopeWholeContact')}
          sublabel={i18n.t('sharedContacts.scopeWholeContactSub')}
          picked={scope === 'contact'}
          last
          onPress={() => onChange('contact')}
        />
      </Section>
    </View>
  )
}
