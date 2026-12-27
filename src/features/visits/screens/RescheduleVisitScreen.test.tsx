import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Contact } from '@/types/contact'
import type { Visit } from '@/types/visit'

const mocks = vi.hoisted(() => ({
  contacts: [] as Contact[],
  conversations: [] as Visit[],
  updateConversation: vi.fn(),
  analyticsCapture: vi.fn(),
  dismissFollowUp: vi.fn(),
  openContact: vi.fn(),
  returnVisitAlwaysNotify: true,
  returnVisitNotificationOffset: { amount: 15, unit: 'minutes' as const },
}))

vi.mock('react-native', () => ({
  View: 'View',
}))

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}))

vi.mock('expo-localization', () => ({
  getLocales: () => [{ regionCode: 'US' }],
}))

vi.mock('lucide-react-native', () => ({
  BellOff: 'BellOffIcon',
  Calendar1: 'Calendar1Icon',
  MessageCircle: 'MessageCircleIcon',
  Phone: 'PhoneIcon',
  SquarePen: 'SquarePenIcon',
}))

vi.mock('@/contexts/theme', () => ({
  default: () => ({
    colors: {
      accent: '#00f',
      accentTranslucent: '#00f2',
      backgroundLighter: '#222',
      border: '#333',
      text: '#fff',
      textAlt: '#aaa',
      textInverse: '#000',
      warn: '#f80',
      warnTranslucent: '#f802',
    },
    fonts: { bold: 'Bold', semiBold: 'SemiBold' },
    numbers: { borderRadiusLg: 16, borderRadiusMd: 12, borderRadiusSm: 8 },
  }),
}))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock('@/lib/analytics', () => ({
  analytics: { capture: mocks.analyticsCapture },
}))

vi.mock('@/lib/dates', () => ({
  formatDateTime: (d: Date) => `dt:${d.toISOString()}`,
  formatRelative: () => 'in 1 day',
}))

vi.mock('@/lib/phone', () => ({
  handleCall: vi.fn(),
  handleMessage: vi.fn(),
}))

vi.mock('@/lib/tracking', () => ({
  tracking: (n: number) => n,
}))

vi.mock('@/stores/contactsStore', () => ({
  default: () => ({ contacts: mocks.contacts }),
}))

vi.mock('@/stores/conversationStore', () => ({
  default: () => ({
    conversations: mocks.conversations,
    updateConversation: mocks.updateConversation,
  }),
}))

vi.mock('@/stores/preferences', () => ({
  DEFAULT_RETURN_VISIT_NOTIFICATION_OFFSET: { amount: 15, unit: 'minutes' },
  usePreferences: () => ({
    returnVisitNotificationOffset: mocks.returnVisitNotificationOffset,
    returnVisitAlwaysNotify: mocks.returnVisitAlwaysNotify,
  }),
}))

vi.mock('@/hooks/useContactMenuActions', () => ({
  default: () => [],
}))

vi.mock('@/hooks/useDismissFollowUp', () => ({
  default: () => mocks.dismissFollowUp,
}))

vi.mock('@/hooks/useOpenContact', () => ({
  default: () => mocks.openContact,
}))

vi.mock('@/components/ui/layout/Wrapper', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('Wrapper', null, children),
}))

vi.mock('@/components/ui/MyText', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('MockText', null, children),
}))

vi.mock('@/components/ui/Button', () => ({
  default: ({
    children,
    onPress,
  }: {
    children?: React.ReactNode
    onPress?: () => unknown
  }) => React.createElement('MockButton', { onPress }, children),
}))

vi.mock('@/components/ui/IconButton', () => ({
  default: () => React.createElement('MockIconButton'),
}))

vi.mock('@/components/ui/DateTimePicker', () => ({
  default: () => React.createElement('MockDateTimePicker'),
}))

vi.mock('@/components/ui/ContextMenu', () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement('MockContextMenu', null, children),
}))

vi.mock('@/components/ContactPreview', () => ({
  default: () => null,
}))

import RescheduleVisitScreen from '@/features/visits/screens/RescheduleVisitScreen'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let renderer: ReactTestRenderer | null = null

const makeContact = (overrides: Partial<Contact> = {}): Contact => ({
  id: 'c-1',
  name: 'Alice',
  createdAt: new Date('2026-01-01'),
  ...overrides,
})

const makeVisit = (overrides: Partial<Visit> = {}): Visit => ({
  id: 'v-1',
  contact: { id: 'c-1' },
  date: new Date('2026-05-01T10:00:00Z'),
  isBibleStudy: false,
  ...overrides,
})

const findButtonByLabel = (tree: ReactTestRenderer, label: string) =>
  tree.root
    .findAllByType('MockButton' as never)
    .find((btn) =>
      btn
        .findAllByType('MockText' as never)
        .some((text) => text.props.children === label)
    )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.contacts = [makeContact()]
  mocks.conversations = []
  mocks.returnVisitAlwaysNotify = true
  mocks.returnVisitNotificationOffset = { amount: 15, unit: 'minutes' }
})

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

describe('RescheduleVisitScreen', () => {
  it('reschedules safely without crashing when conversation.followUp is missing', async () => {
    mocks.conversations = [makeVisit({ followUp: undefined })]
    const navigation = { canGoBack: () => true, goBack: vi.fn() }
    const route = {
      key: 'RescheduleVisit-1',
      name: 'RescheduleVisit' as const,
      params: { contactId: 'c-1', visitId: 'v-1' },
    }

    act(() => {
      renderer = create(
        <RescheduleVisitScreen
          route={route as never}
          navigation={navigation as never}
        />
      )
    })

    expect(findButtonByLabel(renderer!, 'dismissFollowUp')).toBeUndefined()
    const texts = renderer!.root
      .findAllByType('MockText' as never)
      .map((node) => node.props.children)
    expect(
      texts.some((t) => typeof t === 'string' && t.startsWith('dt:'))
    ).toBe(false)

    const rescheduleBtn = findButtonByLabel(renderer!, 'reschedule')
    expect(rescheduleBtn).toBeDefined()

    await act(async () => {
      await rescheduleBtn!.props.onPress()
    })

    expect(mocks.updateConversation).toHaveBeenCalledTimes(1)
    const updated = mocks.updateConversation.mock.calls[0][0] as Visit
    expect(updated.followUp).toEqual(
      expect.objectContaining({
        notifyMe: true,
        reminderOffsetMinutes: 15,
        dismissed: false,
      })
    )
    expect(updated.followUp?.date).toBeInstanceOf(Date)
    expect(updated.followUp?.notifications).toHaveLength(1)
    expect(mocks.analyticsCapture).toHaveBeenCalledWith(
      'follow_up_rescheduled',
      expect.objectContaining({ was_dismissed: false })
    )
    expect(navigation.goBack).toHaveBeenCalledTimes(1)
  })

  it('respects returnVisitAlwaysNotify false when conversation.followUp is missing', async () => {
    mocks.returnVisitAlwaysNotify = false
    mocks.conversations = [makeVisit({ followUp: undefined })]
    const navigation = { canGoBack: () => true, goBack: vi.fn() }
    const route = {
      key: 'RescheduleVisit-2',
      name: 'RescheduleVisit' as const,
      params: { contactId: 'c-1', visitId: 'v-1' },
    }

    act(() => {
      renderer = create(
        <RescheduleVisitScreen
          route={route as never}
          navigation={navigation as never}
        />
      )
    })

    const rescheduleBtn = findButtonByLabel(renderer!, 'reschedule')
    await act(async () => {
      await rescheduleBtn!.props.onPress()
    })

    const updated = mocks.updateConversation.mock.calls[0][0] as Visit
    expect(updated.followUp).toEqual(
      expect.objectContaining({
        notifyMe: false,
        reminderOffsetMinutes: undefined,
        notifications: [],
        dismissed: false,
      })
    )
  })

  it('preserves existing followUp topic, reminder settings, and dismiss button when followUp is present', async () => {
    mocks.conversations = [
      makeVisit({
        followUp: {
          date: new Date('2026-05-05T14:00:00Z'),
          notifyMe: true,
          topic: 'Discuss chapter 2',
          reminderOffsetMinutes: 30,
          dismissed: true,
          autoRescheduleCount: 1,
        },
      }),
    ]
    const navigation = { canGoBack: () => true, goBack: vi.fn() }
    const route = {
      key: 'RescheduleVisit-3',
      name: 'RescheduleVisit' as const,
      params: { contactId: 'c-1', visitId: 'v-1' },
    }

    act(() => {
      renderer = create(
        <RescheduleVisitScreen
          route={route as never}
          navigation={navigation as never}
        />
      )
    })

    expect(findButtonByLabel(renderer!, 'dismissFollowUp')).toBeDefined()

    const rescheduleBtn = findButtonByLabel(renderer!, 'reschedule')
    await act(async () => {
      await rescheduleBtn!.props.onPress()
    })

    const updated = mocks.updateConversation.mock.calls[0][0] as Visit
    expect(updated.followUp).toEqual(
      expect.objectContaining({
        topic: 'Discuss chapter 2',
        notifyMe: true,
        reminderOffsetMinutes: 30,
        dismissed: false,
      })
    )
    expect(updated.followUp?.autoRescheduleCount).toBeUndefined()
    expect(mocks.analyticsCapture).toHaveBeenCalledWith(
      'follow_up_rescheduled',
      expect.objectContaining({ was_dismissed: true })
    )
  })
})
