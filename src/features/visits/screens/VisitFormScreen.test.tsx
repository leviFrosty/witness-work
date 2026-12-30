import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Contact } from '@/types/contact'
import type { Visit } from '@/types/visit'

const mocks = vi.hoisted(() => ({
  contacts: [] as Contact[],
  conversations: [] as Visit[],
  addConversation: vi.fn(),
  updateConversation: vi.fn(),
  deleteConversation: vi.fn(),
  analyticsCapture: vi.fn(),
  toastSuccess: vi.fn(),
  allowLeave: vi.fn(),
  openContact: vi.fn(),
  dataProtectionMode: false,
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}))

vi.mock('react-native-keyboard-aware-scroll-view', () => ({
  KeyboardAwareScrollView: React.forwardRef(function MockScrollView(
    { children }: { children?: React.ReactNode },
    _ref
  ) {
    return React.createElement('ScrollView', null, children)
  }),
}))

vi.mock('expo-crypto', () => ({
  randomUUID: () => 'generated-visit-id',
}))

vi.mock('lucide-react-native', () => ({
  CalendarPlus: 'CalendarPlusIcon',
  Caravan: 'CaravanIcon',
  MessagesSquare: 'MessagesSquareIcon',
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#00f',
      accentTranslucent: '#00f2',
      background: '#000',
      backgroundLighter: '#222',
      card: '#111',
      error: '#f00',
      text: '#fff',
      textAlt: '#aaa',
      textInverse: '#000',
    },
    fonts: { bold: 'Bold', semiBold: 'SemiBold' },
    fontSize: () => 14,
  }),
}))

vi.mock('@/stores/sharedContactsStore', () => ({
  default: { getState: () => ({ followUpChildSpaces: {} }) },
}))

vi.mock('@/contexts/sharedContacts', () => ({
  useSharedContacts: () => ({
    myInboxId: null,
    myName: '',
    joinRecentVisit: vi.fn(async () => true),
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/analytics', () => ({
  analytics: { capture: mocks.analyticsCapture },
}))

vi.mock('@/lib/userAction', () => ({
  noteUserAction: vi.fn(),
}))

vi.mock('@/lib/actionRewards', () => ({
  measureReward: () => () => undefined,
}))

vi.mock('@/lib/confirmDestructive', () => ({
  default: vi.fn(),
}))

vi.mock('@/lib/platformCapabilities', () => ({
  hasCapability: () => true,
}))

vi.mock('@/lib/reloadRestore', () => ({
  useReloadState: <T,>(_key: string, initial: T | (() => T)) =>
    React.useState(initial),
}))

vi.mock('@/stores/contactsStore', () => ({
  default: (selector: (s: { contacts: Contact[] }) => unknown) =>
    selector({ contacts: mocks.contacts }),
}))

vi.mock('@/stores/conversationStore', () => ({
  default: () => ({
    conversations: mocks.conversations,
    addConversation: mocks.addConversation,
    updateConversation: mocks.updateConversation,
    deleteConversation: mocks.deleteConversation,
  }),
}))

vi.mock('@/stores/preferences', () => ({
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET: { amount: 15, unit: 'minutes' },
  DEFAULT_RETURN_VISIT_TIME_OFFSET: { amount: 1, unit: 'weeks' },
  usePreferences: () => ({
    returnVisitTimeOffset: { amount: 1, unit: 'weeks' },
    returnVisitNotificationOffset: { amount: 15, unit: 'minutes' },
    returnVisitAlwaysNotify: false,
    autoRescheduleMissedFollowUps: false,
    autoRescheduleOffset: undefined,
    dataProtectionMode: mocks.dataProtectionMode,
  }),
}))

vi.mock('@/stores/toasts', () => ({
  toast: { success: mocks.toastSuccess },
}))

vi.mock('@/hooks/notifications', () => ({
  default: () => ({
    allowed: false,
    turnOn: vi.fn(async () => false),
  }),
}))

vi.mock('@/hooks/useDiscardChangesGuard', () => ({
  default: () => mocks.allowLeave,
}))

vi.mock('@/hooks/useDraftChanged', () => ({
  default: () => false,
}))

vi.mock('@/hooks/useDismissFollowUp', () => ({
  default: () => vi.fn(),
}))

vi.mock('@/hooks/useOpenContact', () => ({
  default: () => mocks.openContact,
}))

vi.mock('@/components/ui/layout/FoldPane', () => ({
  useFoldColumn: () => undefined,
}))

vi.mock('@/components/ui/layout/Wrapper', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Wrapper', null, children),
}))

vi.mock('@/components/ui/layout/Header', () => ({
  default: ({ rightElement }: { rightElement?: React.ReactNode }) =>
    React.createElement('Header', null, rightElement),
}))

vi.mock('@/components/ui/touchTarget', () => ({
  MIN_TOUCH_TARGET: 44,
  webTextTargetFrame: () => ({}),
}))

vi.mock('@/components/ui/FilterChip', () => ({
  default: () => null,
}))

vi.mock('@/components/ui/inputs/InputLayout', () => ({
  inputLayout: { sectionRadius: 26 },
}))

vi.mock('@/components/ui/Switch', () => ({
  default: (props: Record<string, unknown>) =>
    React.createElement('MockSwitch', props),
}))

vi.mock('@/components/ui/MyText', () => ({
  default: ({
    children,
    accessibilityRole,
  }: {
    children?: React.ReactNode
    accessibilityRole?: string
  }) => React.createElement('MockText', { accessibilityRole }, children),
}))

vi.mock('@/components/ui/Button', () => ({
  default: ({
    children,
    onPress,
    submitShortcut,
  }: {
    children?: React.ReactNode
    onPress?: () => unknown
    submitShortcut?: boolean
  }) =>
    React.createElement('MockButton', { onPress, submitShortcut }, children),
}))

vi.mock('@/components/ui/IconButton', () => ({
  default: ({ icon }: { icon?: unknown }) =>
    React.createElement('MockIconButton', { icon }),
}))

vi.mock('@/components/ui/DateTimePicker', () => ({
  default: () => React.createElement('MockDateTimePicker'),
}))

vi.mock('@/components/ReminderOffsetSelect', () => ({
  default: () => null,
}))

vi.mock('@/components/ui/inputs/Section', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Section', null, children),
  SectionRows: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('SectionRows', null, children),
}))

vi.mock('@/components/ui/inputs/InputRowContainer', () => ({
  default: ({
    children,
    label,
    lastInSection,
  }: {
    children?: React.ReactNode
    label?: string
    lastInSection?: boolean
  }) =>
    React.createElement(
      'InputRowContainer',
      { label, lastInSection },
      children
    ),
}))

vi.mock('@/components/ui/inputs/InputRowSwitch', () => ({
  default: ({
    label,
    value,
    onValueChange,
    lastInSection,
  }: {
    label?: string
    value?: boolean
    onValueChange?: (v: boolean) => void
    lastInSection?: boolean
  }) =>
    React.createElement('InputRowSwitch', {
      label,
      value,
      onValueChange,
      lastInSection,
    }),
}))

vi.mock('@/components/ui/inputs/TextInputRow', () => ({
  default: () => React.createElement('TextInputRow'),
}))

vi.mock('@/components/ui/inputs/NoteInputRow', () => ({
  default: ({
    lastInSection,
    testID,
  }: {
    lastInSection?: boolean
    testID?: string
  }) => React.createElement('NoteInputRow', { lastInSection, testID }),
}))

vi.mock('@/features/visits/components/VisitCustomFieldsSection', () => ({
  default: () => null,
}))

import VisitFormScreen from '@/features/visits/screens/VisitFormScreen'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let renderer: ReactTestRenderer | null = null

type RouteParams = {
  contactId?: string
  visitToEditId?: string
  notAtHome?: boolean
  planFollowUp?: boolean
}

const makeVisit = (overrides: Partial<Visit> = {}): Visit => ({
  id: 'v-1',
  contact: { id: 'c-1' },
  date: new Date('2026-05-01T10:00:00Z'),
  isBibleStudy: false,
  ...overrides,
})

const mountScreen = (params: RouteParams) => {
  let headerRenderer:
    | ((props: {
        navigation: ReturnType<typeof makeNavigation>
      }) => React.ReactElement)
    | undefined

  const makeNavigation = () => ({
    setOptions: vi.fn((opts: { header?: typeof headerRenderer }) => {
      headerRenderer = opts.header
    }),
    goBack: vi.fn(),
    pop: vi.fn(),
    popToTop: vi.fn(),
  })

  const navigation = makeNavigation()
  const route = { key: 'Visit Form-1', name: 'Visit Form' as const, params }

  act(() => {
    renderer = create(
      <VisitFormScreen
        route={route as never}
        navigation={navigation as never}
      />
    )
  })

  const rerender = () => {
    act(() => {
      renderer!.update(
        <VisitFormScreen
          route={route as never}
          navigation={navigation as never}
        />
      )
    })
  }

  const readHeader = () => {
    expect(headerRenderer).toBeDefined()
    const headerElement = headerRenderer!({ navigation })
    let headerTree: ReactTestRenderer
    act(() => {
      headerTree = create(headerElement)
    })
    const saveButton = headerTree!.root.findByProps({ submitShortcut: true })
    const label = saveButton.findByType('MockText' as never).props.children
    return {
      label,
      press: async () => {
        await act(async () => {
          await saveButton.props.onPress()
        })
      },
      unmount: () => act(() => headerTree!.unmount()),
    }
  }

  return { navigation, rerender, readHeader }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.contacts = [
    { id: 'c-1', name: 'Alice', createdAt: new Date('2026-01-01') },
  ]
  mocks.conversations = []
  mocks.dataProtectionMode = false
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('VisitFormScreen notAtHome consistency', () => {
  it('keeps notAtHome UI when editing an existing notAtHome visit in dataProtectionMode without params.notAtHome', () => {
    mocks.dataProtectionMode = true
    mocks.conversations = [makeVisit({ notAtHome: true })]

    mountScreen({ contactId: 'c-1', visitToEditId: 'v-1' })

    const heading = renderer!.root.findByProps({ accessibilityRole: 'header' })
    expect(heading.props.children).toBe('editNotAtHome')

    const headerIcon = renderer!.root.findByType('MockIconButton' as never)
    expect(headerIcon.props.icon).toBe('CaravanIcon')

    const noteRow = renderer!.root.findByType('NoteInputRow' as never)
    expect(noteRow.props.lastInSection).toBe(true)

    const switches = renderer!.root.findAllByType('InputRowSwitch' as never)
    expect(
      switches.some((node) => node.props.label === 'conductedBibleStudy')
    ).toBe(false)
  })

  it('initializes followUpEnabled from effective notAtHome when dataProtectionMode strips params.notAtHome', () => {
    mocks.dataProtectionMode = true

    mountScreen({ contactId: 'c-1', notAtHome: true })

    const heading = renderer!.root.findByProps({ accessibilityRole: 'header' })
    expect(heading.props.children).toBe('addConversation')

    const switches = renderer!.root.findAllByType('InputRowSwitch' as never)
    expect(
      switches.some((node) => node.props.label === 'conductedBibleStudy')
    ).toBe(true)

    const followUpSwitch = switches.find(
      (node) => node.props.label === 'followUp'
    )
    expect(followUpSwitch?.props.value).toBe(true)
  })
})

describe('VisitFormScreen isEditing consistency', () => {
  it('treats an existing visit with empty contact.id as editing across header, delete button, submit, and navigation', async () => {
    mocks.conversations = [makeVisit({ id: 'v-legacy', contact: { id: '' } })]

    const { navigation, readHeader } = mountScreen({
      visitToEditId: 'v-legacy',
    })

    const heading = renderer!.root.findByProps({ accessibilityRole: 'header' })
    expect(heading.props.children).toBe('editConversation')

    const deleteVisible = renderer!.root
      .findAllByType('MockText' as never)
      .some((node) => node.props.children === 'deleteEllipsis')
    expect(deleteVisible).toBe(true)

    const header = readHeader()
    expect(header.label).toBe('save')
    await header.press()
    header.unmount()

    expect(mocks.updateConversation).toHaveBeenCalledTimes(1)
    expect(mocks.addConversation).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({ message: 'updated' })
    )
    expect(mocks.analyticsCapture).not.toHaveBeenCalled()
    expect(navigation.pop).toHaveBeenCalledTimes(1)
  })

  it('falls back cleanly to adding when conversationToUpdate disappears while editing', async () => {
    mocks.conversations = [makeVisit({ id: 'v-1' })]

    const { navigation, rerender, readHeader } = mountScreen({
      contactId: 'c-1',
      visitToEditId: 'v-1',
    })

    mocks.conversations = []
    rerender()

    const heading = renderer!.root.findByProps({ accessibilityRole: 'header' })
    expect(heading.props.children).toBe('addConversation')

    const deleteVisible = renderer!.root
      .findAllByType('MockText' as never)
      .some((node) => node.props.children === 'deleteEllipsis')
    expect(deleteVisible).toBe(false)

    const header = readHeader()
    expect(header.label).toBe('add')
    await header.press()
    header.unmount()

    expect(mocks.addConversation).toHaveBeenCalledTimes(1)
    expect(mocks.updateConversation).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'success',
      expect.objectContaining({ message: 'addedConversation' })
    )
    expect(mocks.analyticsCapture).toHaveBeenCalledWith(
      'visit_created',
      expect.any(Object)
    )
    expect(mocks.openContact).toHaveBeenCalledWith({ id: 'c-1' }, 'replace')
    expect(navigation.pop).not.toHaveBeenCalled()
  })
})
