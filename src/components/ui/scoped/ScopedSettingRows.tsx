import { type ReactNode, useState } from 'react'
import { Pressable, View } from 'react-native'
import {
  Check as CheckIcon,
  Layers as LayersIcon,
  UsersRound as UsersRoundIcon,
} from 'lucide-react-native'
import { UndoIcon } from '@/components/ui/DirectionalIcon'
import IconButton from '@/components/ui/IconButton'
import InputRowSelect from '@/components/ui/inputs/InputRowSelect'
import InputRowSwitch from '@/components/ui/inputs/InputRowSwitch'
import XView from '@/components/ui/layout/XView'
import LucideIcon, { type AppIcon } from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import PointerHover, { HoverTint } from '@/components/ui/PointerHover'
import PointerTooltip from '@/components/ui/PointerTooltip'
import Popover from '@/components/ui/Popover'
import type {
  ScopedSettingModel,
  ScopedSubject,
} from '@/components/ui/scoped/ScopedSettingTypes'
import { touchTargetFrame } from '@/components/ui/touchTarget'
import useTheme from '@/contexts/theme'
import i18n from '@/lib/locales'

const MARKER_SIZE = 16

const markerFrame = touchTargetFrame(MARKER_SIZE)

function SourceLayer({
  leading,
  name,
  value,
  muted,
  winning,
  onPress,
}: {
  leading: ReactNode
  name: string
  value: string
  muted?: boolean
  winning?: boolean
  onPress?: () => void
}) {
  const theme = useTheme()
  const [hovered, setHovered] = useState(false)
  const row = (
    <XView
      style={{
        gap: 10,
        minHeight: 40,
        paddingHorizontal: 10,
        borderRadius: theme.numbers.borderRadiusSm,
        backgroundColor: winning ? theme.colors.backgroundLighter : undefined,
      }}
    >
      {leading}
      <Text style={{ flex: 1, fontFamily: theme.fonts.medium }}>{name}</Text>
      <Text style={{ color: muted ? theme.colors.textAlt : theme.colors.text }}>
        {value}
      </Text>
      <View style={{ width: 16 }}>
        {winning && (
          <LucideIcon icon={CheckIcon} size={16} color={theme.colors.accent} />
        )}
      </View>
    </XView>
  )
  return onPress ? (
    <PointerHover onHoverChange={setHovered}>
      <Pressable onPress={onPress} accessibilityRole='button'>
        {row}
        <HoverTint
          visible={hovered}
          borderRadius={theme.numbers.borderRadiusSm}
        />
      </Pressable>
    </PointerHover>
  ) : (
    row
  )
}

export function ScopedSettingSourceButton<T>({
  setting,
  subject,
  onSelectSubject,
  label,
  format,
  allLabel,
}: {
  setting: ScopedSettingModel<T>
  subject: ScopedSubject | null
  onSelectSubject?: (id: string | null) => void
  label: string
  format: (value: T) => string
  allLabel?: string
}) {
  const theme = useTheme()
  const own = !!subject && setting.source === 'subject'
  if (!own && setting.overriddenBy.length === 0) return null
  const resolvedAllLabel = allLabel ?? i18n.t('buddies_allBuddies')
  const allIcon = (
    <LucideIcon icon={UsersRoundIcon} size={18} color={theme.colors.textAlt} />
  )

  return (
    <Popover
      contentWidth={280}
      contentStyle={{ padding: 8, gap: 2 }}
      renderTrigger={({ onPress }) => (
        <PointerTooltip
          label={i18n.t('buddies_settingSource')}
          effect='none'
          style={{ marginStart: 6 }}
        >
          <IconButton
            icon={LayersIcon}
            size={MARKER_SIZE}
            color={own || !subject ? theme.colors.accent : theme.colors.textAlt}
            onPress={onPress}
            accessibilityLabel={i18n.t('buddies_settingSourceLabel', {
              setting: label,
            })}
            style={[markerFrame, { marginEnd: 0, borderRadius: 999 }]}
          />
        </PointerTooltip>
      )}
    >
      {({ closeThen }) => (
        <>
          <Text
            style={{
              color: theme.colors.textAlt,
              fontSize: theme.fontSize('sm'),
              paddingHorizontal: 10,
              paddingVertical: 6,
            }}
          >
            {label}
          </Text>
          {subject ? (
            <>
              <SourceLayer
                leading={subject.renderAvatar(18)}
                name={subject.name}
                value={
                  own
                    ? format(setting.value)
                    : i18n.t('buddies_settingInherits')
                }
                muted={!own}
                winning={own}
              />
              <SourceLayer
                leading={allIcon}
                name={resolvedAllLabel}
                value={format(setting.inherited)}
                winning={!own}
                onPress={
                  onSelectSubject
                    ? () => closeThen(() => onSelectSubject(null))
                    : undefined
                }
              />
            </>
          ) : (
            <>
              <SourceLayer
                leading={allIcon}
                name={resolvedAllLabel}
                value={format(setting.inherited)}
                winning
              />
              <Text
                style={{
                  color: theme.colors.textAlt,
                  fontSize: theme.fontSize('sm'),
                  paddingHorizontal: 10,
                  paddingTop: 8,
                  paddingBottom: 4,
                }}
              >
                {i18n.t('buddies_settingOverriddenBy')}
              </Text>
              {setting.overriddenBy.map(({ subject: other, value }) => (
                <SourceLayer
                  key={other.id}
                  leading={other.renderAvatar(18)}
                  name={other.name}
                  value={format(value)}
                  onPress={
                    onSelectSubject
                      ? () => closeThen(() => onSelectSubject(other.id))
                      : undefined
                  }
                />
              ))}
            </>
          )}
        </>
      )}
    </Popover>
  )
}

function SettingResetButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme()
  const label = i18n.t('buddies_settingResetLabel')
  return (
    <PointerTooltip label={label} effect='none' style={{ marginStart: -10 }}>
      <IconButton
        icon={UndoIcon}
        size={MARKER_SIZE}
        color={theme.colors.textAlt}
        onPress={onPress}
        accessibilityLabel={label}
        style={[markerFrame, { marginHorizontal: 0, borderRadius: 999 }]}
      />
    </PointerTooltip>
  )
}

function SettingMarkers<T>({
  setting,
  subject,
  onSelectSubject,
  label,
  format,
  allLabel,
}: {
  setting: ScopedSettingModel<T>
  subject: ScopedSubject | null
  onSelectSubject?: (id: string | null) => void
  label: string
  format: (value: T) => string
  allLabel?: string
}) {
  return (
    <>
      <ScopedSettingSourceButton
        setting={setting}
        subject={subject}
        onSelectSubject={onSelectSubject}
        label={label}
        format={format}
        allLabel={allLabel}
      />
      {setting.reset && <SettingResetButton onPress={setting.reset} />}
    </>
  )
}

const onOff = (value: boolean) =>
  i18n.t(value ? 'buddies_settingOn' : 'buddies_settingOff')

export function SharedScopedSwitchRow({
  setting,
  subject,
  onSelectSubject,
  label,
  info,
  description,
  leftIcon,
  indented,
  lastInSection,
  allLabel,
  disabled,
  testID,
}: {
  setting: ScopedSettingModel<boolean>
  subject: ScopedSubject | null
  onSelectSubject?: (id: string | null) => void
  label: string
  info?: string
  description?: string
  leftIcon?: AppIcon
  indented?: boolean
  lastInSection?: boolean
  allLabel?: string
  disabled?: boolean
  testID?: string
}) {
  return (
    <InputRowSwitch
      testID={testID}
      label={label}
      info={info}
      description={description}
      leftIcon={leftIcon}
      indented={indented}
      disabled={disabled}
      labelTrailing={
        <SettingMarkers
          setting={setting}
          subject={subject}
          onSelectSubject={onSelectSubject}
          label={label}
          format={onOff}
          allLabel={allLabel}
        />
      }
      value={setting.value}
      onValueChange={setting.set}
      lastInSection={lastInSection}
    />
  )
}

export function SharedScopedSelectRow<T extends string>({
  setting,
  subject,
  onSelectSubject,
  label,
  info,
  choices,
  leftIcon,
  indented,
  lastInSection,
  allLabel,
}: {
  setting: ScopedSettingModel<T>
  subject: ScopedSubject | null
  onSelectSubject?: (id: string | null) => void
  label: string
  info?: string
  choices: { value: T; label: string }[]
  leftIcon?: AppIcon
  indented?: boolean
  lastInSection?: boolean
  allLabel?: string
}) {
  const format = (value: T) =>
    choices.find((choice) => choice.value === value)?.label ?? value
  return (
    <InputRowSelect
      label={label}
      info={info}
      leftIcon={leftIcon}
      labelTrailing={
        <SettingMarkers
          setting={setting}
          subject={subject}
          onSelectSubject={onSelectSubject}
          label={label}
          format={format}
          allLabel={allLabel}
        />
      }
      indented={indented}
      lastInSection={lastInSection}
      selectProps={{
        data: choices,
        value: setting.value,
        onChange: ({ value }) => setting.set(value),
      }}
    />
  )
}
