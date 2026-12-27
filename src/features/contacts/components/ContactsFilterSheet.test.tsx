import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomFieldDefinition } from '@/types/customField'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { hairlineWidth: 1 },
  TextInput: 'TextInput',
  View: 'View',
}))

vi.mock('lucide-react-native', () => ({
  X: () => null,
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      background: '#000',
      border: '#222',
      text: '#fff',
      textAlt: '#aaa',
      textInverse: '#000',
      accent: '#0af',
      error: '#f00',
    },
    fonts: {
      regular: 'Inter',
      semiBold: 'Inter-SemiBold',
    },
    numbers: {
      borderRadiusMd: 12,
    },
    fontSize: () => 14,
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/tracking', () => ({
  tracking: (v: number) => v,
}))

vi.mock('@/hooks/useFormValidation', () => ({
  default: (invalids: Record<string, boolean>) => ({
    invalid: (key: string) => Boolean(invalids[key]),
    validate: () => !Object.values(invalids).some(Boolean),
  }),
}))

vi.mock('@/components/ui/Sheet', () => {
  const Sheet = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Sheet', null, children)
  Sheet.ScrollView = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('SheetScrollView', null, children)
  return { default: Sheet }
})

vi.mock('@/components/ui/Button', () => ({
  default: ({
    children,
    onPress,
    submitShortcut,
  }: {
    children?: React.ReactNode
    onPress?: () => void
    submitShortcut?: boolean
  }) =>
    React.createElement('MockButton', { onPress, submitShortcut }, children),
}))

vi.mock('@/components/ui/IconButton', () => ({
  default: () => null,
}))

vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('MockText', null, children),
}))

vi.mock('@/components/ui/ChoiceChips', () => ({
  default: ({
    value,
    onChange,
    options,
  }: {
    value: string | null | undefined
    onChange: (key: string) => void
    options: ReadonlyArray<{ key: string; label: string }>
  }) =>
    React.createElement('MockChoiceChips', {
      value,
      onChange,
      options,
    }),
}))

vi.mock('@/components/ui/TextInput', () => ({
  default: React.forwardRef(function MockTextInput(
    props: { value?: string; onChangeText?: (text: string) => void },
    _ref: React.Ref<unknown>
  ) {
    return React.createElement('MockTextInput', props)
  }),
}))

import ContactsFilterSheet, {
  nextValueForFieldChange,
} from '@/features/contacts/components/ContactsFilterSheet'
import type { ActiveFilter } from '@/lib/contactsFilters'

const customFieldDefs: CustomFieldDefinition[] = [
  {
    id: 'cf1',
    label: 'Language',
    type: 'text',
    order: 0,
    createdAt: 1,
    updatedAt: 1,
  },
]

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

const getFieldChips = (tree: ReactTestRenderer) =>
  tree.root.findAllByType('MockChoiceChips' as never)[0]

const getSecondaryChips = (tree: ReactTestRenderer) =>
  tree.root.findAllByType('MockChoiceChips' as never)[1]

const getValueInput = (tree: ReactTestRenderer) =>
  tree.root.findAllByType('MockTextInput' as never)[0]

const getApplyButton = (tree: ReactTestRenderer) =>
  tree.root.findByProps({ submitShortcut: true })

describe('nextValueForFieldChange', () => {
  it('clears value when leaving or entering choice or boolean fields', () => {
    expect(nextValueForFieldChange('pinStaleness', 'name', 'week')).toBe('')
    expect(
      nextValueForFieldChange('pinStaleness', 'customField:cf1', 'never')
    ).toBe('')
    expect(nextValueForFieldChange('name', 'pinStaleness', 'week')).toBe('')
    expect(nextValueForFieldChange('followUp', 'name', 'hasFollowUp')).toBe('')
    expect(nextValueForFieldChange('name', 'followUp', 'hasFollowUp')).toBe('')
    expect(nextValueForFieldChange('name', 'isFavorite', 'Alice')).toBe('')
    expect(nextValueForFieldChange('name', null, 'Alice')).toBe('')
  })

  it('preserves value when switching between text fields or re-selecting the same field', () => {
    expect(nextValueForFieldChange('name', 'city', 'week')).toBe('week')
    expect(nextValueForFieldChange('name', 'customField:cf1', 'Alice')).toBe(
      'Alice'
    )
    expect(
      nextValueForFieldChange('pinStaleness', 'pinStaleness', 'week')
    ).toBe('week')
  })
})

describe('ContactsFilterSheet', () => {
  const mount = (initial?: ActiveFilter) => {
    const onSave = vi.fn()
    const onOpenChange = vi.fn()
    act(() => {
      renderer = create(
        <ContactsFilterSheet
          open
          onOpenChange={onOpenChange}
          initial={initial}
          customFieldDefs={customFieldDefs}
          onSave={onSave}
        />
      )
    })
    return { onSave, onOpenChange, tree: renderer! }
  }

  it('clears pinStaleness value when switching to a text field', () => {
    const { onSave, tree } = mount()

    act(() => {
      getFieldChips(tree).props.onChange('pinStaleness')
    })
    act(() => {
      getSecondaryChips(tree).props.onChange('week')
    })
    expect(getSecondaryChips(tree).props.value).toBe('week')

    act(() => {
      getFieldChips(tree).props.onChange('name')
    })

    expect(getValueInput(tree).props.value).toBe('')
    act(() => {
      getApplyButton(tree).props.onPress()
    })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('clears pinStaleness value when switching to a custom field', () => {
    const { onSave, tree } = mount({ kind: 'pinStaleness', value: 'never' })

    expect(getSecondaryChips(tree).props.value).toBe('never')

    act(() => {
      getFieldChips(tree).props.onChange('customField:cf1')
    })

    expect(getValueInput(tree).props.value).toBe('')
    act(() => {
      getApplyButton(tree).props.onPress()
    })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('does not pre-select a pinStaleness chip when switching from a text field whose text matches an enum value', () => {
    const { onSave, tree } = mount()

    act(() => {
      getFieldChips(tree).props.onChange('name')
    })
    act(() => {
      getValueInput(tree).props.onChangeText('week')
    })
    act(() => {
      getFieldChips(tree).props.onChange('pinStaleness')
    })

    expect(getSecondaryChips(tree).props.value).toBeNull()
    act(() => {
      getApplyButton(tree).props.onPress()
    })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('preserves text input when switching between text fields even if the value matches a staleness keyword', () => {
    const { onSave, tree } = mount()

    act(() => {
      getFieldChips(tree).props.onChange('name')
    })
    act(() => {
      getValueInput(tree).props.onChangeText('week')
    })
    act(() => {
      getFieldChips(tree).props.onChange('city')
    })

    expect(getValueInput(tree).props.value).toBe('week')
    act(() => {
      getApplyButton(tree).props.onPress()
    })
    expect(onSave).toHaveBeenCalledWith(
      { kind: 'city', op: 'equals', value: 'week' },
      null
    )
  })
})
