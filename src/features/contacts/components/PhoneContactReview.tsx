import { useRef, useState } from 'react'
import { Keyboard, View } from 'react-native'
import { getLocales } from 'expo-localization'
import { ChevronDown, X } from 'lucide-react-native'
import ActionButton from '@/components/ui/ActionButton'
import Button from '@/components/ui/Button'
import IconButton from '@/components/ui/IconButton'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import SelectMenu from '@/components/ui/SelectMenu'
import Sheet from '@/components/ui/Sheet'
import Section from '@/components/ui/inputs/Section'
import TextInputRow from '@/components/ui/inputs/TextInputRow'
import useTheme from '@/contexts/theme'
import { addressToString } from '@/lib/addressToString'
import i18n from '@/lib/locales'
import useContacts from '@/stores/contactsStore'
import { usePreferences } from '@/stores/preferences'
import {
  contactMatches,
  initialDraft,
  reviewedFields,
  reviewOptions,
  selectedDetail,
} from '@/features/contacts/lib/phoneContact'
import { toast } from '@/stores/toasts'
import { canImportPhoneContacts } from '@/features/contacts/hooks/usePhoneContactsAvailable'
import {
  PhoneContacts,
  type ContactField,
  type PhoneContact,
} from '../../../../modules/phone-contacts'

const alternativeLabels = {
  phone: 'phoneContacts_otherPhone',
  email: 'phoneContacts_otherEmail',
  address: 'phoneContacts_otherAddress',
} as const

const addressFields = [
  ['line1', 'addressLine1'],
  ['line2', 'addressLine2'],
  ['city', 'city'],
  ['state', 'state'],
  ['zip', 'zip'],
  ['country', 'country'],
] as const

function Alternatives({
  field,
  values,
  value,
  onSelect,
}: {
  field: 'phone' | 'email' | 'address'
  values: string[]
  value: string
  onSelect: (index: number) => void
}) {
  const theme = useTheme()
  if (values.length < 2) return null
  const label = i18n.t(alternativeLabels[field])
  return (
    <SelectMenu
      items={values.map((item, i) => ({
        id: String(i),
        label: item,
        selected: item === value,
      }))}
      onSelect={(id) => onSelect(Number(id))}
      accessibilityLabel={label}
      accessibilityValue={value}
    >
      <View
        style={{
          flexDirection: 'row',
          gap: 6,
          alignItems: 'center',
          minHeight: 48,
          paddingHorizontal: 16,
        }}
      >
        <Text style={{ color: theme.colors.accent, flexShrink: 1 }}>
          {label}
        </Text>
        <LucideIcon icon={ChevronDown} size={16} color={theme.colors.accent} />
      </View>
    </SelectMenu>
  )
}

type Props = {
  selection: PhoneContact
  index: number
  total: number
  close: () => void
  skip: () => void
  save: (
    fields: ReturnType<typeof reviewedFields>,
    another: boolean,
    separate: boolean,
    region: string
  ) => void
}

export default function PhoneContactReview({
  selection,
  index,
  total,
  close,
  skip,
  save,
}: Props) {
  const theme = useTheme()
  const contacts = useContacts((state) => state.contacts)
  const preferredRegion = usePreferences(
    (state) => state.defaultPhoneRegionCode
  )
  const region = preferredRegion || getLocales()[0]?.regionCode || ''
  const options = reviewOptions(selection)
  const [draft, setDraft] = useState(() => initialDraft(options))
  const picking = useRef(false)
  const pickDetail = async (field: ContactField) => {
    if (
      picking.current ||
      !PhoneContacts?.pickField ||
      !canImportPhoneContacts()
    )
      return
    picking.current = true
    Keyboard.dismiss()
    try {
      const [row] = await PhoneContacts.pickField(field)
      if (!row || !canImportPhoneContacts()) return
      const detail = selectedDetail(selection, field, row)
      if (detail) setDraft((previous) => ({ ...previous, ...detail }))
      else toast.error(i18n.t('phoneContacts_samePerson'))
    } catch {
      toast.error(i18n.t('phoneContacts_failed'))
    } finally {
      picking.current = false
    }
  }
  const checkMatch = contactMatches(contacts, region)
  const duplicate = checkMatch(draft)
  const disabled = !draft.name.trim() || duplicate === 'exact'
  const last = index === total - 1
  const submit = (another: boolean) => {
    if (!disabled)
      save(
        reviewedFields(draft, region),
        another,
        duplicate === 'possible',
        region
      )
  }

  return (
    <View style={{ flexShrink: 1 }}>
      <View
        style={{
          paddingHorizontal: 20,
          paddingTop: 16,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <Text
          accessibilityRole='header'
          style={{
            flex: 1,
            fontSize: theme.fontSize('xl'),
            fontFamily: theme.fonts.bold,
          }}
        >
          {i18n.t('phoneContacts_review')}
        </Text>
        {total > 1 && (
          <Text style={{ color: theme.colors.textAlt }}>
            {i18n.t('phoneContacts_progress', { current: index + 1, total })}
          </Text>
        )}
        <IconButton
          frame
          accessibilityLabel={i18n.t('close')}
          onPress={close}
          size={20}
          icon={X}
          color={theme.colors.text}
        />
      </View>
      <Sheet.ScrollView
        contentContainerStyle={{ padding: 16, gap: 16 }}
        style={{ flexShrink: 1 }}
      >
        {!!selection.pickableFields?.length && (
          <View style={{ gap: 8 }}>
            <Text style={{ color: theme.colors.textAlt }}>
              {i18n.t('phoneContacts_pickDetails')}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {selection.pickableFields.map((field) => (
                <Button
                  key={field}
                  testID={`pick-contact-${field}`}
                  onPress={() => void pickDetail(field)}
                  style={{
                    flexGrow: 1,
                    minHeight: 48,
                    paddingHorizontal: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 999,
                    backgroundColor: theme.colors.accentTranslucent,
                  }}
                >
                  <Text style={{ color: theme.colors.accent }}>
                    {i18n.t(field)}
                  </Text>
                </Button>
              ))}
            </View>
          </View>
        )}
        <Section>
          <TextInputRow
            label={i18n.t('name')}
            required
            textInputProps={{
              testID: 'phone-contact-name',
              value: draft.name,
              enterKeyHint: 'done',
              onChangeText: (name) => setDraft({ ...draft, name }),
              autoCapitalize: 'words',
              placeholder: i18n.t('name'),
            }}
          />
          <TextInputRow
            label={i18n.t('phone')}
            textInputProps={{
              value: draft.phone,
              enterKeyHint: 'done',
              onChangeText: (phone) => setDraft({ ...draft, phone }),
              keyboardType: 'phone-pad',
            }}
          />
          <Alternatives
            field='phone'
            values={options.phones}
            value={draft.phone}
            onSelect={(i) => setDraft({ ...draft, phone: options.phones[i] })}
          />
          <TextInputRow
            label={i18n.t('email')}
            controlWidth='full'
            lastInSection
            textInputProps={{
              value: draft.email,
              enterKeyHint: 'done',
              textAlign: 'start',
              onChangeText: (email) => setDraft({ ...draft, email }),
              keyboardType: 'email-address',
              autoCapitalize: 'none',
              autoCorrect: false,
            }}
          />
          <Alternatives
            field='email'
            values={options.emails}
            value={draft.email}
            onSelect={(i) => setDraft({ ...draft, email: options.emails[i] })}
          />
        </Section>
        <Section>
          <Alternatives
            field='address'
            values={options.addresses.map(addressToString)}
            value={addressToString(draft.address)}
            onSelect={(i) =>
              setDraft({ ...draft, address: options.addresses[i] })
            }
          />
          {addressFields.map(([field, label]) => (
            <TextInputRow
              key={field}
              label={i18n.t(label)}
              controlWidth={
                field === 'line1' || field === 'line2' ? 'full' : 'compact'
              }
              lastInSection={field === 'country'}
              textInputProps={{
                value: draft.address[field] ?? '',
                textAlign:
                  field === 'line1' || field === 'line2' ? 'start' : 'end',
                onChangeText: (value) =>
                  setDraft({
                    ...draft,
                    address: { ...draft.address, [field]: value },
                  }),
                autoCapitalize: 'words',
                enterKeyHint: 'done',
              }}
            />
          ))}
        </Section>
      </Sheet.ScrollView>
      <View style={{ padding: 16, gap: 8 }}>
        {duplicate && (
          <Text
            accessibilityRole='alert'
            style={{ color: theme.colors.textAlt, textAlign: 'center' }}
          >
            {i18n.t(
              duplicate === 'exact'
                ? 'phoneContacts_alreadySaved'
                : 'phoneContacts_possible'
            )}
          </Text>
        )}
        {total > 1 ? (
          <Button
            onPress={skip}
            style={{
              minHeight: 48,
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <Text>{i18n.t('skip')}</Text>
          </Button>
        ) : !disabled && !duplicate ? (
          <Button
            onPress={() => submit(true)}
            style={{
              minHeight: 48,
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <Text>{i18n.t('phoneContacts_saveAnother')}</Text>
          </Button>
        ) : null}
        <ActionButton
          testID='phone-contact-save'
          disabled={disabled}
          onPress={() => submit(false)}
        >
          {i18n.t(
            duplicate === 'possible'
              ? 'phoneContacts_saveSeparate'
              : last
                ? 'save'
                : 'phoneContacts_saveNext'
          )}
        </ActionButton>
      </View>
    </View>
  )
}
