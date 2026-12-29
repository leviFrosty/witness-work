import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Address, Contact } from '@/types/contact'

const mocks = vi.hoisted(() => ({
  addContact: vi.fn(),
  updateContact: vi.fn(),
  contacts: [] as Contact[],
  fetchCoordinateFromAddress: vi.fn(),
  analyticsCapture: vi.fn(),
  updatePrefillAddress: vi.fn(),
  clearPrefillAddress: vi.fn(),
  allowLeave: vi.fn(),
  openContact: vi.fn(),
}))

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  TextInput: 'TextInput',
  View: 'View',
}))

vi.mock('expo-localization', () => ({
  getLocales: () => [{ regionCode: 'US' }],
}))

vi.mock('expo-location', () => ({
  reverseGeocodeAsync: vi.fn(async () => []),
}))

vi.mock('@/constants/apis', () => ({
  default: { reverseGeocode: 'https://example.test/reverse-geocode' },
}))

vi.mock('@/lib/http/request', () => ({
  request: vi.fn(),
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      background: '#000',
      text: '#fff',
      textInverse: '#000',
    },
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/stores/contactsStore', () => {
  const hook = Object.assign(
    () => ({
      addContact: mocks.addContact,
      contacts: mocks.contacts,
      updateContact: mocks.updateContact,
      customFieldDefs: [],
    }),
    {
      getState: () => ({ contacts: mocks.contacts }),
    }
  )
  return { default: hook }
})

vi.mock('@/stores/householderData', () => ({
  deleteHouseholderContact: vi.fn(),
}))

vi.mock('@/stores/preferences', () => ({
  usePreferences: () => ({
    incrementGeocodeApiCallCount: vi.fn(),
    prefillAddress: { enabled: false, address: undefined, lastUpdated: '' },
    updatePrefillAddress: mocks.updatePrefillAddress,
    clearPrefillAddress: mocks.clearPrefillAddress,
    defaultPhoneRegionCode: 'US',
    setDefaultPhoneRegionCode: vi.fn(),
    dataProtectionMode: false,
    autoLookupPinAddress: false,
    contactInformationOrder: [],
    showContactPhone: true,
    showContactEmail: true,
  }),
}))

vi.mock('@/stores/geocodeRetry', () => ({
  useGeocodeRetry: { getState: () => ({ enqueue: vi.fn() }) },
}))

vi.mock('@/lib/address', () => ({
  fetchCoordinateFromAddress: mocks.fetchCoordinateFromAddress,
}))

vi.mock('@/lib/reverseGeocode', async () => {
  const actual = await vi.importActual<typeof import('@/lib/reverseGeocode')>(
    '@/lib/reverseGeocode'
  )
  return {
    ...actual,
    reverseGeocodeCoordinate: vi.fn(async () => null),
  }
})

vi.mock('@/lib/analytics', () => ({
  analytics: { capture: mocks.analyticsCapture },
}))

vi.mock('@/lib/http/networkError', () => ({
  classifyNetworkError: () => 'unknown',
}))

vi.mock('@/lib/http/online', () => ({
  isDeviceOffline: () => false,
}))

vi.mock('@/lib/contactInformationFields', () => ({
  getContactInformationFields: () => [],
  nextKeyboardField: () => null,
}))

vi.mock('@/lib/geocodeRetry', () => ({
  isRetryableGeocodeFailure: () => false,
}))

vi.mock('@/hooks/useDiscardChangesGuard', () => ({
  default: () => mocks.allowLeave,
}))

vi.mock('@/hooks/useDraftChanged', () => ({
  default: () => false,
}))

vi.mock('@/hooks/useOpenContact', () => ({
  default: () => mocks.openContact,
}))

vi.mock('@/lib/reloadRestore', () => ({
  useReloadState: <T,>(_key: string, initial: T) => React.useState(initial),
}))

vi.mock('@/features/contacts/lib/contactDraft', () => ({
  contactDraftForChanges: () => ({}),
}))

vi.mock('@/components/ui/layout/FoldPane', () => ({
  useFoldColumn: () => undefined,
}))

vi.mock('@/components/ui/layout/KeyboardAwareScrollView', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('ScrollView', null, children),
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
  webTextTargetFrame: () => ({}),
}))

vi.mock('@/components/ui/Loader', () => ({
  default: () => React.createElement('Loader'),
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

vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('MockText', null, children),
}))

vi.mock('@/features/contacts/components/ChooseFromContacts', () => ({
  default: () => null,
}))

vi.mock('@/features/contacts/components/ContactIdentityCard', () => ({
  default: ({ headingAction }: { headingAction?: React.ReactNode }) =>
    headingAction,
}))

vi.mock('@/features/contacts/components/ContactConsentSection', () => ({
  default: () => null,
}))

vi.mock('@/features/contacts/components/AddressSection', () => ({
  default: () => null,
}))

vi.mock('@/features/contacts/components/PersonalContactSection', () => ({
  default: React.forwardRef(function MockPersonalContactSection() {
    return null
  }),
}))

import ContactIdentityCard from '@/features/contacts/components/ContactIdentityCard'
import ChooseFromContacts from '@/features/contacts/components/ChooseFromContacts'
import ContactFormScreen from '@/features/contacts/screens/ContactFormScreen'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  vi.clearAllMocks()
  mocks.contacts = []
  mocks.fetchCoordinateFromAddress.mockResolvedValue(null)
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

type RouteParams = {
  id: string
  edit?: boolean
  name?: string
  initialAddress?: Address
  initialAddressLine?: string
}

const mountScreen = (params: RouteParams) => {
  let headerRenderer:
    | ((props: {
        route: { params: RouteParams }
        navigation: ReturnType<typeof makeNavigation>
      }) => React.ReactElement)
    | undefined

  const makeNavigation = () => ({
    setOptions: vi.fn((opts: { header?: typeof headerRenderer }) => {
      headerRenderer = opts.header
    }),
    addListener: vi.fn(() => () => {}),
    goBack: vi.fn(),
    replace: vi.fn(),
  })

  const navigation = makeNavigation()
  const route = { key: 'Contact Form-1', name: 'Contact Form' as const, params }

  act(() => {
    renderer = create(
      <ContactFormScreen
        route={route as never}
        navigation={navigation as never}
      />
    )
  })

  const pressSave = async () => {
    expect(headerRenderer).toBeDefined()
    const headerElement = headerRenderer!({ route: { params }, navigation })
    let headerTree: ReactTestRenderer
    act(() => {
      headerTree = create(headerElement)
    })
    const saveButton = headerTree!.root.findByProps({ submitShortcut: true })
    await act(async () => {
      await saveButton.props.onPress()
    })
    act(() => headerTree!.unmount())
  }

  return { navigation, pressSave }
}

describe('ContactFormScreen phone picker', () => {
  it('offers the picker in the heading of an empty add form', () => {
    mountScreen({ id: 'new' })
    const heading = renderer!.root.findByType(ContactIdentityCard)
    expect(heading.findAllByType(ChooseFromContacts)).toHaveLength(1)
  })

  it.each([
    { edit: true },
    { name: 'Avery' },
    { initialAddressLine: '123 Example St' },
  ])(
    'leaves the picker out of existing and prefilled contacts (%o)',
    (params) => {
      mountScreen({ id: 'existing', ...params })
      expect(renderer!.root.findAllByType(ChooseFromContacts)).toHaveLength(0)
    }
  )
})

describe('ContactFormScreen address presence checks', () => {
  it('reports has_address false and skips geocoding when creating a contact with an empty address', async () => {
    const { pressSave, navigation } = mountScreen({
      id: 'c-1',
      edit: false,
      name: 'Alice',
    })

    await pressSave()

    expect(mocks.addContact).toHaveBeenCalledTimes(1)
    expect(mocks.fetchCoordinateFromAddress).not.toHaveBeenCalled()
    expect(mocks.analyticsCapture).toHaveBeenCalledWith('contact_created', {
      custom_field_count: 0,
      has_address: false,
      has_location: false,
    })
    expect(navigation.replace).toHaveBeenCalledWith(
      'Visit Form',
      expect.objectContaining({ contactId: 'c-1' })
    )
  })

  it('treats whitespace-only address fields as empty on create', async () => {
    const { pressSave } = mountScreen({
      id: 'c-2',
      edit: false,
      name: 'Bob',
      initialAddressLine: '   ',
    })

    await pressSave()

    expect(mocks.fetchCoordinateFromAddress).not.toHaveBeenCalled()
    expect(mocks.analyticsCapture).toHaveBeenCalledWith('contact_created', {
      custom_field_count: 0,
      has_address: false,
      has_location: false,
    })
  })

  it('reports has_address true and geocodes when creating a contact with address content', async () => {
    const { pressSave } = mountScreen({
      id: 'c-3',
      edit: false,
      name: 'Carol',
      initialAddress: { line1: '123 Main St', city: 'Austin' },
    })

    await pressSave()

    expect(mocks.addContact).toHaveBeenCalledTimes(1)
    expect(mocks.fetchCoordinateFromAddress).toHaveBeenCalledTimes(1)
    expect(mocks.analyticsCapture).toHaveBeenCalledWith('contact_created', {
      custom_field_count: 0,
      has_address: true,
      has_location: false,
    })
  })

  it('skips geocoding when editing a contact whose address is empty', async () => {
    mocks.contacts = [
      {
        id: 'c-4',
        name: 'Dan',
        createdAt: new Date('2026-01-01'),
        address: {
          line1: '',
          line2: '',
          city: '',
          state: '',
          zip: '',
          country: '',
        },
        customFields: {},
      },
    ]

    const { pressSave } = mountScreen({
      id: 'c-4',
      edit: true,
    })

    await pressSave()

    expect(mocks.updateContact).toHaveBeenCalledTimes(1)
    expect(mocks.fetchCoordinateFromAddress).not.toHaveBeenCalled()
    expect(mocks.analyticsCapture).not.toHaveBeenCalled()
  })
})
