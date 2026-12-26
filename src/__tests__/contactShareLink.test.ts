import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: 'ios' },
}))

vi.mock('expo-document-picker', () => ({
  getDocumentAsync: vi.fn(),
}))

vi.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: vi.fn(),
}))

vi.mock('@/lib/logger', () => import('@/__tests__/mocks/logger'))

vi.mock('@/lib/locales', () => ({
  default: { t: (key: string) => key },
}))

vi.mock(
  '@/constants/appLinkSwitch',
  () => import('@/__tests__/helpers/appLinkSwitch')
)

import {
  buildContactShareLink,
  isContactShareLink,
  parseContactShareLink,
  CONTACT_SHARE_LINK,
} from '@/features/contacts/lib/contactShareLink'
import { logger } from '@/lib/logger'
import { setLinksOnNewHost } from '@/__tests__/helpers/appLinkSwitch'
import { Contact } from '@/types/contact'
import { Visit } from '@/types/visit'

const makeContact = (overrides: Partial<Contact> = {}): Contact => ({
  id: 'contact-1',
  name: 'Joe Shmoe',
  createdAt: new Date('2026-04-15T00:00:00.000Z'),
  ...overrides,
})

const makeConversation = (overrides: Partial<Visit> = {}): Visit => ({
  id: 'conv-1',
  contact: { id: 'contact-1' },
  date: new Date('2026-04-10T12:00:00.000Z'),
  isBibleStudy: false,
  ...overrides,
})

describe('contactShareLink round-trip', () => {
  it('round-trips conversations and returns them newest-first', () => {
    const contact = makeContact()
    const older = makeConversation({
      id: 'older',
      date: new Date('2026-01-01T00:00:00.000Z'),
    })
    const newer = makeConversation({
      id: 'newer',
      date: new Date('2026-04-10T00:00:00.000Z'),
    })
    const { url, includedConversations, trimmed } = buildContactShareLink(
      contact,
      [older, newer]
    )

    expect(trimmed).toBe(false)
    expect(includedConversations).toBe(2)

    const parsed = parseContactShareLink(url) as {
      conversations: Visit[]
    }
    expect(parsed.conversations.map((c) => c.id)).toEqual(['newer', 'older'])
  })
})

describe('isContactShareLink / parseContactShareLink URL matching', () => {
  const { url: sampleUrl } = buildContactShareLink(makeContact(), [])
  const samplePayload = new URL(sampleUrl).hash.slice(1)
  const ORIGIN_PROD = 'https://ww-proxy.leviwilkerson.com'
  const PATH = '/c'
  const LEGACY_PATH_PREFIX = '/c/'
  const { SCHEME_HOST } = CONTACT_SHARE_LINK

  it('keeps the payload in the fragment, out of the path and query', () => {
    const url = new URL(sampleUrl)
    expect(sampleUrl).toBe(`${ORIGIN_PROD}${PATH}#${samplePayload}`)
    expect(url.pathname).toBe(PATH)
    expect(url.search).toBe('')
    expect(samplePayload).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it("never logs a link's fragment or payload", () => {
    vi.mocked(logger.log).mockClear()
    const secret = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'
    const links = [
      `${ORIGIN_PROD}/b#${secret}`,
      `${ORIGIN_PROD}/accounts/handoff#${secret}`,
      `${ORIGIN_PROD}/h#${secret}`,
      `witnesswork://import-contact/${secret}`,
      `not a url ${secret}`,
    ]
    for (const link of links) isContactShareLink(link)
    const logged = JSON.stringify(vi.mocked(logger.log).mock.calls)
    expect(vi.mocked(logger.log)).toHaveBeenCalled()
    expect(logged).not.toContain(secret)
    expect(logged).not.toContain('#1')
  })

  it('recognizes the witnesswork:// scheme fallback form', () => {
    const schemeUrl = `witnesswork://${SCHEME_HOST}/${samplePayload}`
    expect(isContactShareLink(schemeUrl)).toBe(true)
    expect(parseContactShareLink(schemeUrl)).toEqual(
      parseContactShareLink(sampleUrl)
    )
  })

  it('rejects completely malformed URLs', () => {
    expect(isContactShareLink('not a url')).toBe(false)
    expect(parseContactShareLink('not a url')).toBeNull()
  })

  it('returns null for a well-formed URL with a corrupt payload', () => {
    for (const corrupt of [
      `${ORIGIN_PROD}${PATH}#not-valid-base64-or-gzip`,
      `${ORIGIN_PROD}${LEGACY_PATH_PREFIX}not-valid-base64-or-gzip`,
      `https://witnesswork.app/contacts#not-valid-base64-or-gzip`,
    ]) {
      expect(isContactShareLink(corrupt)).toBe(true)
      expect(parseContactShareLink(corrupt)).toBeNull()
    }
  })

  describe('on the new hosts', () => {
    afterEach(() => setLinksOnNewHost(false))

    it('makes apex links once the switch flips', () => {
      setLinksOnNewHost(true)
      const { url } = buildContactShareLink(makeContact(), [])
      expect(url).toMatch(/^https:\/\/witnesswork\.app\/contacts#H4sI/)
      expect(parseContactShareLink(url)).toMatchObject({
        contact: { id: 'contact-1', name: 'Joe Shmoe' },
      })
    })
  })
})

describe('buildContactShareLink trimming', () => {
  const manyConversations = (count: number): Visit[] =>
    Array.from({ length: count }, (_, i) =>
      makeConversation({
        id: `conv-${i}`,

        date: new Date(2026, 0, 1 + i),
      })
    )

  const makeIncompressible = () => {
    let seed = 0x12345678
    return (len: number) => {
      let out = ''
      for (let i = 0; i < len; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        out += String.fromCharCode(33 + (seed % 90))
      }
      return out
    }
  }

  it('caps at MAX_CONVERSATIONS even if every conversation would fit', () => {
    const contact = makeContact()
    const convs = manyConversations(CONTACT_SHARE_LINK.MAX_CONVERSATIONS + 10)
    const { includedConversations, trimmed } = buildContactShareLink(
      contact,
      convs
    )
    expect(includedConversations).toBeLessThanOrEqual(
      CONTACT_SHARE_LINK.MAX_CONVERSATIONS
    )
    expect(trimmed).toBe(true)
  })

  it('keeps the newest conversations when trimming by cap', () => {
    const contact = makeContact()
    const convs = manyConversations(CONTACT_SHARE_LINK.MAX_CONVERSATIONS + 5)
    const { url, includedConversations } = buildContactShareLink(contact, convs)
    const parsed = parseContactShareLink(url) as {
      conversations: Visit[]
    }
    const includedIds = parsed.conversations.map((c) => c.id)
    const expectedNewest = [...convs]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, includedConversations)
      .map((c) => c.id)
    expect(includedIds).toEqual(expectedNewest)
  })

  it('drops the oldest conversations to keep the link under MAX_URL_BYTES', () => {
    const incompressible = makeIncompressible()
    const convs = manyConversations(20).map((conversation) => ({
      ...conversation,
      note: incompressible(400),
    }))
    const { url, includedConversations, trimmed } = buildContactShareLink(
      makeContact(),
      convs
    )

    expect(trimmed).toBe(true)
    expect(includedConversations).toBeGreaterThan(0)
    expect(includedConversations).toBeLessThan(convs.length)
    expect(url.length).toBeLessThanOrEqual(CONTACT_SHARE_LINK.MAX_URL_BYTES)
    expect(new URL(url).pathname).toBe('/c')
    const parsed = parseContactShareLink(url) as { conversations: Visit[] }
    expect(parsed.conversations.map((c) => c.id)).toEqual(
      convs
        .slice(-includedConversations)
        .map((c) => c.id)
        .reverse()
    )
  })

  it('throws when the bare contact alone exceeds MAX_URL_BYTES', () => {
    const incompressible = makeIncompressible()
    const contact = makeContact({
      customFields: Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [
          `k${i}`,
          incompressible(CONTACT_SHARE_LINK.MAX_URL_BYTES * 2),
        ])
      ),
    })
    expect(() => buildContactShareLink(contact, [])).toThrow()
  })
})

describe('buildContactShareLink strip policy', () => {
  const buildAndParse = (contact: Contact, conversations: Visit[] = []) => {
    const { url } = buildContactShareLink(contact, conversations)
    return parseContactShareLink(url) as {
      contact: Partial<Contact> & Record<string, unknown>
      conversations?: (Partial<Visit> & Record<string, unknown>)[]
    }
  }

  it('strips empty-string optional fields', () => {
    const contact = makeContact({ phone: '', email: '' })
    const { contact: out } = buildAndParse(contact)
    expect(out).not.toHaveProperty('phone')
    expect(out).not.toHaveProperty('email')
  })

  it('strips a fully empty address object', () => {
    const contact = makeContact({
      address: {
        line1: '',
        line2: '',
        city: '',
        state: '',
        zip: '',
        country: '',
      },
    })
    const { contact: out } = buildAndParse(contact)
    expect(out).not.toHaveProperty('address')
  })

  it('keeps non-empty inner address fields', () => {
    const contact = makeContact({
      address: { line1: '', city: 'Seattle', country: 'USA', state: '' },
    })
    const { contact: out } = buildAndParse(contact)
    expect(out.address).toEqual({ city: 'Seattle', country: 'USA' })
  })

  it('strips empty followUp.topic while keeping required followUp fields', () => {
    const conv = makeConversation({
      followUp: {
        date: new Date('2026-05-01T00:00:00.000Z'),
        notifyMe: true,
        topic: '',
      },
    })
    const { conversations } = buildAndParse(makeContact(), [conv])
    const followUp = conversations?.[0].followUp as Record<string, unknown>
    expect(followUp).toHaveProperty('date')
    expect(followUp).toHaveProperty('notifyMe')
    expect(followUp).not.toHaveProperty('topic')
  })
})

describe('buildContactShareLink customFieldDefs embedding', () => {
  const makeDef = (id: string, label: string) => ({
    id,
    label,
    order: 0,
    createdAt: 1000,
    updatedAt: 2000,
  })

  it('embeds only defs that the contact references', () => {
    const contact = makeContact({
      customFields: { 'def-1': 'Acme' },
    })
    const defs = [makeDef('def-1', 'Company'), makeDef('def-2', 'Department')]
    const { url } = buildContactShareLink(contact, [], defs)
    const parsed = parseContactShareLink(url) as {
      customFieldDefs?: Array<{ id: string; label: string }>
    }
    expect(parsed.customFieldDefs).toHaveLength(1)
    expect(parsed.customFieldDefs?.[0]).toMatchObject({
      id: 'def-1',
      label: 'Company',
    })
  })

  it('omits the customFieldDefs field entirely when there are no custom fields', () => {
    const contact = makeContact()
    const { url } = buildContactShareLink(contact, [], [makeDef('def-1', 'X')])
    const parsed = parseContactShareLink(url) as Record<string, unknown>
    expect(parsed).not.toHaveProperty('customFieldDefs')
  })
})
